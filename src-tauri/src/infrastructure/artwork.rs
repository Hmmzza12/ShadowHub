//! Validated raster cache; arbitrary remote URLs and filesystem paths are not accepted.
use crate::persistence::metadata_snapshot::{valid_image_path, validate_artwork_url};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, VecDeque},
    fs::{self, OpenOptions},
    io::{Cursor, Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tokio::sync::Semaphore;

const MAX_DOWNLOAD: usize = 8 * 1024 * 1024;
const MAX_CACHE: u64 = 1024 * 1024 * 1024;
/// How many addresses are remembered (the oldest let go first): a Store list is 36 pictures.
const KEEP_ADDRESSES: usize = 600;
/// The remembered addresses, kept between runs. It sits in the cache folder, where nothing lists it as a
/// picture (a picture's name is the hash of its bytes).
const ADDRESS_FILE: &str = "addresses.json";

/// Which stored picture each address gave, the newest last. A picture asked for again is not fetched
/// again, in this run or in the next one.
#[derive(Default)]
struct Addresses {
    stored: HashMap<String, String>,
    order: VecDeque<String>,
}
impl Addresses {
    fn get(&self, url: &str) -> Option<String> {
        self.stored.get(url).cloned()
    }
    fn insert(&mut self, url: String, relative: String) {
        if self.stored.insert(url.clone(), relative).is_some() {
            self.order.retain(|known| known != &url);
        }
        self.order.push_back(url);
        while self.order.len() > KEEP_ADDRESSES {
            if let Some(oldest) = self.order.pop_front() {
                self.stored.remove(&oldest);
            }
        }
    }
    /// The pairs, oldest first.
    fn pairs(&self) -> Vec<(String, String)> {
        self.order
            .iter()
            .filter_map(|url| Some((url.clone(), self.stored.get(url)?.clone())))
            .collect()
    }
    /// What an earlier run remembered. Nothing in the file is trusted: a pair that is not a valid address
    /// and a valid picture name is dropped, and a file that cannot be read is no memory at all.
    fn read(file: &Path) -> Self {
        let mut known = Self::default();
        let small = fs::metadata(file).is_ok_and(|m| m.len() <= 1024 * 1024);
        let Some(text) = small.then(|| fs::read_to_string(file).ok()).flatten() else {
            return known;
        };
        let Ok(pairs) = serde_json::from_str::<Vec<(String, String)>>(&text) else {
            return known;
        };
        for (url, relative) in pairs {
            if validate_artwork_url(&url).is_ok() && valid_image_path(&relative) {
                known.insert(url, relative);
            }
        }
        known
    }
}

#[derive(Clone)]
pub struct ArtworkCache {
    root: PathBuf,
    client: reqwest::Client,
    /// The library's own pictures and its workers': two at a time.
    slots: Arc<Semaphore>,
    /// Pictures a page is waiting for (the Store's tiles) have a lane of their own, so a long background
    /// fill never keeps a tile grey and a page never holds the workers back.
    page_slots: Arc<Semaphore>,
    write: Arc<Mutex<()>>,
    recent: Arc<Mutex<Addresses>>,
    /// A write of the remembered addresses is already waiting.
    saving: Arc<AtomicBool>,
}
impl ArtworkCache {
    pub fn new(data_root: &Path) -> Result<Self, String> {
        let root = data_root.join("images");
        fs::create_dir_all(&root).map_err(|_| "Artwork directory could not be created.")?;
        let parent = fs::canonicalize(data_root).map_err(|_| "Artwork root unavailable.")?;
        if fs::canonicalize(&root).map_err(|_| "Artwork root unavailable.")?
            != parent.join("images")
        {
            return Err(
                "Artwork directory must not redirect outside the selected data root.".into(),
            );
        }
        let recent = Addresses::read(&root.join(ADDRESS_FILE));
        Ok(Self {
            root,
            client: reqwest::Client::builder()
                .timeout(Duration::from_secs(20))
                .connect_timeout(Duration::from_secs(8))
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(|_| "Artwork HTTP setup failed.")?,
            slots: Arc::new(Semaphore::new(2)),
            page_slots: Arc::new(Semaphore::new(4)),
            write: Arc::new(Mutex::new(())),
            recent: Arc::new(Mutex::new(recent)),
            saving: Arc::new(AtomicBool::new(false)),
        })
    }
    pub async fn download(&self, url: &str) -> Result<String, String> {
        self.download_in(url, &self.slots).await
    }
    /// `download` for a picture a page is waiting for: it does not queue behind the library's workers.
    pub async fn download_for_page(&self, url: &str) -> Result<String, String> {
        self.download_in(url, &self.page_slots).await
    }
    /// The stored picture this address gave before, when it is still there and intact.
    fn remembered(&self, url: &str) -> Option<String> {
        let relative = self.recent.lock().ok()?.get(url)?;
        self.read(&relative).is_ok().then_some(relative)
    }
    async fn download_in(&self, url: &str, lane: &Arc<Semaphore>) -> Result<String, String> {
        validate_artwork_url(url)?;
        // A picture that is already here never waits for a place in the queue.
        if let Some(relative) = self.remembered(url) {
            return Ok(relative);
        }
        let permit = lane
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| "Artwork cancelled.")?;
        // The same picture may have been fetched by another request while this one waited.
        if let Some(relative) = self.remembered(url) {
            return Ok(relative);
        }
        let mut response = self.fetch(url).await?;
        if !response.status().is_success() {
            return Err("Artwork server rejected the request.".into());
        }
        let mime = response
            .headers()
            .get("content-type")
            .and_then(|s| s.to_str().ok())
            .unwrap_or("")
            .split(';')
            .next()
            .unwrap_or("")
            .trim();
        if !matches!(mime, "image/png" | "image/jpeg" | "image/webp")
            || response
                .content_length()
                .is_some_and(|n| n > MAX_DOWNLOAD as u64)
        {
            return Err("Unsupported or oversized artwork.".into());
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| "Artwork download interrupted.")?
        {
            if bytes.len() + chunk.len() > MAX_DOWNLOAD {
                return Err("Artwork download exceeds 8 MiB.".into());
            }
            bytes.extend_from_slice(&chunk);
        }
        let cache = self.clone();
        let relative = tokio::task::spawn_blocking(move || {
            let _permit = permit;
            cache.store_bytes(&bytes)
        })
        .await
        .map_err(|_| "Artwork decoder failed.")??;
        self.recent
            .lock()
            .map_err(|_| "Artwork cache unavailable.")?
            .insert(url.to_owned(), relative.clone());
        self.save_soon();
        Ok(relative)
    }
    /// One picture's response. Steam's picture hosts answer some addresses with a redirect to another of
    /// their own hosts (`shared.cloudflare.steamstatic.com` now sends everything on to `shared.steamstatic.com`),
    /// so up to two redirects are followed, each one only to an address the cache would have accepted itself.
    async fn fetch(&self, url: &str) -> Result<reqwest::Response, String> {
        let mut next = url.to_owned();
        for _ in 0..3 {
            let response = self
                .client
                .get(&next)
                .send()
                .await
                .map_err(|_| "Artwork download unavailable.")?;
            if !response.status().is_redirection() {
                return Ok(response);
            }
            let target = response
                .headers()
                .get("location")
                .and_then(|value| value.to_str().ok())
                .and_then(|location| reqwest::Url::parse(&next).ok()?.join(location).ok())
                .map(|joined| joined.to_string())
                .ok_or("Artwork server rejected the request.")?;
            validate_artwork_url(&target).map_err(|_| "Artwork server rejected the request.")?;
            next = target;
        }
        Err("Artwork server rejected the request.".into())
    }
    /// Writes the remembered addresses a moment from now, so a burst of downloads is written once. A
    /// write that fails only means the next run asks again.
    fn save_soon(&self) {
        if self.saving.swap(true, Ordering::AcqRel) {
            return;
        }
        let cache = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(2)).await;
            cache.saving.store(false, Ordering::Release);
            let pairs = cache
                .recent
                .lock()
                .map(|known| known.pairs())
                .unwrap_or_default();
            let file = cache.root.join(ADDRESS_FILE);
            let safe = cache.check_root().is_ok();
            let _ = tokio::task::spawn_blocking(move || {
                let Ok(text) = serde_json::to_string(&pairs) else {
                    return;
                };
                let temporary = file.with_extension("tmp");
                let saved = safe
                    && fs::write(&temporary, text).is_ok()
                    && fs::rename(&temporary, &file).is_ok();
                if !saved {
                    let _ = fs::remove_file(&temporary);
                }
            })
            .await;
        });
    }
    /// Also used by deterministic local fixtures. Re-encoding strips untrusted metadata.
    pub fn store_bytes(&self, bytes: &[u8]) -> Result<String, String> {
        self.store_converted(convert(bytes, MAX_DOWNLOAD)?)
    }
    /// Stores an image `convert` produced.
    pub fn store_converted(&self, bytes: Vec<u8>) -> Result<String, String> {
        if bytes.len() > MAX_DOWNLOAD {
            return Err("Converted artwork exceeds limits.".into());
        }
        let name = format!("{:x}.png", Sha256::digest(&bytes));
        let relative = format!("images/{name}");
        let _guard = self
            .write
            .lock()
            .map_err(|_| "Artwork cache unavailable.")?;
        self.check_root()?;
        let destination = self.root.join(&name);
        if let Ok(existing) = self.read(&relative) {
            if existing == bytes {
                return Ok(relative);
            }
        }
        let mut used = 0u64;
        let mut entries = 0usize;
        for entry in fs::read_dir(&self.root).map_err(|_| "Artwork directory unavailable.")? {
            entries += 1;
            if entries > 20_000 {
                return Err("Artwork cache entry limit reached.".into());
            }
            let e = entry.map_err(|_| "Artwork cache unreadable.")?;
            let metadata = e.metadata().map_err(|_| "Artwork cache unreadable.")?;
            used = used.saturating_add(metadata.len());
        }
        if used.saturating_add(bytes.len() as u64) > MAX_CACHE {
            return Err(
                "Artwork cache reached its 1 GiB limit; existing images are preserved.".into(),
            );
        }
        let temporary = self.root.join(format!("{}.tmp", uuid::Uuid::new_v4()));
        let result = (|| {
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&temporary)?;
            file.write_all(&bytes)?;
            file.sync_all()?;
            drop(file);
            fs::rename(&temporary, &destination)
        })();
        if result.is_err() {
            let _ = fs::remove_file(&temporary);
            return Err("Artwork could not be stored atomically.".into());
        }
        Ok(relative)
    }
    fn check_root(&self) -> Result<(), String> {
        let parent = self.root.parent().ok_or("Artwork root unavailable.")?;
        if fs::canonicalize(&self.root).map_err(|_| "Artwork root unavailable.")?
            != fs::canonicalize(parent)
                .map_err(|_| "Artwork root unavailable.")?
                .join("images")
        {
            return Err("Artwork directory redirected.".into());
        }
        Ok(())
    }
    /// Every stored picture as (its reference, its size in bytes). Half-written files and anything that
    /// is not a picture the cache made are not listed.
    pub fn stored(&self) -> Result<Vec<(String, u64)>, String> {
        self.check_root()?;
        let mut files = Vec::new();
        for entry in fs::read_dir(&self.root)
            .map_err(|_| "Artwork directory unavailable.")?
            .flatten()
        {
            let relative = format!("images/{}", entry.file_name().to_string_lossy());
            let Ok(metadata) = entry.metadata() else {
                continue;
            };
            if metadata.is_file() && valid_image_path(&relative) {
                files.push((relative, metadata.len()));
            }
        }
        Ok(files)
    }

    /// A stored picture's size in pixels, from its header alone (nothing is decoded).
    pub fn dimensions(&self, relative: &str) -> Option<(u32, u32)> {
        if !valid_image_path(relative) {
            return None;
        }
        image::ImageReader::open(self.root.join(relative.strip_prefix("images/")?))
            .ok()?
            .with_guessed_format()
            .ok()?
            .into_dimensions()
            .ok()
    }

    /// Whether this reference names a picture that is stored (its content is not read).
    pub fn exists(&self, relative: &str) -> bool {
        valid_image_path(relative)
            && relative
                .strip_prefix("images/")
                .is_some_and(|name| self.root.join(name).is_file())
    }

    /// Deletes stored pictures while holding the write lock, so no download stores one at the same
    /// moment. Returns how many were removed and how many bytes they took.
    pub fn remove(&self, relatives: &[String]) -> (u64, u64) {
        let Ok(_guard) = self.write.lock() else {
            return (0, 0);
        };
        if self.check_root().is_err() {
            return (0, 0);
        }
        let (mut files, mut bytes) = (0, 0);
        for relative in relatives.iter().filter(|r| valid_image_path(r)) {
            let Some(name) = relative.strip_prefix("images/") else {
                continue;
            };
            let file = self.root.join(name);
            let size = fs::metadata(&file).map(|m| m.len()).unwrap_or(0);
            if fs::remove_file(&file).is_ok() {
                files += 1;
                bytes += size;
            }
        }
        (files, bytes)
    }
    pub fn read(&self, relative: &str) -> Result<Vec<u8>, String> {
        if !valid_image_path(relative) {
            return Err("Invalid artwork reference.".into());
        }
        self.check_root()?;
        let file = self.root.join(
            relative
                .strip_prefix("images/")
                .ok_or("Invalid artwork reference.")?,
        );
        if fs::canonicalize(&file)
            .map_err(|_| "Artwork is not cached on this device.")?
            .parent()
            != Some(
                fs::canonicalize(&self.root)
                    .map_err(|_| "Artwork root unavailable.")?
                    .as_path(),
            )
        {
            return Err("Artwork path escaped the cache.".into());
        }
        let mut bytes = Vec::new();
        fs::File::open(file)
            .map_err(|_| "Artwork is not cached on this device.")?
            .take(MAX_DOWNLOAD as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| "Artwork cannot be read.")?;
        if bytes.len() > MAX_DOWNLOAD
            || format!("images/{:x}.png", Sha256::digest(&bytes)) != relative
        {
            return Err("Cached artwork is corrupt; refresh it to repair.".into());
        }
        Ok(bytes)
    }
}
/// Largest animated original kept (WebM, GIF, animated PNG or WebP).
const MAX_ANIMATED: usize = 16 * 1024 * 1024;

/// The kind of an animated original, from its first bytes (never from a name or a header alone).
pub fn animated_kind(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]) {
        Some("webm")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("gif")
    } else if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        Some("png")
    } else if bytes.len() > 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("webp")
    } else {
        None
    }
}

/// `animated/<sha256>.<webm|gif|png|webp>`.
pub fn valid_animated_path(path: &str) -> bool {
    path.strip_prefix("animated/").is_some_and(|name| {
        name.split_once('.').is_some_and(|(hash, ext)| {
            hash.len() == 64
                && hash
                    .bytes()
                    .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
                && matches!(ext, "webm" | "gif" | "png" | "webp")
        })
    })
}

impl ArtworkCache {
    /// Downloads an animated original from an allowed host as it is (the static picture is stored apart,
    /// converted as always). Kept in `images/animated`, out of the normal cache's clean-up.
    pub async fn download_animated(&self, url: &str) -> Result<String, String> {
        validate_artwork_url(url)?;
        let _permit = self
            .page_slots
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| "Artwork cancelled.")?;
        let mut response = self.fetch(url).await?;
        if !response.status().is_success()
            || response
                .content_length()
                .is_some_and(|n| n > MAX_ANIMATED as u64)
        {
            return Err("Unsupported or oversized artwork.".into());
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| "Artwork download interrupted.")?
        {
            if bytes.len() + chunk.len() > MAX_ANIMATED {
                return Err("Animated artwork exceeds 16 MiB.".into());
            }
            bytes.extend_from_slice(&chunk);
        }
        let cache = self.clone();
        tokio::task::spawn_blocking(move || cache.store_animated(&bytes))
            .await
            .map_err(|_| "Artwork could not be stored.")?
    }

    pub fn store_animated(&self, bytes: &[u8]) -> Result<String, String> {
        let ext = animated_kind(bytes).ok_or("Unsupported animated artwork.")?;
        if bytes.len() > MAX_ANIMATED {
            return Err("Animated artwork exceeds 16 MiB.".into());
        }
        self.check_root()?;
        let dir = self.root.join("animated");
        fs::create_dir_all(&dir).map_err(|_| "Artwork directory could not be created.")?;
        let name = format!("{:x}.{ext}", Sha256::digest(bytes));
        let path = dir.join(&name);
        if !path.exists() {
            let temporary = dir.join(format!("{name}.tmp"));
            fs::write(&temporary, bytes).map_err(|_| "Artwork could not be stored.")?;
            fs::rename(&temporary, &path).map_err(|_| {
                let _ = fs::remove_file(&temporary);
                "Artwork could not be stored."
            })?;
        }
        Ok(format!("animated/{name}"))
    }

    /// An animated original's bytes and its MIME type, checked against its name and content.
    pub fn read_animated(&self, relative: &str) -> Result<(Vec<u8>, &'static str), String> {
        if !valid_animated_path(relative) {
            return Err("Invalid artwork reference.".into());
        }
        self.check_root()?;
        let file = self.root.join(relative);
        let mut bytes = Vec::new();
        fs::File::open(&file)
            .map_err(|_| "Artwork is not cached on this device.")?
            .take(MAX_ANIMATED as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| "Artwork cannot be read.")?;
        let ext = animated_kind(&bytes).ok_or("Cached artwork is corrupt.")?;
        if bytes.len() > MAX_ANIMATED
            || format!("animated/{:x}.{ext}", Sha256::digest(&bytes)) != relative
        {
            return Err("Cached artwork is corrupt.".into());
        }
        let mime = match ext {
            "webm" => "video/webm",
            "gif" => "image/gif",
            "png" => "image/png",
            _ => "image/webp",
        };
        Ok((bytes, mime))
    }
}

/// Checks an untrusted image and re-encodes it as PNG (at most 1600 px a side), which strips
/// its metadata. `max_input` caps the size of the input.
pub fn convert(bytes: &[u8], max_input: usize) -> Result<Vec<u8>, String> {
    if bytes.len() > max_input {
        return Err("Artwork exceeds the size limit.".into());
    }
    let mut reader = image::ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|_| "Invalid artwork.")?;
    if !matches!(
        reader.format(),
        Some(image::ImageFormat::Png | image::ImageFormat::Jpeg | image::ImageFormat::WebP)
    ) {
        return Err("Unsupported artwork format.".into());
    }
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    limits.max_alloc = Some(64 * 1024 * 1024);
    reader.limits(limits);
    let decoded = reader
        .decode()
        .map_err(|_| "Artwork is corrupt or exceeds decoding limits.")?;
    // Only ever scaled down: `thumbnail` also scales a small picture UP to fill the box, which turned a
    // 184 px achievement icon (2 KB) into a 1600 px PNG of 1.7 MB and filled the 1 GiB cache.
    let image = if decoded.width() > 1600 || decoded.height() > 1600 {
        decoded.thumbnail(1600, 1600)
    } else {
        decoded
    };
    let mut output = Cursor::new(Vec::new());
    image
        .write_to(&mut output, image::ImageFormat::Png)
        .map_err(|_| "Artwork conversion failed.")?;
    let bytes = output.into_inner();
    if bytes.len() > MAX_DOWNLOAD {
        return Err("Converted artwork exceeds limits.".into());
    }
    Ok(bytes)
}

/// Largest picture the artwork picker applies: SteamGridDB backgrounds reach 19 MB as WebP.
pub const MAX_PICK: usize = 32 * 1024 * 1024;
const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];

impl ArtworkCache {
    /// Downloads a picture the person picked in the artwork picker and stores it scaled down to fit
    /// `fit` (width, height). Unlike `download`, it takes Windows icons and pictures up to 32 MB, and
    /// what the file is comes from its bytes, not from the server's header (SteamGridDB sends icons as
    /// `image/x-icon`). The messages are the ones the picker shows on the card.
    pub async fn download_pick(&self, url: &str, fit: (u32, u32)) -> Result<String, String> {
        validate_artwork_url(url)
            .map_err(|_| "This picture's address is not allowed.".to_owned())?;
        // The preview and then Apply ask for the same picture at the same size: it is fetched once.
        let known = format!("pick:{}x{}:{url}", fit.0, fit.1);
        if let Some(relative) = self.remembered(&known) {
            return Ok(relative);
        }
        let permit = self
            .page_slots
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| "Artwork cancelled.")?;
        if let Some(relative) = self.remembered(&known) {
            return Ok(relative);
        }
        let unreachable = || {
            "The picture could not be downloaded. Check the connection and try again.".to_owned()
        };
        let mut response = self.fetch(url).await.map_err(|_| unreachable())?;
        if !response.status().is_success() {
            return Err("The site did not send this picture.".into());
        }
        let mime = response
            .headers()
            .get("content-type")
            .and_then(|s| s.to_str().ok())
            .unwrap_or("")
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        if !(mime.is_empty()
            || mime.starts_with("image/")
            || matches!(
                mime.as_str(),
                "application/octet-stream" | "binary/octet-stream"
            ))
        {
            return Err("This file is not a picture.".into());
        }
        let too_big = || "This picture is larger than 32 MB.".to_owned();
        if response
            .content_length()
            .is_some_and(|n| n > MAX_PICK as u64)
        {
            return Err(too_big());
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| unreachable())? {
            if bytes.len() + chunk.len() > MAX_PICK {
                return Err(too_big());
            }
            bytes.extend_from_slice(&chunk);
        }
        let cache = self.clone();
        let relative = tokio::task::spawn_blocking(move || {
            let _permit = permit;
            cache.store_converted(convert_pick(&bytes, fit)?)
        })
        .await
        .map_err(|_| "This picture could not be opened.".to_owned())??;
        // Kept for this run only: the next run drops it, as it is not a picture address.
        if let Ok(mut recent) = self.recent.lock() {
            recent.insert(known, relative.clone());
        }
        Ok(relative)
    }
}

/// Checks a picked picture (PNG, JPEG, WebP or a Windows icon) and re-encodes it as PNG, scaled down
/// with a high-quality filter to fit `fit` and never scaled up. A PNG that would still be too large to
/// keep is made smaller until it fits.
pub fn convert_pick(bytes: &[u8], fit: (u32, u32)) -> Result<Vec<u8>, String> {
    if bytes.len() > MAX_PICK {
        return Err("This picture is larger than 32 MB.".into());
    }
    let frame;
    let bytes = if bytes.starts_with(&[0, 0, 1, 0]) {
        frame = largest_icon_frame(bytes).ok_or("This icon file is damaged.")?;
        &frame[..]
    } else {
        bytes
    };
    let mut reader = image::ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|_| "This picture could not be opened.")?;
    if !matches!(
        reader.format(),
        Some(
            image::ImageFormat::Png
                | image::ImageFormat::Jpeg
                | image::ImageFormat::WebP
                | image::ImageFormat::Ico
        )
    ) {
        return Err("This picture's format is not supported (PNG, JPEG, WebP or ICO).".into());
    }
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(16_384);
    limits.max_image_height = Some(16_384);
    // A 6661 × 2538 logo needs 68 MB once decoded.
    limits.max_alloc = Some(256 * 1024 * 1024);
    reader.limits(limits);
    let decoded = reader
        .decode()
        .map_err(|_| "This picture is damaged or too large to open.")?;
    let mut image = if decoded.width() > fit.0 || decoded.height() > fit.1 {
        decoded.resize(fit.0, fit.1, image::imageops::FilterType::Lanczos3)
    } else {
        decoded
    };
    for _ in 0..5 {
        let mut output = Cursor::new(Vec::new());
        image
            .write_to(&mut output, image::ImageFormat::Png)
            .map_err(|_| "This picture could not be converted.")?;
        let png = output.into_inner();
        if png.len() <= MAX_DOWNLOAD {
            return Ok(png);
        }
        let (width, height) = (image.width() * 3 / 4, image.height() * 3 / 4);
        image = image.resize(width, height, image::imageops::FilterType::Lanczos3);
    }
    Err("This picture is too large to keep, even scaled down.".into())
}

/// The biggest picture inside a Windows icon file: its PNG, or a one-picture icon around it. The image
/// crate picks by colour depth before size, and many icons list their 256 px PNG with a depth of 0, so a
/// 48 px picture would win.
fn largest_icon_frame(bytes: &[u8]) -> Option<Vec<u8>> {
    let count = usize::from(u16::from_le_bytes([*bytes.get(4)?, *bytes.get(5)?]));
    if count == 0 || count > 256 {
        return None;
    }
    // (area, colour depth), the picture's bytes, its directory entry.
    type Frame<'a> = ((u64, u16), &'a [u8], [u8; 16]);
    let mut best: Option<Frame> = None;
    for index in 0..count {
        let entry: [u8; 16] = bytes
            .get(6 + index * 16..22 + index * 16)?
            .try_into()
            .ok()?;
        let size = u32::from_le_bytes(entry[8..12].try_into().ok()?) as usize;
        let offset = u32::from_le_bytes(entry[12..16].try_into().ok()?) as usize;
        let Some(data) = offset
            .checked_add(size)
            .and_then(|end| bytes.get(offset..end))
        else {
            continue;
        };
        let side = |byte: u8| if byte == 0 { 256 } else { u32::from(byte) };
        let (width, height) = if data.starts_with(&PNG_SIGNATURE) && data.len() >= 24 {
            (
                u32::from_be_bytes(data[16..20].try_into().ok()?),
                u32::from_be_bytes(data[20..24].try_into().ok()?),
            )
        } else {
            (side(entry[0]), side(entry[1]))
        };
        let score = (
            u64::from(width) * u64::from(height),
            u16::from_le_bytes([entry[6], entry[7]]),
        );
        if best.as_ref().is_none_or(|(known, _, _)| score > *known) {
            best = Some((score, data, entry));
        }
    }
    let (_, data, mut entry) = best?;
    if data.starts_with(&PNG_SIGNATURE) {
        return Some(data.to_vec());
    }
    entry[12..16].copy_from_slice(&22u32.to_le_bytes());
    let mut single = vec![0, 0, 1, 0, 1, 0];
    single.extend_from_slice(&entry);
    single.extend_from_slice(data);
    Some(single)
}
#[cfg(test)]
mod tests {
    use super::*;
    fn png(width: u32, height: u32) -> Vec<u8> {
        let mut bytes = Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(width, height)
            .write_to(&mut bytes, image::ImageFormat::Png)
            .unwrap();
        bytes.into_inner()
    }

    #[test]
    fn a_small_picture_keeps_its_size_and_a_large_one_is_scaled_down() {
        let size = |bytes: &[u8]| {
            let decoded = image::load_from_memory(&convert(bytes, MAX_DOWNLOAD).unwrap()).unwrap();
            (decoded.width(), decoded.height())
        };
        // An achievement icon is 184 px: it must not grow to the 1600 px box (it became 1.7 MB).
        assert_eq!(size(&png(184, 184)), (184, 184));
        assert_eq!(size(&png(600, 900)), (600, 900));
        assert_eq!(size(&png(1600, 900)), (1600, 900));
        // Larger than the box on one side: scaled down to fit, keeping the proportions.
        assert_eq!(size(&png(3200, 1600)), (1600, 800));
        assert_eq!(size(&png(1000, 4000)), (400, 1600));
        assert!(convert(&png(184, 184), MAX_DOWNLOAD).unwrap().len() < 20_000);
    }

    #[test]
    fn validates_content_reuses_hashes_and_rejects_traversal() {
        let temp = tempfile::tempdir().unwrap();
        let cache = ArtworkCache::new(temp.path()).unwrap();
        assert!(cache.store_bytes(b"<svg onload='bad()'>").is_err());
        let mut bytes = Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(20, 20)
            .write_to(&mut bytes, image::ImageFormat::Png)
            .unwrap();
        let a = cache.store_bytes(bytes.get_ref()).unwrap();
        assert_eq!(cache.store_bytes(bytes.get_ref()).unwrap(), a);
        assert!(cache.read(&a).is_ok());
        assert!(cache.read("../secret").is_err());
        assert_eq!(fs::read_dir(&cache.root).unwrap().count(), 1);
        fs::write(
            cache.root.join(a.strip_prefix("images/").unwrap()),
            b"corrupt",
        )
        .unwrap();
        assert!(cache.read(&a).is_err());
    }
}

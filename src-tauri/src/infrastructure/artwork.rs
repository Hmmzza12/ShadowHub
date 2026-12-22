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
    time::{Duration, Instant},
};
use tokio::sync::{oneshot, Semaphore};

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

/// Downloads at once, by what they are for. Each kind has places of its own, so a Store page full of
/// pictures that never arrive cannot use up the ones the library needs. Eight in all, whatever is asked for,
/// spread over several picture servers.
const LIBRARY_PLACES: usize = 2;
const WEB_PLACES: usize = 4;
const PICK_PLACES: usize = 2;

/// How long a download may take.
#[derive(Clone, Copy)]
struct Patience {
    /// With nothing arriving at all.
    silence: Duration,
    /// Altogether, for one that is slow but still arriving (its redirects included).
    total: Duration,
}
const PATIENCE: Patience = Patience {
    silence: Duration::from_secs(8),
    total: Duration::from_secs(20),
};

/// Why a picture did not come. Only `Missing` says something about the picture itself; every other reason
/// is about this moment, so the page keeps its calm placeholder and asks again.
#[derive(Clone, Debug, Eq, PartialEq)]
enum Fail {
    /// The server says there is no such picture, or what it sent is not one.
    Missing,
    /// It stopped arriving, or took too long.
    Timeout,
    /// The server could not be reached.
    Unreachable,
    /// Not asked for: the last few could not be reached either.
    Offline,
    /// The page that wanted it was left.
    Cancelled,
    Other(String),
}
impl Fail {
    fn of(error: &reqwest::Error) -> Self {
        if error.is_connect() {
            Self::Unreachable
        } else if error.is_timeout() {
            Self::Timeout
        } else {
            Self::Other("Artwork download interrupted.".into())
        }
    }
    /// What the page is told (`picture-errors.ts` reads these).
    fn code(self) -> String {
        match self {
            Self::Missing => "picture_missing".into(),
            Self::Timeout => "picture_timeout".into(),
            Self::Unreachable => "picture_unreachable".into(),
            Self::Offline => "picture_offline".into(),
            Self::Cancelled => "picture_cancelled".into(),
            Self::Other(message) => message,
        }
    }
    fn message(self) -> String {
        match self {
            Self::Missing => "Artwork server rejected the request.".into(),
            Self::Timeout | Self::Unreachable | Self::Offline | Self::Cancelled => {
                "Artwork download unavailable.".into()
            }
            Self::Other(message) => message,
        }
    }
}

/// Pictures that could not be reached, one after another, before the rest are not asked for.
const UNREACHABLE_IN_A_ROW: u32 = 4;
const FIRST_PAUSE: Duration = Duration::from_secs(15);
const LONGEST_PAUSE: Duration = Duration::from_secs(120);

/// Whether the picture servers answer. With no connection, a page of pictures must not try every one of
/// them: after a few in a row the rest are told so at once, and one is tried again a little later.
#[derive(Default)]
struct Reach {
    in_a_row: u32,
    pause: Option<(Instant, Duration)>,
}
impl Reach {
    fn paused(&self, now: Instant) -> bool {
        self.pause.is_some_and(|(until, _)| now < until)
    }
    fn failed(&mut self, now: Instant) {
        self.in_a_row = self.in_a_row.saturating_add(1);
        // The downloads that were already running when the pause began do not make it longer.
        if self.in_a_row >= UNREACHABLE_IN_A_ROW && !self.paused(now) {
            let length = self
                .pause
                .map_or(FIRST_PAUSE, |(_, last)| (last * 2).min(LONGEST_PAUSE));
            self.pause = Some((now + length, length));
        }
    }
    fn answered(&mut self) {
        *self = Self::default();
    }
}

/// The places for one kind of picture.
#[derive(Clone)]
struct Lane {
    places: Arc<Semaphore>,
    /// Kept for pictures a page asks for by address.
    reach: Option<Arc<Mutex<Reach>>>,
}
impl Lane {
    fn new(places: usize) -> Self {
        Self {
            places: Arc::new(Semaphore::new(places)),
            reach: None,
        }
    }
    fn watched(places: usize) -> Self {
        Self {
            reach: Some(Arc::default()),
            ..Self::new(places)
        }
    }
    fn paused(&self) -> bool {
        self.reach
            .as_ref()
            .and_then(|reach| reach.lock().ok())
            .is_some_and(|reach| reach.paused(Instant::now()))
    }
    fn note<T>(&self, result: &Result<T, Fail>) {
        let Some(mut reach) = self.reach.as_ref().and_then(|reach| reach.lock().ok()) else {
            return;
        };
        match result {
            Err(Fail::Unreachable) => reach.failed(Instant::now()),
            // A server that answers, even to say no, is a connection. Silence says neither.
            Ok(_) | Err(Fail::Missing) => reach.answered(),
            Err(_) => {}
        }
    }
}

/// The downloads a page is waiting for, by address, so that leaving the page can stop them.
type Stops = Arc<Mutex<HashMap<String, Vec<(uuid::Uuid, oneshot::Sender<()>)>>>>;

#[derive(Clone)]
pub struct ArtworkCache {
    root: PathBuf,
    client: reqwest::Client,
    patience: Patience,
    /// The library's own pictures and its workers'.
    library: Lane,
    /// Pictures a page is waiting for (the Store's tiles): a long background fill never keeps a tile grey,
    /// and a page never holds the workers back.
    web: Lane,
    /// A picture the person picked for a game: behind neither of the others.
    picks: Lane,
    stops: Stops,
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
            client: Self::client(PATIENCE)?,
            patience: PATIENCE,
            library: Lane::new(LIBRARY_PLACES),
            web: Lane::watched(WEB_PLACES),
            picks: Lane::new(PICK_PLACES),
            stops: Arc::default(),
            write: Arc::new(Mutex::new(())),
            recent: Arc::new(Mutex::new(recent)),
            saving: Arc::new(AtomicBool::new(false)),
        })
    }
    fn client(patience: Patience) -> Result<reqwest::Client, String> {
        reqwest::Client::builder()
            .timeout(patience.total)
            .read_timeout(patience.silence)
            .connect_timeout(patience.silence)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| "Artwork HTTP setup failed.".into())
    }
    pub async fn download(&self, url: &str) -> Result<String, String> {
        validate_artwork_url(url)?;
        self.take(url, &self.library).await.map_err(Fail::message)
    }
    /// `download` for the still picture of something the person picked.
    pub async fn download_for_pick(&self, url: &str) -> Result<String, String> {
        validate_artwork_url(url)?;
        self.take(url, &self.picks).await.map_err(Fail::message)
    }
    /// `download` for a picture a page is waiting for: it does not queue behind the library's workers, and
    /// `stop_for_page` ends it. The error is a code (`Fail::code`).
    pub async fn download_for_page(&self, url: &str) -> Result<String, String> {
        validate_artwork_url(url)?;
        self.take_for_page(url).await.map_err(Fail::code)
    }
    async fn take_for_page(&self, url: &str) -> Result<String, Fail> {
        let (stop, stopped) = oneshot::channel();
        let id = uuid::Uuid::new_v4();
        if let Ok(mut stops) = self.stops.lock() {
            stops.entry(url.to_owned()).or_default().push((id, stop));
        }
        // Dropping the download closes its connection and gives its place back.
        let result = tokio::select! {
            result = self.take(url, &self.web) => result,
            _ = stopped => Err(Fail::Cancelled),
        };
        if let Ok(mut stops) = self.stops.lock() {
            if let Some(waiting) = stops.get_mut(url) {
                waiting.retain(|(known, _)| *known != id);
                if waiting.is_empty() {
                    stops.remove(url);
                }
            }
        }
        result
    }
    /// The page left: its download of this address stops now. One that has already arrived is still kept.
    pub fn stop_for_page(&self, url: &str) {
        let waiting = self.stops.lock().ok().and_then(|mut all| all.remove(url));
        for (_, stop) in waiting.into_iter().flatten() {
            let _ = stop.send(());
        }
    }
    /// The picture this address gave before, for a page with no connection.
    pub fn known_for_page(&self, url: &str) -> Result<String, String> {
        validate_artwork_url(url)?;
        self.remembered(url).ok_or_else(|| Fail::Offline.code())
    }
    /// The connection is back: pictures are asked for again now, not when the pause ends.
    pub fn connection_is_back(&self) {
        if let Some(mut reach) = self.web.reach.as_ref().and_then(|reach| reach.lock().ok()) {
            reach.answered();
        }
    }
    /// The stored picture this address gave before, when it is still there and intact.
    fn remembered(&self, url: &str) -> Option<String> {
        let relative = self.recent.lock().ok()?.get(url)?;
        self.read(&relative).is_ok().then_some(relative)
    }
    /// An address that was already checked, downloaded in this lane.
    async fn take(&self, url: &str, lane: &Lane) -> Result<String, Fail> {
        // A picture that is already here never waits for a place in the queue.
        if let Some(relative) = self.remembered(url) {
            return Ok(relative);
        }
        if lane.paused() {
            return Err(Fail::Offline);
        }
        let permit = lane
            .places
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| Fail::Cancelled)?;
        // The same picture may have been fetched by another request while this one waited.
        if let Some(relative) = self.remembered(url) {
            return Ok(relative);
        }
        // So may the connection have gone.
        if lane.paused() {
            return Err(Fail::Offline);
        }
        let bytes = tokio::time::timeout(self.patience.total, self.body(url))
            .await
            .unwrap_or(Err(Fail::Timeout));
        lane.note(&bytes);
        let bytes = bytes?;
        let cache = self.clone();
        let address = url.to_owned();
        // Kept and remembered even when the page leaves at this moment: the work is already done.
        let relative = tokio::task::spawn_blocking(move || {
            let _permit = permit;
            let relative = cache.store_bytes(&bytes)?;
            cache
                .recent
                .lock()
                .map_err(|_| "Artwork cache unavailable.")?
                .insert(address, relative.clone());
            Ok::<_, String>(relative)
        })
        .await
        .map_err(|_| Fail::Other("Artwork decoder failed.".into()))?
        .map_err(Fail::Other)?;
        self.save_soon();
        Ok(relative)
    }
    /// One picture's bytes, as the server sent them.
    async fn body(&self, url: &str) -> Result<Vec<u8>, Fail> {
        let mut response = self.fetch(url).await?;
        let status = response.status();
        if !status.is_success() {
            // "Too many requests" and a server's own trouble pass; anything else is its answer.
            return Err(
                if status.is_server_error() || matches!(status.as_u16(), 408 | 429) {
                    Fail::Other("Artwork server rejected the request.".into())
                } else {
                    Fail::Missing
                },
            );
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
            return Err(Fail::Missing);
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|e| Fail::of(&e))? {
            if bytes.len() + chunk.len() > MAX_DOWNLOAD {
                return Err(Fail::Missing);
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok(bytes)
    }
    /// One picture's response. Steam's picture hosts answer some addresses with a redirect to another of
    /// their own hosts (`shared.cloudflare.steamstatic.com` now sends everything on to `shared.steamstatic.com`),
    /// so up to two redirects are followed, each one only to an address the cache would have accepted itself.
    async fn fetch(&self, url: &str) -> Result<reqwest::Response, Fail> {
        let mut next = url.to_owned();
        for _ in 0..3 {
            let response = self
                .client
                .get(&next)
                .send()
                .await
                .map_err(|e| Fail::of(&e))?;
            if !response.status().is_redirection() {
                return Ok(response);
            }
            let target = response
                .headers()
                .get("location")
                .and_then(|value| value.to_str().ok())
                .and_then(|location| reqwest::Url::parse(&next).ok()?.join(location).ok())
                .map(|joined| joined.to_string())
                .ok_or(Fail::Missing)?;
            validate_artwork_url(&target).map_err(|_| Fail::Missing)?;
            next = target;
        }
        Err(Fail::Missing)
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
            .picks
            .places
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| "Artwork cancelled.")?;
        let mut response = self.fetch(url).await.map_err(Fail::message)?;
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
            .picks
            .places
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

    /// A picture server on this PC. An address with "stuck" in it is accepted and never answered, "slow"
    /// sends its picture a piece at a time, "none" is not found, and anything else sends a small picture.
    /// Answers with its address and how many connections are open right now.
    async fn server() -> (String, Arc<std::sync::atomic::AtomicUsize>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let open = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let count = open.clone();
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let count = count.clone();
                count.fetch_add(1, Ordering::SeqCst);
                tokio::spawn(async move {
                    let mut request = [0u8; 2048];
                    let read = socket.read(&mut request).await.unwrap_or(0);
                    let line = String::from_utf8_lossy(&request[..read]).to_string();
                    let line = line.lines().next().unwrap_or("").to_owned();
                    if line.contains("stuck") {
                        // Until the other side hangs up.
                        while socket.read(&mut request).await.is_ok_and(|n| n > 0) {}
                    } else if line.contains("none") {
                        let _ = socket
                            .write_all(b"HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\nconnection: close\r\n\r\n")
                            .await;
                    } else {
                        let body = png(20, 20);
                        let head = format!(
                            "HTTP/1.1 200 OK\r\ncontent-type: image/png\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
                            body.len()
                        );
                        let _ = socket.write_all(head.as_bytes()).await;
                        if line.contains("slow") {
                            for piece in body.chunks(body.len().div_ceil(6)) {
                                tokio::time::sleep(Duration::from_millis(150)).await;
                                let _ = socket.write_all(piece).await;
                                let _ = socket.flush().await;
                            }
                        } else {
                            let _ = socket.write_all(&body).await;
                        }
                    }
                    count.fetch_sub(1, Ordering::SeqCst);
                });
            }
        });
        (address, open)
    }
    fn impatient(root: &Path, silence: u64, total: u64) -> ArtworkCache {
        let patience = Patience {
            silence: Duration::from_millis(silence),
            total: Duration::from_millis(total),
        };
        ArtworkCache {
            client: ArtworkCache::client(patience).unwrap(),
            patience,
            ..ArtworkCache::new(root).unwrap()
        }
    }
    async fn until(what: &str, test: impl Fn() -> bool) {
        for _ in 0..500 {
            if test() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("never happened: {what}");
    }

    #[tokio::test]
    async fn stuck_store_downloads_never_delay_a_library_picture_or_a_pick() {
        let temp = tempfile::tempdir().unwrap();
        // Nothing gives up during this test: the library picture must not need that.
        let cache = impatient(temp.path(), 60_000, 60_000);
        let (server, open) = server().await;
        let stuck: Vec<_> = (0..12)
            .map(|n| {
                let (cache, url) = (cache.clone(), format!("{server}/stuck-{n}.png"));
                tokio::spawn(async move { cache.take_for_page(&url).await })
            })
            .collect();
        // The Store has all of its places, and no more than those.
        until("the store's places are full", || {
            open.load(Ordering::SeqCst) == WEB_PLACES
        })
        .await;
        let soon = Duration::from_secs(5);
        let library = format!("{server}/library.png");
        let picked = format!("{server}/picked.png");
        tokio::time::timeout(soon, cache.take(&library, &cache.library))
            .await
            .expect("the library picture waited for the Store")
            .unwrap();
        tokio::time::timeout(soon, cache.take(&picked, &cache.picks))
            .await
            .expect("the picked picture waited for the Store")
            .unwrap();
        assert_eq!(open.load(Ordering::SeqCst), WEB_PLACES);
        assert!(stuck.iter().all(|one| !one.is_finished()));
        stuck.iter().for_each(|one| one.abort());
    }

    #[tokio::test]
    async fn a_stuck_picture_gives_up_and_frees_its_place_but_a_slow_one_is_let_finish() {
        let temp = tempfile::tempdir().unwrap();
        let cache = impatient(temp.path(), 400, 10_000);
        let (server, _) = server().await;
        let stuck: Vec<_> = (0..WEB_PLACES)
            .map(|n| {
                let (cache, url) = (cache.clone(), format!("{server}/stuck-{n}.png"));
                tokio::spawn(async move { cache.take_for_page(&url).await })
            })
            .collect();
        tokio::time::sleep(Duration::from_millis(50)).await;
        // It waits for a place, then takes about a second in all, well past the silence allowed.
        let slow = tokio::time::timeout(
            Duration::from_secs(8),
            cache.take_for_page(&format!("{server}/slow.png")),
        )
        .await
        .expect("no place came free");
        assert!(slow.is_ok(), "{slow:?}");
        for one in stuck {
            assert_eq!(one.await.unwrap(), Err(Fail::Timeout));
        }
    }

    #[tokio::test]
    async fn one_that_arrives_for_ever_still_ends() {
        let temp = tempfile::tempdir().unwrap();
        let cache = impatient(temp.path(), 400, 500);
        let (server, _) = server().await;
        assert_eq!(
            cache.take_for_page(&format!("{server}/slow.png")).await,
            Err(Fail::Timeout)
        );
        assert_eq!(cache.web.places.available_permits(), WEB_PLACES);
    }

    #[tokio::test]
    async fn leaving_the_page_stops_its_downloads_and_closes_their_connections() {
        let temp = tempfile::tempdir().unwrap();
        let cache = impatient(temp.path(), 60_000, 60_000);
        let (server, open) = server().await;
        let urls: Vec<_> = (0..6).map(|n| format!("{server}/stuck-{n}.png")).collect();
        let left: Vec<_> = urls
            .iter()
            .map(|url| {
                let (cache, url) = (cache.clone(), url.clone());
                tokio::spawn(async move { cache.take_for_page(&url).await })
            })
            .collect();
        until("downloads running", || {
            open.load(Ordering::SeqCst) == WEB_PLACES
        })
        .await;
        // The waiting ones too.
        urls.iter().for_each(|url| cache.stop_for_page(url));
        for one in left {
            assert_eq!(one.await.unwrap(), Err(Fail::Cancelled));
        }
        until("connections closed", || open.load(Ordering::SeqCst) == 0).await;
        assert_eq!(cache.web.places.available_permits(), WEB_PLACES);
        assert!(cache.stops.lock().unwrap().is_empty());
        // Stopping something that is not running does nothing, and the page can come back.
        cache.stop_for_page(&urls[0]);
        assert!(cache
            .take_for_page(&format!("{server}/back.png"))
            .await
            .is_ok());
    }

    #[tokio::test]
    async fn a_failure_is_never_remembered_and_a_missing_picture_is_told_apart() {
        let temp = tempfile::tempdir().unwrap();
        let cache = impatient(temp.path(), 200, 1_000);
        let (server, _) = server().await;
        let gone = format!("{server}/none.png");
        assert_eq!(cache.take_for_page(&gone).await, Err(Fail::Missing));
        let stuck = format!("{server}/stuck.png");
        assert_eq!(cache.take_for_page(&stuck).await, Err(Fail::Timeout));
        assert!(cache.remembered(&gone).is_none() && cache.remembered(&stuck).is_none());
        // The page is told by code; an address that is not a picture host is refused as before.
        assert_eq!(Fail::Timeout.code(), "picture_timeout");
        assert!(cache.download_for_page(&gone).await.is_err());
    }

    #[tokio::test]
    async fn with_no_connection_only_a_few_are_tried_and_it_starts_again_when_it_is_back() {
        let temp = tempfile::tempdir().unwrap();
        let cache = impatient(temp.path(), 5_000, 5_000);
        // A port nothing listens on.
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let nobody = format!("http://{}", listener.local_addr().unwrap());
        drop(listener);
        let mut answers = Vec::new();
        for n in 0..24 {
            answers.push(cache.take_for_page(&format!("{nobody}/{n}.png")).await);
        }
        let tried = answers
            .iter()
            .filter(|one| **one == Err(Fail::Unreachable))
            .count();
        assert_eq!(tried, UNREACHABLE_IN_A_ROW as usize);
        assert_eq!(answers.last(), Some(&Err(Fail::Offline)));
        // The library's own pictures do not follow the page's pause.
        let (server, _) = server().await;
        let library = format!("{server}/library.png");
        assert!(cache.take(&library, &cache.library).await.is_ok());
        // One that is already here is shown with no connection.
        assert!(cache.take_for_page(&library).await.is_ok());
        let new = format!("{server}/new.png");
        assert_eq!(cache.take_for_page(&new).await, Err(Fail::Offline));
        cache.connection_is_back();
        assert!(cache.take_for_page(&new).await.is_ok());
    }

    #[test]
    fn the_pause_ends_by_itself_tries_one_and_grows_while_nothing_answers() {
        let start = Instant::now();
        let mut reach = Reach::default();
        for _ in 0..UNREACHABLE_IN_A_ROW {
            assert!(!reach.paused(start));
            reach.failed(start);
        }
        assert!(reach.paused(start + FIRST_PAUSE - Duration::from_millis(1)));
        let again = start + FIRST_PAUSE;
        assert!(!reach.paused(again));
        // One more failure is enough now, and the next pause is longer.
        reach.failed(again);
        assert!(reach.paused(again + FIRST_PAUSE));
        assert!(!reach.paused(again + FIRST_PAUSE * 2));
        let mut now = again;
        for _ in 0..10 {
            now += LONGEST_PAUSE;
            reach.failed(now);
        }
        assert!(!reach.paused(now + LONGEST_PAUSE));
        reach.answered();
        assert!(!reach.paused(now));
    }
}

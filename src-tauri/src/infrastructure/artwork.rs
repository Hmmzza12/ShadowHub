//! Validated raster cache; arbitrary remote URLs and filesystem paths are not accepted.
use crate::persistence::metadata_snapshot::{valid_image_path, validate_artwork_url};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{self, OpenOptions},
    io::{Cursor, Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::sync::Semaphore;

const MAX_DOWNLOAD: usize = 8 * 1024 * 1024;
const MAX_CACHE: u64 = 1024 * 1024 * 1024;
#[derive(Clone)]
pub struct ArtworkCache {
    root: PathBuf,
    client: reqwest::Client,
    slots: Arc<Semaphore>,
    write: Arc<Mutex<()>>,
    recent: Arc<Mutex<BTreeMap<String, String>>>,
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
        Ok(Self {
            root,
            client: reqwest::Client::builder()
                .timeout(Duration::from_secs(20))
                .connect_timeout(Duration::from_secs(8))
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(|_| "Artwork HTTP setup failed.")?,
            slots: Arc::new(Semaphore::new(2)),
            write: Arc::new(Mutex::new(())),
            recent: Arc::new(Mutex::new(BTreeMap::new())),
        })
    }
    pub async fn download(&self, url: &str) -> Result<String, String> {
        validate_artwork_url(url)?;
        let permit = self
            .slots
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| "Artwork cancelled.")?;
        let existing = self
            .recent
            .lock()
            .map_err(|_| "Artwork cache unavailable.")?
            .get(url)
            .cloned();
        if let Some(relative) = existing.filter(|p| self.read(p).is_ok()) {
            return Ok(relative);
        }
        let mut response = self
            .client
            .get(url)
            .send()
            .await
            .map_err(|_| "Artwork download unavailable.")?;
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
        let mut recent = self
            .recent
            .lock()
            .map_err(|_| "Artwork cache unavailable.")?;
        if recent.len() >= 300 {
            recent.pop_first();
        }
        recent.insert(url.to_owned(), relative.clone());
        Ok(relative)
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

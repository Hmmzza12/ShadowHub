//! The desktop wallpaper's main colour, for Glass's "My desktop" background (D93).
//!
//! Windows draws a window's Mica or Acrylic as a flat grey while the window is not the active one. Glass
//! covers that with its own tint taken from the wallpaper, so the window keeps its colour. The wallpaper
//! is found through Windows (the file it is showing now), its main colour is worked out once from a small
//! copy of it, and the answer is kept until the wallpaper changes: a different file, or the same file
//! written again (a slideshow rewrites one file). Nothing is sent anywhere, and the picture is only read.
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// A wallpaper bigger than this is not read: its colour is not worth the memory.
const MAX_BYTES: u64 = 64 * 1024 * 1024;
/// The dark the tint is mixed with, so white text stays readable on any wallpaper (Glass's own panel colour).
const BASE: [f32; 3] = [18.0, 18.0, 22.0];

/// The wallpaper that was read last, with the colour made from it (None: not a picture we can read).
static KNOWN: Mutex<Option<(String, Option<String>)>> = Mutex::new(None);

/// The file Windows is showing as the wallpaper, or None (a solid colour, or not Windows).
#[cfg(windows)]
fn wallpaper_path() -> Option<PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SystemParametersInfoW, SPI_GETDESKWALLPAPER,
    };
    let mut buffer = [0u16; 1024];
    // SAFETY: the buffer is 1024 UTF-16 units long and that length is what Windows is told.
    let ok = unsafe {
        SystemParametersInfoW(
            SPI_GETDESKWALLPAPER,
            buffer.len() as u32,
            buffer.as_mut_ptr().cast(),
            0,
        )
    };
    if ok == 0 {
        return None;
    }
    let end = buffer.iter().position(|unit| *unit == 0)?;
    (end > 0).then(|| PathBuf::from(std::ffi::OsString::from_wide(&buffer[..end])))
}

#[cfg(not(windows))]
fn wallpaper_path() -> Option<PathBuf> {
    None
}

/// What identifies this wallpaper: where it is, when it was written and how big it is.
fn key_of(path: &Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_BYTES {
        return None;
    }
    let written = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |time| time.as_secs());
    Some(format!("{}|{}|{}", path.display(), written, meta.len()))
}

/// The tint of an average colour: the colourful pixels count more (a grey sky does not decide the colour of
/// a picture of a sunset), then it is mixed with Glass's dark and kept from being bright.
pub fn tint_of(pixels: impl Iterator<Item = [u8; 3]>) -> Option<String> {
    let (mut sum, mut weight) = ([0f32; 3], 0f32);
    for [r, g, b] in pixels {
        let (r, g, b) = (f32::from(r), f32::from(g), f32::from(b));
        let spread = r.max(g).max(b) - r.min(g).min(b);
        let w = 1.0 + spread / 32.0;
        sum[0] += r * w;
        sum[1] += g * w;
        sum[2] += b * w;
        weight += w;
    }
    if weight <= 0.0 {
        return None;
    }
    let mut mixed = [0f32; 3];
    for i in 0..3 {
        mixed[i] = (sum[i] / weight) * 0.55 + BASE[i] * 0.45;
    }
    // Rec. 709 luma: past 80 (of 255) the tint is brought down, so white text keeps its contrast.
    let luma = 0.2126 * mixed[0] + 0.7152 * mixed[1] + 0.0722 * mixed[2];
    let scale = if luma > 80.0 { 80.0 / luma } else { 1.0 };
    let byte = |value: f32| (value * scale).round().clamp(0.0, 255.0) as u8;
    Some(format!(
        "#{:02x}{:02x}{:02x}",
        byte(mixed[0]),
        byte(mixed[1]),
        byte(mixed[2])
    ))
}

/// The colour of one wallpaper file: a small copy of it, its pixels averaged.
fn colour_of(path: &Path) -> Option<String> {
    let mut reader = image::ImageReader::open(path)
        .ok()?
        .with_guessed_format()
        .ok()?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(16_384);
    limits.max_image_height = Some(16_384);
    limits.max_alloc = Some(512 * 1024 * 1024);
    reader.limits(limits);
    let small = reader.decode().ok()?.thumbnail(48, 27).to_rgb8();
    tint_of(small.pixels().map(|pixel| pixel.0))
}

/// The tint for the wallpaper Windows shows now: the one kept when it is the same wallpaper as the last
/// time, worked out again when it is not. None when there is no picture to take it from.
pub fn current_tint() -> Option<String> {
    let path = wallpaper_path()?;
    let key = key_of(&path)?;
    if let Ok(known) = KNOWN.lock() {
        if let Some((kept, colour)) = known.as_ref() {
            if *kept == key {
                return colour.clone();
            }
        }
    }
    let colour = colour_of(&path);
    if let Ok(mut known) = KNOWN.lock() {
        *known = Some((key, colour.clone()));
    }
    colour
}

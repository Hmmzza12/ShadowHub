//! The size of the main window (D1): on the very first launch about 75% of the screen's work area,
//! centred and never larger than it; later launches keep the size the window had when it was closed.
//! Only a width and a height are kept, in a small file beside the data (never the position, never
//! anything about the screen).

use std::path::{Path, PathBuf};

/// The smallest the window can be (D33).
pub const MIN_WIDTH: f64 = 960.0;
pub const MIN_HEIGHT: f64 = 600.0;
const FIRST_LAUNCH_SHARE: f64 = 0.75;
const FILE: &str = "window-size.json";

/// A size in logical pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Size {
    pub width: f64,
    pub height: f64,
}

/// About 75% of the work area, never below the minimum and never above the work area itself.
pub fn first_launch(work: Size) -> Size {
    fit(
        Size {
            width: (work.width * FIRST_LAUNCH_SHARE).round(),
            height: (work.height * FIRST_LAUNCH_SHARE).round(),
        },
        work,
    )
}

/// A size that was kept, brought back inside what the screen allows now (a smaller screen, say).
pub fn fit(size: Size, work: Size) -> Size {
    let clamp = |value: f64, min: f64, max: f64| {
        let value = if value.is_finite() { value } else { min };
        // A work area smaller than the minimum wins: the window is never larger than the screen.
        value.max(min).min(max.max(1.0))
    };
    Size {
        width: clamp(size.width, MIN_WIDTH.min(work.width), work.width),
        height: clamp(size.height, MIN_HEIGHT.min(work.height), work.height),
    }
}

fn file(data_root: &Path) -> PathBuf {
    data_root.join(FILE)
}

/// The size kept from the last close, if there is a readable one.
pub fn load(data_root: &Path) -> Option<Size> {
    let text = std::fs::read_to_string(file(data_root)).ok()?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    let width = value.get("width")?.as_f64()?;
    let height = value.get("height")?.as_f64()?;
    (width.is_finite() && height.is_finite() && width > 0.0 && height > 0.0)
        .then_some(Size { width, height })
}

/// Keeps the size of the window (a failed write only means the next start uses the first-launch size).
pub fn save(data_root: &Path, size: Size) {
    let text = serde_json::json!({ "width": size.width.round(), "height": size.height.round() });
    let _ = std::fs::write(file(data_root), text.to_string());
}

/// The size to open with: the kept one, or the first-launch one, always inside the work area.
pub fn initial(data_root: &Path, work: Size) -> Size {
    match load(data_root) {
        Some(kept) => fit(kept, work),
        None => first_launch(work),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREEN: Size = Size {
        width: 1920.0,
        height: 1040.0,
    };

    #[test]
    fn the_first_launch_is_three_quarters_of_the_work_area() {
        assert_eq!(
            first_launch(SCREEN),
            Size {
                width: 1440.0,
                height: 780.0
            }
        );
        let big = Size {
            width: 3840.0,
            height: 2100.0,
        };
        assert_eq!(first_launch(big).width, 2880.0);
    }

    #[test]
    fn it_is_never_below_the_minimum_nor_above_the_screen() {
        let small = Size {
            width: 1024.0,
            height: 700.0,
        };
        // 75% of 1024 is 768, below the 960 minimum: the minimum wins while the screen allows it.
        assert_eq!(first_launch(small).width, 960.0);
        let tiny = Size {
            width: 800.0,
            height: 500.0,
        };
        assert_eq!(first_launch(tiny), tiny);
        assert!(first_launch(SCREEN).width <= SCREEN.width);
        assert!(first_launch(SCREEN).height <= SCREEN.height);
    }

    #[test]
    fn a_kept_size_is_used_but_never_larger_than_the_screen_it_is_on_now() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(initial(dir.path(), SCREEN), first_launch(SCREEN));
        save(
            dir.path(),
            Size {
                width: 1500.4,
                height: 900.0,
            },
        );
        assert_eq!(
            initial(dir.path(), SCREEN),
            Size {
                width: 1500.0,
                height: 900.0
            }
        );
        // Moved to a smaller screen: brought inside it.
        let laptop = Size {
            width: 1366.0,
            height: 728.0,
        };
        assert_eq!(
            initial(dir.path(), laptop),
            Size {
                width: 1366.0,
                height: 728.0
            }
        );
    }

    #[test]
    fn a_damaged_or_absurd_file_is_the_first_launch() {
        let dir = tempfile::tempdir().unwrap();
        for bad in [
            "",
            "not json",
            "{}",
            r#"{"width":-5,"height":10}"#,
            r#"{"width":"a","height":1}"#,
        ] {
            std::fs::write(dir.path().join(FILE), bad).unwrap();
            assert_eq!(initial(dir.path(), SCREEN), first_launch(SCREEN), "{bad:?}");
        }
    }
}

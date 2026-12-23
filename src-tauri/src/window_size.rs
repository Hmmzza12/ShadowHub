//! Where the main window opens. The first time: 75% of the screen's work area (the screen without its taskbar),
//! centred, on the screen where the app is opened. After that: the size, the place and the maximized state the
//! window had last. When that place is on no screen any more, 75% again.
//!
//! A small file beside the data keeps it: the size in logical pixels (so it looks the same after a change of
//! scaling), the place in the physical pixels of the desktop. Areas are those of the window's visible part.

use std::path::{Path, PathBuf};

/// The smallest the window can be (D33), on a screen that has the room for it.
pub const MIN_WIDTH: f64 = 960.0;
pub const MIN_HEIGHT: f64 = 600.0;
const SHARE: f64 = 0.75;
const FILE: &str = "window-size.json";
/// The part of the title bar that must be on a screen, or the window cannot be taken hold of.
const GRIP_WIDTH: f64 = 160.0;
const GRIP_HEIGHT: f64 = 40.0;

/// A rectangle in physical pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Area {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// The work area of a screen, and its scaling (1.5 for 150%).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Screen {
    pub work: Area,
    pub scale: f64,
}

/// What is kept of the window: its logical size, where it was, and whether it was maximized. While it is
/// maximized or in Shadow Mode, this is the window it goes back to.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Kept {
    pub width: f64,
    pub height: f64,
    /// Not known in a file of 0.9, which kept only a size.
    pub at: Option<(f64, f64)>,
    pub maximized: bool,
}

/// Where the window goes.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Place {
    pub area: Area,
    pub scale: f64,
    /// The smallest logical size on this screen.
    pub min: (f64, f64),
    pub maximized: bool,
}

impl Place {
    pub fn kept(&self) -> Kept {
        Kept {
            width: self.area.width / self.scale,
            height: self.area.height / self.scale,
            at: Some((self.area.x, self.area.y)),
            maximized: self.maximized,
        }
    }
}

impl Screen {
    fn min(&self) -> (f64, f64) {
        (
            MIN_WIDTH.min(self.work.width / self.scale),
            MIN_HEIGHT.min(self.work.height / self.scale),
        )
    }

    /// A logical size as physical pixels: not below the minimum, never larger than the work area.
    fn fit(&self, width: f64, height: f64) -> (f64, f64) {
        let min = self.min();
        let side = |value: f64, min: f64, work: f64| {
            (value * self.scale).max(min * self.scale).round().min(work)
        };
        (
            side(width, min.0, self.work.width),
            side(height, min.1, self.work.height),
        )
    }

    fn put(&self, x: f64, y: f64, (width, height): (f64, f64), maximized: bool) -> Place {
        Place {
            area: Area {
                x,
                y,
                width,
                height,
            },
            scale: self.scale,
            min: self.min(),
            maximized,
        }
    }

    fn centred(&self, size: (f64, f64), maximized: bool) -> Place {
        self.put(
            self.work.x + ((self.work.width - size.0) / 2.0).floor(),
            self.work.y + ((self.work.height - size.1) / 2.0).floor(),
            size,
            maximized,
        )
    }

    fn first(&self) -> Place {
        let size = self.fit(
            self.work.width * SHARE / self.scale,
            self.work.height * SHARE / self.scale,
        );
        self.centred(size, false)
    }

    /// How much of the title bar of a window at this place is on this screen, if enough to take hold of it.
    fn grip(&self, x: f64, y: f64, width: f64) -> Option<f64> {
        let work = self.work;
        let shown = (x + width).min(work.x + work.width) - x.max(work.x);
        let in_height =
            y >= work.y - 1.0 && y + GRIP_HEIGHT * self.scale <= work.y + work.height + 1.0;
        (in_height && shown >= (GRIP_WIDTH * self.scale).min(width)).then_some(shown)
    }

    /// The kept window on this screen; brought inside it only when it is larger than the screen.
    fn again(&self, kept: &Kept, x: f64, y: f64) -> Place {
        let size = self.fit(kept.width, kept.height);
        let side = |at: f64, wanted: f64, got: f64, start: f64| {
            if wanted * self.scale > got + 1.0 {
                start
            } else {
                at
            }
        };
        self.put(
            side(x, kept.width, size.0, self.work.x),
            side(y, kept.height, size.1, self.work.y),
            size,
            kept.maximized,
        )
    }
}

/// Where the window opens: `here` is the screen the app is opened on.
pub fn place(kept: Option<Kept>, screens: &[Screen], here: usize) -> Option<Place> {
    let here = screens.get(here).or(screens.first())?;
    let Some(kept) = kept else {
        return Some(here.first());
    };
    let Some((x, y)) = kept.at else {
        return Some(if chosen(&kept, screens) {
            here.centred(here.fit(kept.width, kept.height), false)
        } else {
            here.first()
        });
    };
    Some(
        screens
            .iter()
            .filter_map(|screen| Some((screen, screen.grip(x, y, kept.width * screen.scale)?)))
            .max_by(|a, b| a.1.total_cmp(&b.1))
            .map_or_else(|| here.first(), |(screen, _)| screen.again(&kept, x, y)),
    )
}

/// Whether a size kept by 0.9 was one the person chose. It also wrote down the size it had opened with itself, and
/// the tiny one of a minimized window, after which it opened at the minimum.
fn chosen(kept: &Kept, screens: &[Screen]) -> bool {
    let smallest = kept.width <= MIN_WIDTH + 1.0 && kept.height <= MIN_HEIGHT + 1.0;
    let own = screens.iter().any(|screen| {
        let first = screen.first().kept();
        (first.width - kept.width).abs() <= 2.0 && (first.height - kept.height).abs() <= 2.0
    });
    !smallest && !own
}

/// A window maximized on another screen than the one it was last a plain window on (Win+Shift+arrow) belongs to the
/// screen it is on now.
pub fn follow_maximized(kept: Kept, screen: &Screen) -> Kept {
    let inside = kept
        .at
        .and_then(|(x, y)| screen.grip(x, y, kept.width * screen.scale))
        .is_some();
    let kept = Kept {
        maximized: true,
        ..kept
    };
    if inside {
        kept
    } else {
        screen
            .centred(screen.fit(kept.width, kept.height), true)
            .kept()
    }
}

fn file(data_root: &Path) -> PathBuf {
    data_root.join(FILE)
}

/// What was kept last, if there is a readable record of it.
pub fn load(data_root: &Path) -> Option<Kept> {
    let text = std::fs::read_to_string(file(data_root)).ok()?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    let number = |name: &str| {
        value
            .get(name)
            .and_then(serde_json::Value::as_f64)
            .filter(|n| n.is_finite() && n.abs() < 1e6)
    };
    let (width, height) = (number("width")?, number("height")?);
    (width > 0.0 && height > 0.0).then(|| Kept {
        width,
        height,
        at: number("x").zip(number("y")),
        maximized: value.get("maximized").and_then(|m| m.as_bool()) == Some(true),
    })
}

/// Keeps the window's place (a failed write only means that the next start uses an older one, or 75%).
pub fn save(data_root: &Path, kept: &Kept) {
    let Some((x, y)) = kept.at else { return };
    // Fine enough that 125% and 150% come back to the same physical size.
    let fine = |value: f64| (value * 100.0).round() / 100.0;
    let text = serde_json::json!({
        "width": fine(kept.width), "height": fine(kept.height),
        "x": x.round(), "y": y.round(), "maximized": kept.maximized,
    });
    let _ = std::fs::write(file(data_root), text.to_string());
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A screen of this many physical pixels at this scaling, with a taskbar of 48 logical pixels at the bottom.
    fn screen(x: f64, y: f64, width: f64, height: f64, scale: f64) -> Screen {
        Screen {
            work: Area {
                x,
                y,
                width,
                height: height - 48.0 * scale,
            },
            scale,
        }
    }
    fn inside(place: &Place, screen: &Screen) -> bool {
        let (a, w) = (place.area, screen.work);
        a.x >= w.x
            && a.y >= w.y
            && a.x + a.width <= w.x + w.width
            && a.y + a.height <= w.y + w.height
    }
    fn kept(width: f64, height: f64, x: f64, y: f64) -> Option<Kept> {
        Some(Kept {
            width,
            height,
            at: Some((x, y)),
            maximized: false,
        })
    }
    fn of_0_9(width: f64, height: f64) -> Option<Kept> {
        Some(Kept {
            width,
            height,
            at: None,
            maximized: false,
        })
    }

    #[test]
    fn the_first_time_it_is_three_quarters_of_the_work_area_centred_at_every_scaling() {
        for scale in [1.0, 1.25, 1.5, 2.0] {
            let big = screen(0.0, 0.0, 3840.0, 2160.0, scale);
            let place = place(None, &[big], 0).unwrap();
            // Physical pixels: the same share of the screen whatever its scaling.
            assert_eq!(place.area.width, 2880.0, "{scale}");
            assert_eq!(place.area.height, (big.work.height * 0.75).round());
            assert_eq!(place.area.x, 480.0);
            let below = big.work.height - place.area.y - place.area.height;
            assert!((below - place.area.y).abs() <= 1.0);
            assert!(!place.maximized);
        }
        let hd = place(None, &[screen(0.0, 0.0, 1920.0, 1080.0, 1.0)], 0).unwrap();
        assert_eq!((hd.area.width, hd.area.height), (1440.0, 774.0));
    }

    #[test]
    fn it_opens_on_the_screen_where_the_app_is_opened() {
        let left = screen(-2560.0, -300.0, 2560.0, 1440.0, 1.5);
        let main = screen(0.0, 0.0, 1920.0, 1080.0, 1.0);
        for here in [0, 1] {
            let place = place(None, &[left, main], here).unwrap();
            assert!(inside(&place, &[left, main][here]));
            assert_eq!(place.scale, [1.5, 1.0][here]);
        }
    }

    #[test]
    fn it_is_not_below_the_minimum_and_never_larger_than_the_screen() {
        // 1920x1080 at 150%: 75% would be 960x516, the height gets the minimum.
        let at_150 = screen(0.0, 0.0, 1920.0, 1080.0, 1.5);
        let place_150 = place(None, &[at_150], 0).unwrap();
        assert_eq!(
            (place_150.area.width, place_150.area.height),
            (1440.0, 900.0)
        );
        // At 200% that screen is only 960x492: what fits, and the minimum gives way as well.
        for (width, height, scale) in [(1920.0, 1080.0, 2.0), (1366.0, 768.0, 1.5)] {
            let small = screen(0.0, 0.0, width, height, scale);
            let place = place(None, &[small], 0).unwrap();
            assert!(inside(&place, &small), "{place:?}");
            assert_eq!(place.area.height, small.work.height);
            assert!(place.min.1 * scale <= small.work.height);
        }
    }

    #[test]
    fn the_last_size_and_place_come_back_exactly_at_every_scaling() {
        let dir = tempfile::tempdir().unwrap();
        for scale in [1.0, 1.25, 1.5, 2.0] {
            let screens = [
                screen(0.0, 0.0, 1920.0, 1080.0, 1.0),
                screen(1920.0, -200.0, 3840.0, 2160.0, scale),
            ];
            let was = Place {
                area: Area {
                    x: 2111.0,
                    y: -57.0,
                    width: 2203.0,
                    height: 1307.0,
                },
                scale,
                min: (MIN_WIDTH, MIN_HEIGHT),
                maximized: scale == 1.5,
            };
            save(dir.path(), &was.kept());
            let again = place(load(dir.path()), &screens, 0).unwrap();
            assert_eq!(again, was, "{scale}");
        }
    }

    #[test]
    fn a_window_partly_over_the_edge_stays_where_the_person_put_it() {
        let main = screen(0.0, 0.0, 1920.0, 1080.0, 1.0);
        for (x, y) in [(-900.0, 100.0), (1700.0, 50.0), (300.0, 900.0)] {
            let place = place(kept(1200.0, 700.0, x, y), &[main], 0).unwrap();
            assert_eq!((place.area.x, place.area.y), (x, y));
        }
    }

    #[test]
    fn a_place_that_is_on_no_screen_any_more_gives_three_quarters_again() {
        let main = screen(0.0, 0.0, 1920.0, 1080.0, 1.0);
        let first = place(None, &[main], 0);
        for (x, y) in [
            (2100.0, 100.0),      // on a second screen that is gone
            (-1190.0, 100.0),     // ten pixels left of it
            (300.0, -400.0),      // the title bar above the top
            (300.0, 1020.0),      // the title bar under the taskbar
            (-32000.0, -32000.0), // where Windows keeps minimized windows
        ] {
            let mut was = kept(1200.0, 700.0, x, y).unwrap();
            was.maximized = true;
            assert_eq!(place(Some(was), &[main], 0), first, "{x} {y}");
        }
    }

    #[test]
    fn a_window_larger_than_the_screen_it_is_on_now_is_brought_inside() {
        let laptop = screen(0.0, 0.0, 1366.0, 768.0, 1.0);
        let place = place(kept(1800.0, 1000.0, 40.0, 30.0), &[laptop], 0).unwrap();
        assert!(inside(&place, &laptop));
        assert_eq!((place.area.width, place.area.height), (1366.0, 720.0));
    }

    #[test]
    fn someone_who_never_resized_0_9_gets_three_quarters_and_a_chosen_size_is_kept() {
        let main = screen(0.0, 0.0, 2560.0, 1440.0, 1.0);
        let first = place(None, &[main], 0);
        for (width, height) in [
            (1920.0, 1044.0), // the 75% it had opened with itself
            (144.0, 19.0),    // a minimized window
            (960.0, 600.0),   // and the start after it
        ] {
            assert_eq!(place(of_0_9(width, height), &[main], 0), first);
        }
        let chosen = place(of_0_9(1500.0, 900.0), &[main], 0).unwrap();
        assert_eq!(
            chosen.area,
            Area {
                x: 530.0,
                y: 246.0,
                width: 1500.0,
                height: 900.0
            }
        );
    }

    #[test]
    fn a_window_maximized_on_another_screen_belongs_to_that_one() {
        let main = screen(0.0, 0.0, 1920.0, 1080.0, 1.0);
        let other = screen(1920.0, 0.0, 2560.0, 1440.0, 1.25);
        let was = kept(1200.0, 700.0, 100.0, 80.0).unwrap();
        let same = follow_maximized(was, &main);
        assert_eq!((same.at, same.maximized), (was.at, true));
        let moved = place(Some(follow_maximized(was, &other)), &[main, other], 0).unwrap();
        assert!(moved.maximized && inside(&moved, &other));
        assert_eq!(moved.area.width, 1500.0);
    }

    #[test]
    fn a_damaged_or_absurd_file_is_the_first_time() {
        let dir = tempfile::tempdir().unwrap();
        for bad in [
            "",
            "not json",
            "{}",
            r#"{"width":-5,"height":10}"#,
            r#"{"width":"a","height":1}"#,
            r#"{"width":1e300,"height":900,"x":0,"y":0}"#,
        ] {
            std::fs::write(dir.path().join(FILE), bad).unwrap();
            assert_eq!(load(dir.path()), None, "{bad:?}");
        }
        assert_eq!(place(None, &[], 0), None);
    }
}

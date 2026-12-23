use crate::{
    application::{couch_settings::CouchSettings, ui_preferences::UiPreferences, ScanCoordinator},
    persistence::Database,
    window_size::{self, Area, Kept, Place, Screen},
};
use serde::Serialize;
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Mutex, PoisonError,
    },
};
use tauri::{
    AppHandle, LogicalSize, Manager, Monitor, PhysicalPosition, PhysicalSize, State, WebviewWindow,
};

/// The main window's place (`window_size`): what is kept of it for the next start and for leaving Shadow Mode.
#[derive(Default)]
pub struct DisplayRuntime {
    data_root: PathBuf,
    kept: Mutex<Option<Kept>>,
    /// The window is under the person's hand: it has opened, and Shadow Mode is not being entered or left.
    settled: AtomicBool,
    changes: AtomicU64,
}

impl DisplayRuntime {
    pub fn new(data_root: PathBuf) -> Self {
        Self {
            data_root,
            ..Self::default()
        }
    }

    // Never held while the window is asked for anything: Windows answers with events that come back here.
    fn kept(&self) -> Option<Kept> {
        *self.kept.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn keep(&self, kept: Kept) {
        *self.kept.lock().unwrap_or_else(PoisonError::into_inner) = Some(kept);
    }

    /// The first place of a new window, before it is shown.
    pub fn open(&self, window: &WebviewWindow) {
        let kept = window_size::load(&self.data_root);
        // The screen the person opened the app on is the one with the mouse pointer.
        let here = window
            .cursor_position()
            .ok()
            .and_then(|at| window.monitor_from_point(at.x, at.y).ok().flatten())
            .or_else(|| window.primary_monitor().ok().flatten());
        if let Some(place) = place_for(window, kept, here) {
            put(window, &place);
            self.keep(place.kept());
        }
    }

    /// After `open`: the window as it was, maximized if it was; the person's own changes count from here.
    pub fn opened(&self, window: &WebviewWindow, fullscreen: bool) {
        if !fullscreen && self.kept().is_some_and(|kept| kept.maximized) {
            let _ = window.maximize();
        }
        self.settled.store(true, Ordering::Relaxed);
    }

    /// The window moved or changed its size. A minimized window and Shadow Mode have no place of their own.
    pub fn follow(&self, window: &WebviewWindow) {
        if !self.settled.load(Ordering::Relaxed)
            || window.is_minimized().unwrap_or(true)
            || window.is_fullscreen().unwrap_or(true)
        {
            return;
        }
        let Some(maximized) = maximized_now(window) else {
            return;
        };
        if maximized {
            let screen = window.current_monitor().ok().flatten().map(|m| screen(&m));
            if let (Some(kept), Some(screen)) = (self.kept(), screen) {
                self.keep(window_size::follow_maximized(kept, &screen));
            }
        } else if let (Ok(size), Ok(at), Ok(scale)) = (
            window.inner_size(),
            window.inner_position(),
            window.scale_factor(),
        ) {
            self.keep(Kept {
                width: f64::from(size.width) / scale,
                height: f64::from(size.height) / scale,
                at: Some((at.x.into(), at.y.into())),
                maximized: false,
            });
        }
    }

    /// Written once the window has rested for a second, so it is also kept when Windows shuts down.
    pub fn save_soon(app: &AppHandle) {
        let change = app
            .state::<Self>()
            .changes
            .fetch_add(1, Ordering::Relaxed)
            .wrapping_add(1);
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
            let runtime = app.state::<Self>();
            if runtime.changes.load(Ordering::Relaxed) == change {
                runtime.save();
            }
        });
    }

    pub fn save(&self) {
        if let Some(kept) = self.kept() {
            window_size::save(&self.data_root, &kept);
        }
    }
}

/// Asked of Windows itself: when Windows maximizes the window (Win+Up, a drag to the top), the window library notes it
/// only after it has told of the new place, which would then pass for the plain window's.
fn maximized_now(window: &WebviewWindow) -> Option<bool> {
    #[cfg(windows)]
    {
        let handle = window.hwnd().ok()?.0;
        // SAFETY: a plain question about this process's own live window.
        Some(unsafe { windows_sys::Win32::UI::WindowsAndMessaging::IsZoomed(handle as _) } != 0)
    }
    #[cfg(not(windows))]
    window.is_maximized().ok()
}

fn screen(monitor: &Monitor) -> Screen {
    let work = monitor.work_area();
    Screen {
        work: Area {
            x: work.position.x.into(),
            y: work.position.y.into(),
            width: work.size.width.into(),
            height: work.size.height.into(),
        },
        scale: monitor.scale_factor(),
    }
}

fn place_for(window: &WebviewWindow, kept: Option<Kept>, here: Option<Monitor>) -> Option<Place> {
    let monitors = window.available_monitors().ok()?;
    let here = here
        .and_then(|here| {
            monitors
                .iter()
                .position(|monitor| monitor.position() == here.position())
        })
        .unwrap_or(0);
    let screens: Vec<_> = monitors.iter().map(screen).collect();
    window_size::place(kept, &screens, here)
}

/// Puts the visible part of the window exactly there. Windows gives a window the scaling of the screen that most of
/// it is on, and changes its size with it: the second round is for a window that comes from another screen.
fn put(window: &WebviewWindow, place: &Place) {
    let area = place.area;
    let _ = window.set_min_size(Some(LogicalSize::new(place.min.0, place.min.1)));
    for _ in 0..2 {
        let _ = window.set_position(PhysicalPosition::new(area.x as i32, area.y as i32));
        let _ = window.set_size(PhysicalSize::new(area.width as u32, area.height as u32));
        // The frame that takes the mouse for resizing is outside the visible part.
        if let (Ok(inner), Ok(outer)) = (window.inner_position(), window.outer_position()) {
            let _ = window.set_position(PhysicalPosition::new(
                area.x as i32 - (inner.x - outer.x),
                area.y as i32 - (inner.y - outer.y),
            ));
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayState {
    preferences: CouchSettings,
    fullscreen: bool,
}

#[tauri::command]
pub async fn display_state(
    window: WebviewWindow,
    database: State<'_, Database>,
) -> Result<DisplayState, String> {
    Ok(DisplayState {
        preferences: CouchSettings::load(database.pool())
            .await
            .map_err(|_| "Display preferences unavailable.")?,
        fullscreen: window
            .is_fullscreen()
            .map_err(|_| "Window state unavailable.")?,
    })
}

#[tauri::command]
pub async fn save_couch_settings(
    settings: CouchSettings,
    database: State<'_, Database>,
    scans: State<'_, ScanCoordinator>,
) -> Result<CouchSettings, String> {
    let _guard = scans
        .mutation_guard()
        .await
        .map_err(|_| "Restore pending; restart first.")?;
    settings.save(database.pool()).await?;
    Ok(settings)
}

/// This PC's interface preferences (Settings).
#[tauri::command]
pub async fn ui_preferences(database: State<'_, Database>) -> Result<UiPreferences, String> {
    UiPreferences::load(database.pool()).await
}

#[tauri::command]
pub async fn save_ui_preferences(
    preferences: UiPreferences,
    database: State<'_, Database>,
    scans: State<'_, ScanCoordinator>,
) -> Result<UiPreferences, String> {
    let _guard = scans
        .mutation_guard()
        .await
        .map_err(|_| "Restore pending; restart first.")?;
    preferences.save(database.pool()).await?;
    Ok(preferences)
}

/// Developer options (Settings › System): this PC only.
#[tauri::command]
pub async fn developer_options(database: State<'_, Database>) -> Result<bool, String> {
    crate::application::ui_preferences::developer_options(database.pool()).await
}

#[tauri::command]
pub async fn set_developer_options(
    on: bool,
    database: State<'_, Database>,
) -> Result<bool, String> {
    crate::application::ui_preferences::set_developer_options(database.pool(), on).await?;
    Ok(on)
}

/// Whether the welcome still shows on this PC (onboarding, 5.9).
#[tauri::command]
pub async fn onboarding_state(database: State<'_, Database>) -> Result<String, String> {
    crate::application::ui_preferences::onboarding(database.pool()).await
}

#[tauri::command]
pub async fn set_onboarding_state(
    state: String,
    database: State<'_, Database>,
) -> Result<String, String> {
    crate::application::ui_preferences::set_onboarding(database.pool(), &state).await?;
    Ok(state)
}

#[tauri::command]
pub fn set_couch_fullscreen(
    fullscreen: bool,
    window: WebviewWindow,
    runtime: State<'_, DisplayRuntime>,
) -> Result<bool, String> {
    if window
        .is_fullscreen()
        .map_err(|_| "Window state unavailable.")?
        == fullscreen
    {
        return Ok(fullscreen);
    }
    runtime.follow(&window);
    runtime.settled.store(false, Ordering::Relaxed);
    let changed = if fullscreen {
        // Full screen over a maximized window ends above the taskbar; it is maximized again on the way back.
        if maximized_now(&window) == Some(true) {
            let _ = window.unmaximize();
        }
        window
            .set_fullscreen(true)
            .map_err(|_| "Fullscreen could not be entered. Desktop remains available.".into())
    } else {
        leave_fullscreen(&window, runtime.kept())
    };
    runtime.settled.store(true, Ordering::Relaxed);
    runtime.follow(&window);
    changed.map(|()| fullscreen)
}

/// Back to the window as it was before Shadow Mode, or to 75% when the screen it was on is gone.
fn leave_fullscreen(window: &WebviewWindow, kept: Option<Kept>) -> Result<(), String> {
    window
        .set_fullscreen(false)
        .map_err(|_| "Fullscreen could not be exited. Use Alt+F4 to close.")?;
    let here = window.current_monitor().ok().flatten();
    let Some(place) = place_for(window, kept, here) else {
        return Ok(());
    };
    let maximized = maximized_now(window).unwrap_or(false);
    if place.maximized {
        if !maximized {
            put(window, &place);
            let _ = window.maximize();
        }
    } else {
        if maximized {
            let _ = window.unmaximize();
        }
        put(window, &place);
    }
    Ok(())
}

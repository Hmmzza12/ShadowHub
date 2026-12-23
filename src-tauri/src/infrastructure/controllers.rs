//! Notices a controller that is connected while SHADOW HUB runs. The page itself is only told about a controller
//! after a button was pressed on one, so it cannot tell a new controller from one that was there at the start; Windows
//! can. Nothing is polled: Windows says that a device came or went, and only then the list is looked at.
use std::{collections::BTreeSet, sync::mpsc, time::Duration};

/// A device comes with several of these messages; the list is read once they are over.
const SETTLE: Duration = Duration::from_millis(400);

/// Remembers which controllers are connected and says when one is new.
#[derive(Default)]
struct Connected(BTreeSet<String>);
impl Connected {
    /// The list as it is now; true when it holds a controller that was not in the one before.
    fn update(&mut self, now: BTreeSet<String>) -> bool {
        let new = now.iter().any(|controller| !self.0.contains(controller));
        self.0 = now;
        new
    }
}

/// Calls `connected` each time a controller is connected, from now on. Those already there are not new. Lives as long
/// as the app.
pub fn watch(connected: impl Fn() + Send + 'static) {
    let (changed, changes) = mpsc::channel();
    // Before the first look, so nothing falls between the two.
    if !platform::on_change(changed) {
        tracing::warn!(
            event = "controller_watch_unavailable",
            "New controllers are not noticed"
        );
        return;
    }
    let started = std::thread::Builder::new()
        .name("controllers".into())
        .spawn(move || {
            let mut known = Connected::default();
            known.update(platform::controllers());
            while changes.recv().is_ok() {
                while changes.recv_timeout(SETTLE).is_ok() {}
                if known.update(platform::controllers()) {
                    connected();
                }
            }
        });
    if started.is_err() {
        tracing::warn!(
            event = "controller_watch_unavailable",
            "New controllers are not noticed"
        );
    }
}

#[cfg(not(windows))]
mod platform {
    pub fn on_change(_: super::mpsc::Sender<()>) -> bool {
        false
    }
    pub fn controllers() -> super::BTreeSet<String> {
        super::BTreeSet::new()
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::{ffi::c_void, mem::size_of};
    use windows_sys::Win32::{
        Devices::{DeviceAndDriverInstallation::*, HumanInterfaceDevice::GUID_DEVINTERFACE_HID},
        UI::Input::{
            GetRawInputDeviceInfoW, GetRawInputDeviceList, RAWINPUTDEVICELIST, RIDI_DEVICEINFO,
            RIDI_DEVICENAME, RID_DEVICE_INFO, RIM_TYPEHID,
        },
    };

    unsafe extern "system" fn changed(
        _: HCMNOTIFICATION,
        context: *const c_void,
        _: CM_NOTIFY_ACTION,
        _: *const CM_NOTIFY_EVENT_DATA,
        _: u32,
    ) -> u32 {
        // SAFETY: the sender given at registration, which is never freed.
        let sender = unsafe { &*(context as *const mpsc::Sender<()>) };
        let _ = sender.send(());
        0
    }

    pub fn on_change(sender: mpsc::Sender<()>) -> bool {
        let filter = CM_NOTIFY_FILTER {
            cbSize: size_of::<CM_NOTIFY_FILTER>() as u32,
            FilterType: CM_NOTIFY_FILTER_TYPE_DEVICEINTERFACE,
            u: CM_NOTIFY_FILTER_0 {
                DeviceInterface: CM_NOTIFY_FILTER_0_0 {
                    ClassGuid: GUID_DEVINTERFACE_HID,
                },
            },
            ..Default::default()
        };
        // Kept for the life of the app: Windows calls back with it at any time.
        let context: &'static mpsc::Sender<()> = Box::leak(Box::new(sender));
        let mut registration: HCMNOTIFICATION = Default::default();
        // SAFETY: the filter is complete, and the context and the callback outlive the registration.
        let answer = unsafe {
            CM_Register_Notification(
                &filter,
                std::ptr::from_ref(context).cast(),
                Some(changed),
                &mut registration,
            )
        };
        answer == CR_SUCCESS
    }

    /// The names of the gamepads Windows knows (generic desktop page, usage 5). Flight sticks and wheels are not
    /// what Shadow Mode is driven with.
    pub fn controllers() -> BTreeSet<String> {
        let size = size_of::<RAWINPUTDEVICELIST>() as u32;
        let mut count = 0;
        // SAFETY: a null list asks for the count only.
        unsafe { GetRawInputDeviceList(std::ptr::null_mut(), &mut count, size) };
        // One that arrives in between still fits.
        count += 16;
        // SAFETY: an all-zero entry is a valid one.
        let mut devices: Vec<RAWINPUTDEVICELIST> =
            vec![unsafe { std::mem::zeroed() }; count as usize];
        // SAFETY: the list holds `count` entries.
        let read = unsafe { GetRawInputDeviceList(devices.as_mut_ptr(), &mut count, size) };
        if read == u32::MAX {
            return BTreeSet::new();
        }
        devices
            .iter()
            .take(read as usize)
            .filter(|device| device.dwType == RIM_TYPEHID)
            .filter_map(|device| {
                // SAFETY: an all-zero structure with its size set is what Windows asks for.
                let mut info: RID_DEVICE_INFO = unsafe { std::mem::zeroed() };
                info.cbSize = size_of::<RID_DEVICE_INFO>() as u32;
                let mut bytes = info.cbSize;
                // SAFETY: `info` holds `bytes` bytes.
                let answer = unsafe {
                    GetRawInputDeviceInfoW(
                        device.hDevice,
                        RIDI_DEVICEINFO,
                        std::ptr::from_mut(&mut info).cast(),
                        &mut bytes,
                    )
                };
                if answer == u32::MAX || answer == 0 {
                    return None;
                }
                // SAFETY: the device is of the HID kind, so this is the part that is filled in.
                let kind = unsafe { info.Anonymous.hid };
                if (kind.usUsagePage, kind.usUsage) != (1, 5) {
                    return None;
                }
                let mut name = [0_u16; 512];
                let mut length = name.len() as u32;
                // SAFETY: `name` holds `length` characters.
                let answer = unsafe {
                    GetRawInputDeviceInfoW(
                        device.hDevice,
                        RIDI_DEVICENAME,
                        name.as_mut_ptr().cast(),
                        &mut length,
                    )
                };
                (answer != u32::MAX && answer > 0).then(|| {
                    String::from_utf16_lossy(&name[..(answer as usize).min(name.len())])
                        .trim_end_matches('\0')
                        .to_owned()
                })
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn list(names: &[&str]) -> BTreeSet<String> {
        names.iter().map(|name| (*name).to_owned()).collect()
    }

    #[test]
    fn only_a_controller_that_was_not_there_is_new() {
        let mut known = Connected::default();
        known.update(list(&["a"]));
        assert!(!known.update(list(&["a"])), "another kind of device came");
        assert!(known.update(list(&["a", "b"])));
        assert!(!known.update(list(&["a"])), "one was switched off");
        assert!(known.update(list(&["a", "b"])), "and on again");
    }

    #[cfg(windows)]
    #[test]
    fn windows_is_asked_for_the_list_and_for_changes() {
        let (sender, _changes) = mpsc::channel();
        assert!(platform::on_change(sender));
        platform::controllers();
    }
}

//! Files that are only in the cloud, with Windows' own cloud-file API on a throwaway folder. OneDrive and its
//! folder are not involved. Where Windows has no cloud files (some servers), the checks say so and pass.
use super::{
    fs,
    safety_tests::{approve, engine, kept},
};
use crate::infrastructure::links::{self, Kind};
use std::{
    os::windows::ffi::OsStrExt,
    path::{Path, PathBuf},
    ptr,
};
use windows_sys::{
    core::GUID,
    Win32::Storage::{CloudFilters::*, FileSystem::FILE_BASIC_INFO},
};

const BODY: &[u8] = b"a save that is only in the cloud";

fn wide(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain(Some(0)).collect()
}
/// A folder Windows treats as a cloud provider's; it stops being one when the test ends.
struct CloudFolder(PathBuf, Option<CF_CONNECTION_KEY>);
impl CloudFolder {
    fn new(path: &Path) -> Option<Self> {
        std::fs::create_dir_all(path).unwrap();
        let name: Vec<u16> = "Synthetic\0".encode_utf16().collect();
        let version: Vec<u16> = "1\0".encode_utf16().collect();
        // SAFETY: plain structures, zero is valid for every field; sizes and strings are set below.
        let (mut registration, mut policies) = unsafe {
            (
                std::mem::zeroed::<CF_SYNC_REGISTRATION>(),
                std::mem::zeroed::<CF_SYNC_POLICIES>(),
            )
        };
        registration.StructSize = std::mem::size_of_val(&registration) as u32;
        registration.ProviderName = name.as_ptr();
        registration.ProviderVersion = version.as_ptr();
        registration.ProviderId = GUID::from_u128(0x5d5c_0a11_7e57_4c1d_9b1e_0000_5afe_0001);
        policies.StructSize = std::mem::size_of_val(&policies) as u32;
        policies.Hydration.Primary = CF_HYDRATION_POLICY_FULL;
        policies.Population.Primary = CF_POPULATION_POLICY_ALWAYS_FULL;
        // SAFETY: every pointer outlives the call.
        let result = unsafe {
            CfRegisterSyncRoot(
                wide(path).as_ptr(),
                &registration,
                &policies,
                CF_REGISTER_FLAG_NONE,
            )
        };
        if result < 0 {
            eprintln!("no cloud files on this Windows ({result:#x}): not checked here");
            return None;
        }
        Some(Self(path.into(), None))
    }
    /// A file whose contents are not on this PC.
    fn online_only(&self, name: &str) {
        let file: Vec<u16> = name.encode_utf16().chain(Some(0)).collect();
        // SAFETY: as above.
        let mut placeholder = unsafe { std::mem::zeroed::<CF_PLACEHOLDER_CREATE_INFO>() };
        placeholder.RelativeFileName = file.as_ptr();
        placeholder.FsMetadata.FileSize = BODY.len() as i64;
        placeholder.FsMetadata.BasicInfo = FILE_BASIC_INFO {
            FileAttributes: 0x80,
            ..unsafe { std::mem::zeroed() }
        };
        placeholder.FileIdentity = file.as_ptr().cast();
        placeholder.FileIdentityLength = 2;
        placeholder.Flags = CF_PLACEHOLDER_CREATE_FLAG_MARK_IN_SYNC;
        let result = unsafe {
            CfCreatePlaceholders(
                wide(&self.0).as_ptr(),
                &mut placeholder,
                1,
                CF_CREATE_FLAG_NONE,
                ptr::null_mut(),
            )
        };
        assert!(result >= 0, "{result:#x}");
    }
    /// The provider comes online and hands over what is asked for.
    fn connect(&mut self) {
        let callbacks = [
            CF_CALLBACK_REGISTRATION {
                Type: CF_CALLBACK_TYPE_FETCH_DATA,
                Callback: Some(send),
            },
            CF_CALLBACK_REGISTRATION {
                Type: CF_CALLBACK_TYPE_NONE,
                Callback: None,
            },
        ];
        // SAFETY: the table is read during the call; the key is written by it.
        let mut key = unsafe { std::mem::zeroed() };
        let result = unsafe {
            CfConnectSyncRoot(
                wide(&self.0).as_ptr(),
                callbacks.as_ptr(),
                ptr::null(),
                CF_CONNECT_FLAG_NONE,
                &mut key,
            )
        };
        assert!(result >= 0, "{result:#x}");
        self.1 = Some(key);
    }
}
unsafe extern "system" fn send(info: *const CF_CALLBACK_INFO, _: *const CF_CALLBACK_PARAMETERS) {
    // SAFETY: Windows gives a valid structure for the length of the call; the body is static.
    unsafe {
        let mut operation = std::mem::zeroed::<CF_OPERATION_INFO>();
        operation.StructSize = std::mem::size_of_val(&operation) as u32;
        operation.Type = CF_OPERATION_TYPE_TRANSFER_DATA;
        operation.ConnectionKey = (*info).ConnectionKey;
        operation.TransferKey = (*info).TransferKey;
        let mut parameters = std::mem::zeroed::<CF_OPERATION_PARAMETERS>();
        parameters.ParamSize = std::mem::size_of_val(&parameters) as u32;
        parameters.Anonymous.TransferData = CF_OPERATION_PARAMETERS_0_0 {
            Flags: CF_OPERATION_TRANSFER_DATA_FLAG_NONE,
            CompletionStatus: 0,
            Buffer: BODY.as_ptr().cast(),
            Offset: 0,
            Length: BODY.len() as i64,
        };
        CfExecute(&operation, &mut parameters);
    }
}
impl Drop for CloudFolder {
    fn drop(&mut self) {
        // SAFETY: the key came from CfConnectSyncRoot, the path from CfRegisterSyncRoot.
        unsafe {
            if let Some(key) = self.1.take() {
                CfDisconnectSyncRoot(key);
            }
            CfUnregisterSyncRoot(wide(&self.0).as_ptr());
        }
        // Not left for the temporary folder to clear: that can fail while the test's database closes.
        let _ = std::fs::remove_dir_all(self.0.parent().unwrap());
    }
}

#[tokio::test]
async fn a_cloud_folder_is_no_link_and_an_online_only_file_is_downloaded_or_the_backup_stops() {
    let temp = tempfile::tempdir().unwrap();
    let folder = temp.path().join("Synthetic cloud").join("Saves");
    let Some(mut cloud) = CloudFolder::new(&folder) else {
        return;
    };
    std::fs::write(folder.join("here.sav"), b"on this PC").unwrap();
    cloud.online_only("away.sav");
    eprintln!(
        "folder {:?}, file {:?}",
        links::kind(&folder),
        links::kind(&folder.join("away.sav"))
    );
    assert_ne!(links::kind(&folder).unwrap(), Kind::Link);
    assert_ne!(links::kind(&folder.join("away.sav")).unwrap(), Kind::Link);
    fs::validate(&folder.join("away.sav")).unwrap();

    let engine = engine(&temp.path().join("data")).await;
    let profile = approve(&engine, &folder).await.unwrap();
    // The provider is not running, as when OneDrive is closed or the PC is offline.
    assert_eq!(
        engine.backup(profile.clone(), "manual").await.unwrap_err(),
        "save_file_online_only"
    );
    // The file that was there is not kept alone as if it were the whole save.
    assert!(engine.store.headers(&profile).await.unwrap().is_empty());
    let stored = temp.path().join("data").join("saves").join("snapshots");
    assert_eq!(std::fs::read_dir(stored).unwrap().count(), 0);

    // Online again: Windows downloads it while it is read, and the copy is whole.
    cloud.connect();
    let copy = engine
        .backup(profile.clone(), "manual")
        .await
        .unwrap()
        .snapshot_id
        .unwrap();
    let manifest = engine.manifest(&copy).await.unwrap();
    assert_eq!(manifest.files.len(), 2);
    let away = manifest
        .files
        .iter()
        .find(|f| f.path == "away.sav")
        .unwrap();
    assert_eq!(kept(&engine, &copy, &away.hash).await, BODY);
    // And a restore into a cloud folder works.
    std::fs::write(folder.join("here.sav"), b"changed").unwrap();
    engine.restore(copy, true).await.unwrap();
    assert_eq!(
        std::fs::read(folder.join("here.sav")).unwrap(),
        b"on this PC"
    );
    assert_eq!(std::fs::read(folder.join("away.sav")).unwrap(), BODY);
}

use std::{
    ffi::OsString,
    fs::{File, OpenOptions},
    mem::zeroed,
    os::windows::{ffi::OsStringExt, fs::OpenOptionsExt, io::AsRawHandle},
    path::Path,
};
use windows_sys::Win32::Storage::FileSystem::{
    GetFileInformationByHandle, GetFinalPathNameByHandleW, BY_HANDLE_FILE_INFORMATION,
    FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
};

pub fn validate_local_path(path: &Path) -> Result<(), String> {
    let raw = path.to_str().ok_or("invalid_path_encoding")?;
    let raw = raw.strip_prefix(r"\\?\").unwrap_or(raw);
    if raw.len() < 3
        || !raw.as_bytes()[0].is_ascii_alphabetic()
        || raw.as_bytes()[1] != b':'
        || raw.as_bytes()[2] != b'\\'
        || raw[3..].contains(':')
        || raw[3..].split('\\').any(|p| p.ends_with(['.', ' ']))
    {
        return Err("local_disk_path_required".into());
    }
    Ok(())
}
pub fn open(path: &Path) -> Result<File, String> {
    OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .map_err(|_| "file_unavailable".into())
}
pub fn identity(file: &File) -> Result<(std::path::PathBuf, String), String> {
    unsafe {
        let mut info: BY_HANDLE_FILE_INFORMATION = zeroed();
        if GetFileInformationByHandle(file.as_raw_handle() as _, &mut info) == 0
            || matches!(
                crate::infrastructure::links::file_kind(file),
                Err(_) | Ok(crate::infrastructure::links::Kind::Link)
            )
            || info.nNumberOfLinks != 1
        {
            return Err("file_identity_unavailable_or_linked".into());
        }
        let mut path = vec![0u16; 32768];
        let length = GetFinalPathNameByHandleW(
            file.as_raw_handle() as _,
            path.as_mut_ptr(),
            path.len() as u32,
            0,
        );
        if length == 0 || length as usize >= path.len() {
            return Err("final_path_unavailable".into());
        }
        let path = std::path::PathBuf::from(OsString::from_wide(&path[..length as usize]));
        Ok((
            path,
            format!(
                "{}:{}:{}:{}:{}",
                info.dwVolumeSerialNumber,
                info.nFileIndexHigh,
                info.nFileIndexLow,
                info.ftCreationTime.dwHighDateTime,
                info.ftCreationTime.dwLowDateTime
            ),
        ))
    }
}

use thiserror::Error;

pub struct StoredCredential {
    username: String,
    secret: String,
}

impl StoredCredential {
    pub fn new(username: impl Into<String>, secret: impl Into<String>) -> Self {
        Self {
            username: username.into(),
            secret: secret.into(),
        }
    }

    pub fn username(&self) -> &str {
        &self.username
    }

    pub fn secret(&self) -> &str {
        &self.secret
    }
}

pub trait CredentialStore: Send + Sync {
    fn load(&self, target: &str) -> Result<Option<StoredCredential>, CredentialStoreError>;
    fn save(&self, target: &str, credential: &StoredCredential)
        -> Result<(), CredentialStoreError>;
    fn remove(&self, target: &str) -> Result<(), CredentialStoreError>;
}

#[derive(Clone, Copy, Debug, Default)]
pub struct NativeCredentialStore;

#[derive(Debug, Error)]
pub enum CredentialStoreError {
    #[error("the credential store rejected access")]
    AccessDenied,
    #[error("the credential store is unavailable")]
    Unavailable,
    #[error("credential data is invalid")]
    InvalidData,
    #[error("credential store operation {operation} failed with system code {code}")]
    System { operation: &'static str, code: u32 },
}

#[cfg(windows)]
mod windows {
    use std::{ffi::OsStr, os::windows::ffi::OsStrExt, ptr};

    use windows_sys::Win32::{
        Foundation::{GetLastError, ERROR_ACCESS_DENIED, ERROR_NOT_FOUND},
        Security::Credentials::{
            CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE,
            CRED_TYPE_GENERIC,
        },
    };

    use super::{CredentialStore, CredentialStoreError, NativeCredentialStore, StoredCredential};

    impl CredentialStore for NativeCredentialStore {
        fn load(&self, target: &str) -> Result<Option<StoredCredential>, CredentialStoreError> {
            let target = wide(target)?;
            let mut raw = ptr::null_mut::<CREDENTIALW>();
            // SAFETY: `target` is nul-terminated and `raw` is a valid out pointer. The returned
            // allocation is wrapped immediately and released with CredFree.
            let result = unsafe { CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut raw) };
            if result == 0 {
                let code = unsafe { GetLastError() };
                return if code == ERROR_NOT_FOUND {
                    Ok(None)
                } else {
                    Err(map_error("read", code))
                };
            }
            if raw.is_null() {
                return Err(CredentialStoreError::InvalidData);
            }
            let buffer = CredentialBuffer(raw);
            // SAFETY: CredReadW returned a valid CREDENTIALW for the lifetime of `buffer`.
            let credential = unsafe { &*buffer.0 };
            // A credential saved without a user name (a key alone, as SteamGridDB's) comes back with
            // no user name at all: that is an empty name, not damaged data.
            let username = if credential.UserName.is_null() {
                String::new()
            } else {
                wide_pointer_to_string(credential.UserName)?
            };
            let blob_length = usize::try_from(credential.CredentialBlobSize)
                .map_err(|_| CredentialStoreError::InvalidData)?;
            if credential.CredentialBlob.is_null() && blob_length != 0 {
                return Err(CredentialStoreError::InvalidData);
            }
            let bytes = if blob_length == 0 {
                Vec::new()
            } else {
                // SAFETY: CredentialBlobSize describes the non-null buffer returned inside the
                // CredReadW allocation.
                unsafe {
                    std::slice::from_raw_parts(credential.CredentialBlob, blob_length).to_vec()
                }
            };
            let secret = String::from_utf8(bytes).map_err(|_| CredentialStoreError::InvalidData)?;
            Ok(Some(StoredCredential::new(username, secret)))
        }

        fn save(
            &self,
            target: &str,
            credential: &StoredCredential,
        ) -> Result<(), CredentialStoreError> {
            let mut target = wide(target)?;
            let mut username = wide(credential.username())?;
            let mut secret = credential.secret().as_bytes().to_vec();
            let blob_size =
                u32::try_from(secret.len()).map_err(|_| CredentialStoreError::InvalidData)?;
            let native = CREDENTIALW {
                Type: CRED_TYPE_GENERIC,
                TargetName: target.as_mut_ptr(),
                CredentialBlobSize: blob_size,
                CredentialBlob: secret.as_mut_ptr(),
                Persist: CRED_PERSIST_LOCAL_MACHINE,
                UserName: username.as_mut_ptr(),
                ..Default::default()
            };
            // SAFETY: all pointers refer to live buffers for the duration of this synchronous
            // call, sizes match their buffers, and the structure is zero-initialized otherwise.
            let result = unsafe { CredWriteW(&native, 0) };
            secret.fill(0);
            if result == 0 {
                return Err(map_error("write", unsafe { GetLastError() }));
            }
            Ok(())
        }

        fn remove(&self, target: &str) -> Result<(), CredentialStoreError> {
            let target = wide(target)?;
            // SAFETY: `target` is a valid nul-terminated UTF-16 buffer.
            let result = unsafe { CredDeleteW(target.as_ptr(), CRED_TYPE_GENERIC, 0) };
            if result == 0 {
                let code = unsafe { GetLastError() };
                if code != ERROR_NOT_FOUND {
                    return Err(map_error("delete", code));
                }
            }
            Ok(())
        }
    }

    struct CredentialBuffer(*mut CREDENTIALW);

    impl Drop for CredentialBuffer {
        fn drop(&mut self) {
            // SAFETY: this pointer is the allocation returned by CredReadW and is freed once.
            unsafe { CredFree(self.0.cast()) };
        }
    }

    fn wide(value: &str) -> Result<Vec<u16>, CredentialStoreError> {
        if value.contains('\0') {
            return Err(CredentialStoreError::InvalidData);
        }
        Ok(OsStr::new(value).encode_wide().chain(Some(0)).collect())
    }

    fn wide_pointer_to_string(pointer: *const u16) -> Result<String, CredentialStoreError> {
        if pointer.is_null() {
            return Err(CredentialStoreError::InvalidData);
        }
        let mut length = 0_usize;
        // SAFETY: Windows guarantees a nul-terminated UserName string in the returned buffer.
        while unsafe { *pointer.add(length) } != 0 {
            length = length
                .checked_add(1)
                .ok_or(CredentialStoreError::InvalidData)?;
        }
        // SAFETY: the loop above found the terminator, so the preceding range is readable.
        String::from_utf16(unsafe { std::slice::from_raw_parts(pointer, length) })
            .map_err(|_| CredentialStoreError::InvalidData)
    }

    fn map_error(operation: &'static str, code: u32) -> CredentialStoreError {
        match code {
            ERROR_ACCESS_DENIED => CredentialStoreError::AccessDenied,
            _ => CredentialStoreError::System { operation, code },
        }
    }
}

#[cfg(not(windows))]
impl CredentialStore for NativeCredentialStore {
    fn load(&self, _target: &str) -> Result<Option<StoredCredential>, CredentialStoreError> {
        Err(CredentialStoreError::Unavailable)
    }

    fn save(
        &self,
        _target: &str,
        _credential: &StoredCredential,
    ) -> Result<(), CredentialStoreError> {
        Err(CredentialStoreError::Unavailable)
    }

    fn remove(&self, _target: &str) -> Result<(), CredentialStoreError> {
        Err(CredentialStoreError::Unavailable)
    }
}

#[cfg(all(test, windows))]
mod tests {
    use uuid::Uuid;

    use super::*;

    #[test]
    fn native_store_round_trips_and_removes_a_disposable_credential() {
        let store = NativeCredentialStore;
        let target = format!("SHADOW_HUB/test/{}", Uuid::new_v4());
        let credential = StoredCredential::new("76561198000000000", "disposable-secret");

        store.save(&target, &credential).unwrap();
        let loaded = store.load(&target).unwrap().unwrap();
        assert_eq!(loaded.username(), credential.username());
        assert_eq!(loaded.secret(), credential.secret());
        store.remove(&target).unwrap();
        assert!(store.load(&target).unwrap().is_none());
    }

    /// A key-only credential (SteamGridDB has no user name): Windows hands back no user name at all.
    #[test]
    fn native_store_round_trips_a_credential_without_a_user_name() {
        let store = NativeCredentialStore;
        let target = format!("SHADOW_HUB/test/{}", Uuid::new_v4());
        let credential = StoredCredential::new("", "disposable-secret");

        store.save(&target, &credential).unwrap();
        let loaded = store.load(&target);
        store.remove(&target).unwrap();
        let loaded = loaded.unwrap().unwrap();
        assert_eq!(loaded.username(), "");
        assert_eq!(loaded.secret(), credential.secret());
    }
}

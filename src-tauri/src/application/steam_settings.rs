use std::sync::Arc;

use thiserror::Error;

use crate::infrastructure::credentials::{CredentialStore, CredentialStoreError, StoredCredential};
use crate::sources::steam::{
    is_valid_steam_id, SteamCredentialProvider, SteamCredentialProviderError,
    SteamSourceCredentials,
};

const CREDENTIAL_TARGET_PREFIX: &str = "SHADOW_HUB/Steam";
const MAX_API_KEY_BYTES: usize = 512;

#[derive(Clone)]
pub struct SteamSettingsService {
    store: Arc<dyn CredentialStore>,
    target: String,
}

pub struct SteamCredentials {
    steam_id: String,
    api_key: String,
}

impl SteamCredentials {
    pub fn steam_id(&self) -> &str {
        &self.steam_id
    }

    pub fn api_key(&self) -> &str {
        &self.api_key
    }
}

impl SteamCredentialProvider for SteamSettingsService {
    fn load(&self) -> Result<Option<SteamSourceCredentials>, SteamCredentialProviderError> {
        self.credentials()
            .map(|credentials| {
                credentials.map(|credentials| {
                    SteamSourceCredentials::new(credentials.steam_id, credentials.api_key)
                })
            })
            .map_err(|_| SteamCredentialProviderError)
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum SteamCredentialStatus {
    Unconfigured,
    Configured { steam_id: String },
    Unavailable { message: &'static str },
}

impl SteamSettingsService {
    pub fn new(store: Arc<dyn CredentialStore>, dataset_id: &str) -> Self {
        Self {
            store,
            target: format!("{CREDENTIAL_TARGET_PREFIX}/{dataset_id}"),
        }
    }

    pub fn status(&self) -> SteamCredentialStatus {
        match self.credentials() {
            Ok(None) => SteamCredentialStatus::Unconfigured,
            Ok(Some(credentials)) => SteamCredentialStatus::Configured {
                steam_id: credentials.steam_id,
            },
            Err(_) => SteamCredentialStatus::Unavailable {
                message: "Windows Credential Manager is unavailable.",
            },
        }
    }

    pub fn credentials(&self) -> Result<Option<SteamCredentials>, SteamSettingsError> {
        self.store
            .load(&self.target)
            .map_err(SteamSettingsError::Store)
            .and_then(|stored| stored.map(credentials_from_stored).transpose())
    }

    /// The checks `save` makes, without saving (run before asking Steam about the key).
    pub fn precheck(&self, steam_id: &str, api_key: &str) -> Result<(), SteamSettingsError> {
        validate_steam_id(steam_id)?;
        validate_api_key(api_key)?;
        if let Some(existing) = self.credentials()? {
            if existing.steam_id != steam_id {
                return Err(SteamSettingsError::AccountReplacementRequiresRemoval);
            }
        }
        Ok(())
    }

    pub fn save(&self, steam_id: &str, api_key: &str) -> Result<(), SteamSettingsError> {
        validate_steam_id(steam_id)?;
        validate_api_key(api_key)?;

        if let Some(existing) = self.credentials()? {
            if existing.steam_id != steam_id {
                return Err(SteamSettingsError::AccountReplacementRequiresRemoval);
            }
        }

        self.store
            .save(&self.target, &StoredCredential::new(steam_id, api_key))
            .map_err(SteamSettingsError::Store)
    }

    pub fn remove(&self) -> Result<(), SteamSettingsError> {
        self.store
            .remove(&self.target)
            .map_err(SteamSettingsError::Store)
    }
}

fn credentials_from_stored(
    stored: StoredCredential,
) -> Result<SteamCredentials, SteamSettingsError> {
    validate_steam_id(stored.username())?;
    validate_api_key(stored.secret())?;
    Ok(SteamCredentials {
        steam_id: stored.username().to_owned(),
        api_key: stored.secret().to_owned(),
    })
}

pub fn validate_steam_id(value: &str) -> Result<(), SteamSettingsError> {
    if is_valid_steam_id(value) {
        Ok(())
    } else {
        Err(SteamSettingsError::InvalidSteamId)
    }
}

fn validate_api_key(value: &str) -> Result<(), SteamSettingsError> {
    if value.is_empty() || value.len() > MAX_API_KEY_BYTES {
        return Err(SteamSettingsError::InvalidApiKey);
    }
    Ok(())
}

#[derive(Debug, Error)]
pub enum SteamSettingsError {
    #[error("SteamID must contain exactly 17 decimal digits")]
    InvalidSteamId,
    #[error("Steam API key must not be empty or exceed the supported size")]
    InvalidApiKey,
    #[error("remove the existing Steam credentials before configuring a different account")]
    AccountReplacementRequiresRemoval,
    #[error(transparent)]
    Store(#[from] CredentialStoreError),
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;

    const STEAM_ID: &str = "76561198000000000";
    const OTHER_STEAM_ID: &str = "76561198000000001";

    #[derive(Default)]
    struct FakeStore {
        credential: Mutex<Option<(String, String)>>,
        deny_reads: bool,
        fail_writes: bool,
    }

    impl CredentialStore for FakeStore {
        fn load(&self, _target: &str) -> Result<Option<StoredCredential>, CredentialStoreError> {
            if self.deny_reads {
                return Err(CredentialStoreError::AccessDenied);
            }
            Ok(self
                .credential
                .lock()
                .unwrap()
                .as_ref()
                .map(|(username, secret)| StoredCredential::new(username, secret)))
        }

        fn save(
            &self,
            _target: &str,
            credential: &StoredCredential,
        ) -> Result<(), CredentialStoreError> {
            if self.fail_writes {
                return Err(CredentialStoreError::AccessDenied);
            }
            *self.credential.lock().unwrap() = Some((
                credential.username().to_owned(),
                credential.secret().to_owned(),
            ));
            Ok(())
        }

        fn remove(&self, _target: &str) -> Result<(), CredentialStoreError> {
            *self.credential.lock().unwrap() = None;
            Ok(())
        }
    }

    fn service(store: Arc<FakeStore>) -> SteamSettingsService {
        SteamSettingsService::new(store, "test-dataset")
    }

    #[test]
    fn missing_credentials_are_reported_without_exposing_a_secret() {
        assert_eq!(
            service(Arc::new(FakeStore::default())).status(),
            SteamCredentialStatus::Unconfigured
        );
    }

    #[test]
    fn save_reports_only_configured_state_and_steam_id() {
        let service = service(Arc::new(FakeStore::default()));
        service.save(STEAM_ID, "top-secret-key").unwrap();
        assert_eq!(
            service.status(),
            SteamCredentialStatus::Configured {
                steam_id: STEAM_ID.to_owned()
            }
        );
    }

    #[test]
    fn denied_store_is_an_unavailable_status() {
        let store = Arc::new(FakeStore {
            deny_reads: true,
            ..Default::default()
        });
        assert!(matches!(
            service(store).status(),
            SteamCredentialStatus::Unavailable { .. }
        ));
    }

    #[test]
    fn invalid_steam_ids_are_rejected() {
        let service = service(Arc::new(FakeStore::default()));
        for invalid in ["", "7656119", "7656119800000000x", " 76561198000000000"] {
            assert!(matches!(
                service.save(invalid, "secret"),
                Err(SteamSettingsError::InvalidSteamId)
            ));
        }
    }

    #[test]
    fn replacing_an_account_requires_explicit_removal() {
        let service = service(Arc::new(FakeStore::default()));
        service.save(STEAM_ID, "first-secret").unwrap();
        assert!(matches!(
            service.save(OTHER_STEAM_ID, "second-secret"),
            Err(SteamSettingsError::AccountReplacementRequiresRemoval)
        ));
        assert_eq!(service.credentials().unwrap().unwrap().steam_id(), STEAM_ID);
    }

    #[test]
    fn failed_write_preserves_the_previous_complete_credential() {
        let failing = service(Arc::new(FakeStore {
            credential: Mutex::new(Some((STEAM_ID.into(), "first-secret".into()))),
            fail_writes: true,
            ..Default::default()
        }));

        let error = failing.save(STEAM_ID, "replacement-secret").unwrap_err();
        assert!(!error.to_string().contains("replacement-secret"));
        assert_eq!(
            failing.credentials().unwrap().unwrap().api_key(),
            "first-secret"
        );
    }

    #[test]
    fn explicit_removal_clears_configuration() {
        let service = service(Arc::new(FakeStore::default()));
        service.save(STEAM_ID, "secret").unwrap();
        service.remove().unwrap();
        assert_eq!(service.status(), SteamCredentialStatus::Unconfigured);
    }
}

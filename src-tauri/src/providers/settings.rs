use super::failure;
use crate::{
    domain::{Availability, ProviderError},
    infrastructure::credentials::{CredentialStore, StoredCredential},
};
use serde::Serialize;
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Arc,
};

#[derive(Clone)]
pub struct ProviderSettings {
    store: Arc<dyn CredentialStore>,
    dataset: String,
    version: Arc<AtomicU64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderSettingsStatus {
    pub provider_id: String,
    pub configured: bool,
    pub unavailable: bool,
}
impl ProviderSettings {
    pub fn new(store: Arc<dyn CredentialStore>, dataset: &str) -> Self {
        Self {
            store,
            dataset: dataset.into(),
            version: Arc::new(AtomicU64::new(0)),
        }
    }
    pub fn version(&self) -> u64 {
        self.version.load(Ordering::SeqCst)
    }
    fn target(&self, provider: &str) -> Result<String, ProviderError> {
        match provider {
            "igdb" | "steamgriddb" => {
                Ok(format!("SHADOW_HUB/{}/metadata/{provider}", self.dataset))
            }
            // The person's RetroAchievements username and web API key.
            "retroachievements" => Ok(format!(
                "SHADOW_HUB/{}/achievements/{provider}",
                self.dataset
            )),
            _ => Err(failure("unknown_provider")),
        }
    }
    pub fn load(&self, provider: &str) -> Result<StoredCredential, ProviderError> {
        self.store
            .load(&self.target(provider)?)
            .map_err(|_| failure("keychain_unavailable"))?
            .ok_or(failure("credentials_missing"))
    }
    pub fn availability(&self, provider: &str) -> Result<Availability, ProviderError> {
        match self.load(provider) {
            Ok(_) => Ok(Availability::Available),
            Err(ProviderError::Safe {
                code: "credentials_missing",
            }) => Ok(Availability::RequiresConfiguration {
                missing_fields: vec!["credentials".into()],
            }),
            Err(e) => Err(e),
        }
    }
    pub fn statuses(&self) -> Vec<ProviderSettingsStatus> {
        ["igdb", "steamgriddb"]
            .into_iter()
            .map(|p| {
                let result = self.load(p);
                ProviderSettingsStatus {
                    provider_id: p.into(),
                    configured: result.is_ok(),
                    unavailable: matches!(
                        result,
                        Err(ProviderError::Safe {
                            code: "keychain_unavailable"
                        })
                    ),
                }
            })
            .collect()
    }
    pub fn save(&self, provider: &str, client_id: &str, secret: &str) -> Result<(), ProviderError> {
        if secret.len() < 8
            || secret.len() > 512
            || !secret
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
            || (provider == "igdb"
                && (client_id.is_empty()
                    || client_id.len() > 128
                    || !client_id.bytes().all(|c| c.is_ascii_alphanumeric())))
            || (provider == "retroachievements"
                && (client_id.is_empty()
                    || client_id.len() > 64
                    || !client_id
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b'.'))))
        {
            return Err(failure("invalid_credentials"));
        }
        self.store
            .save(
                &self.target(provider)?,
                &StoredCredential::new(client_id, secret),
            )
            .map_err(|_| failure("keychain_unavailable"))?;
        self.version.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }
    pub fn remove(&self, provider: &str) -> Result<(), ProviderError> {
        self.store
            .remove(&self.target(provider)?)
            .map_err(|_| failure("keychain_unavailable"))?;
        self.version.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::infrastructure::credentials::CredentialStoreError;
    use std::{collections::BTreeMap, sync::Mutex};
    #[derive(Default)]
    struct Memory(Mutex<BTreeMap<String, (String, String)>>);
    impl CredentialStore for Memory {
        fn load(&self, target: &str) -> Result<Option<StoredCredential>, CredentialStoreError> {
            Ok(self
                .0
                .lock()
                .unwrap()
                .get(target)
                .map(|(u, s)| StoredCredential::new(u, s)))
        }
        fn save(&self, target: &str, c: &StoredCredential) -> Result<(), CredentialStoreError> {
            self.0
                .lock()
                .unwrap()
                .insert(target.into(), (c.username().into(), c.secret().into()));
            Ok(())
        }
        fn remove(&self, target: &str) -> Result<(), CredentialStoreError> {
            self.0.lock().unwrap().remove(target);
            Ok(())
        }
    }
    #[test]
    fn credentials_are_dataset_scoped_and_status_never_returns_secret_values() {
        let memory = Arc::new(Memory::default());
        let a = ProviderSettings::new(memory.clone(), "a");
        let b = ProviderSettings::new(memory, "b");
        assert!(matches!(
            a.availability("igdb").unwrap(),
            Availability::RequiresConfiguration { .. }
        ));
        a.save("igdb", "fixtureclient", "fixturesecret").unwrap();
        assert_eq!(a.version(), 1);
        assert!(!b.statuses()[0].configured);
        assert!(!serde_json::to_string(&a.statuses())
            .unwrap()
            .contains("fixturesecret"));
        assert!(a.save("igdb", "invalid;client", "fixturesecret").is_err());
        assert!(a.load("unknown").is_err());
        a.remove("igdb").unwrap();
        assert_eq!(a.version(), 2);
        assert!(!a.statuses()[0].configured);
    }
}

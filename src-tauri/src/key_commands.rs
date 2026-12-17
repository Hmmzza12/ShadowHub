//! Service keys on the Settings pages (Settings redesign): one status per key, never the key itself, and the
//! IGDB keys checked with Twitch before they are saved. SteamGridDB uses `sgdb_save_key` (the same flow as
//! the artwork picker); Steam uses `save_steam_settings`.
use crate::{
    application::{
        metadata_service::MetadataService,
        provider_keys::{self, KeyStatus},
        SteamSettingsService,
    },
    persistence::Database,
    providers::settings::ProviderSettings,
};
use tauri::State;

fn status(
    provider: &str,
    loaded: Result<Option<String>, ()>,
    times: (Option<i64>, Option<i64>),
) -> KeyStatus {
    let (state, ending, times) = match loaded {
        Ok(Some(secret)) => ("saved", provider_keys::ending(&secret), times),
        Ok(None) => ("missing", None, (None, None)),
        Err(()) => ("unavailable", None, (None, None)),
    };
    KeyStatus {
        provider_id: provider.into(),
        state: state.into(),
        ending,
        saved_at: times.0,
        checked_at: times.1,
    }
}

fn metadata_secret(settings: &ProviderSettings, provider: &str) -> Result<Option<String>, ()> {
    match settings.load(provider) {
        Ok(credential) => Ok(Some(credential.secret().to_owned())),
        Err(crate::domain::ProviderError::Safe {
            code: "credentials_missing",
        }) => Ok(None),
        Err(_) => Err(()),
    }
}

/// The Steam, SteamGridDB and IGDB keys: whether each is saved, its last four characters and when it
/// was checked.
#[tauri::command]
pub async fn provider_keys(
    database: State<'_, Database>,
    settings: State<'_, ProviderSettings>,
    steam: State<'_, SteamSettingsService>,
) -> Result<Vec<KeyStatus>, String> {
    let mut output = Vec::with_capacity(provider_keys::PROVIDERS.len());
    for provider in provider_keys::PROVIDERS {
        let loaded = if provider == "steam" {
            steam
                .credentials()
                .map(|found| found.map(|credentials| credentials.api_key().to_owned()))
                .map_err(|_| ())
        } else {
            metadata_secret(&settings, provider)
        };
        let times = provider_keys::times(database.pool(), provider).await?;
        output.push(status(provider, loaded, times));
    }
    Ok(output)
}

/// What saving a key did: `checked` is false when the service could not be reached, so the key was saved
/// without a check ("saved, not checked yet").
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeySaved {
    pub checked: bool,
}

/// Saves the IGDB Client ID and secret after Twitch accepts them. Refused keys are not saved
/// (`igdb_refused`); when Twitch cannot be reached they are saved unchecked. Nothing is logged.
#[tauri::command]
pub async fn igdb_save_keys(
    client_id: String,
    secret: String,
    database: State<'_, Database>,
    settings: State<'_, ProviderSettings>,
    metadata: State<'_, MetadataService>,
) -> Result<KeySaved, String> {
    let client_id: String = client_id.chars().filter(|c| !c.is_whitespace()).collect();
    let secret: String = secret.chars().filter(|c| !c.is_whitespace()).collect();
    if client_id.is_empty()
        || client_id.len() > 128
        || !client_id.bytes().all(|c| c.is_ascii_alphanumeric())
        || secret.len() < 8
        || secret.len() > 512
        || !secret
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
    {
        return Err("igdb_bad_format".into());
    }
    let checked = match crate::providers::igdb::check_keys(&client_id, &secret).await {
        Ok(true) => true,
        Ok(false) => return Err("igdb_refused".into()),
        Err(_) => false,
    };
    metadata.cancel().await?;
    settings
        .save("igdb", &client_id, &secret)
        .map_err(|_| "igdb_keychain".to_owned())?;
    provider_keys::record(
        database.pool(),
        "igdb",
        checked,
        crate::extensions::service::now(),
    )
    .await?;
    Ok(KeySaved { checked })
}

/// "Check now": asks the service whether the saved key still works, without showing or changing the key.
/// Answers "accepted"; a refused key is `key_refused` (its checked time is cleared), an unreachable service
/// is `key_unreachable` and a missing key `key_missing`. Nothing is logged.
#[tauri::command]
pub async fn check_provider_key(
    provider: String,
    database: State<'_, Database>,
    settings: State<'_, ProviderSettings>,
    steam: State<'_, SteamSettingsService>,
    sgdb: State<'_, crate::application::sgdb_browser::SgdbBrowser>,
) -> Result<String, String> {
    use provider_keys::KeyCheck;
    let outcome = match provider.as_str() {
        "steam" => {
            let credentials = steam
                .credentials()
                .map_err(|_| "key_unavailable".to_owned())?
                .ok_or_else(|| "key_missing".to_owned())?;
            crate::commands::check_steam_key(credentials.steam_id(), credentials.api_key()).await
        }
        "steamgriddb" | "igdb" => {
            let credential = match settings.load(&provider) {
                Ok(credential) => credential,
                Err(crate::domain::ProviderError::Safe {
                    code: "credentials_missing",
                }) => return Err("key_missing".into()),
                Err(_) => return Err("key_unavailable".into()),
            };
            let answer = if provider == "igdb" {
                crate::providers::igdb::check_keys(credential.username(), credential.secret())
                    .await
                    .map_err(|_| ())
            } else {
                sgdb.check_key(credential.secret()).await.map_err(|_| ())
            };
            match answer {
                Ok(true) => KeyCheck::Accepted,
                Ok(false) => KeyCheck::Refused,
                Err(()) => KeyCheck::Unreachable,
            }
        }
        _ => return Err("That service is not known.".into()),
    };
    provider_keys::mark_checked(
        database.pool(),
        &provider,
        outcome,
        crate::extensions::service::now(),
    )
    .await?;
    match outcome {
        KeyCheck::Accepted => Ok("accepted".into()),
        KeyCheck::Refused => Err("key_refused".into()),
        KeyCheck::Unreachable => Err("key_unreachable".into()),
    }
}

/// Opens the page where a person gets their own keys for a service ("How to get these keys").
#[tauri::command]
pub fn open_key_help(service: String) -> Result<(), String> {
    crate::infrastructure::external_lookup::open_key_help(&service)
}

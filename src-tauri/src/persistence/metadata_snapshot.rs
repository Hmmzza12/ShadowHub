//! Typed Phase 4 snapshot records. No credentials or artwork binary data.
use serde::{Deserialize, Serialize};
use sqlx::{Sqlite, Transaction};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CollectionEntry {
    pub game_id: String,
    pub favorite: bool,
    pub status: Option<String>,
    pub hidden: bool,
    pub updated_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProviderMatch {
    pub game_id: String,
    pub provider_id: String,
    pub match_id: Option<String>,
    pub manual: bool,
    pub disabled: bool,
    pub updated_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CatalogueIdentifier {
    pub game_id: String,
    pub namespace: String,
    pub value: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MetadataValue {
    pub game_id: String,
    pub field_name: String,
    pub value_json: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MetadataObservation {
    pub game_id: String,
    pub provider_id: String,
    pub match_id: String,
    pub field_name: String,
    pub value_json: Option<String>,
    pub observed_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArtworkVariant {
    pub game_id: String,
    pub kind: String,
    pub relative_path: String,
    pub source_url: String,
    pub attribution: String,
    pub updated_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArtworkCreditRow {
    pub game_id: String,
    pub kind: String,
    pub source: String,
    pub image_id: i64,
    pub artist_name: Option<String>,
    pub artist_id: Option<String>,
    pub original_url: String,
    pub animated_path: Option<String>,
    pub applied_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArtworkAsset {
    pub id: String,
    pub game_id: String,
    pub provider_id: String,
    pub kind: String,
    pub source_url: String,
    pub relative_path: Option<String>,
    pub attribution: String,
    pub selected: bool,
    pub manual: bool,
    pub updated_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RefreshState {
    pub game_id: String,
    pub provider_id: String,
    pub state: String,
    pub error_code: Option<String>,
    pub last_success_at: Option<i64>,
    pub updated_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MetadataAudit {
    pub id: String,
    pub game_id: String,
    pub original_game_id: String,
    pub field_name: String,
    pub payload_json: String,
    pub recorded_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UserCollectionRow {
    pub id: String,
    pub name: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UserCollectionMember {
    pub collection_id: String,
    pub game_id: String,
    pub added_at: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MetadataSnapshot {
    pub collection_entries: Vec<CollectionEntry>,
    /// User collections (schema 18). Older snapshots have none.
    #[serde(default)]
    pub user_collections: Vec<UserCollectionRow>,
    #[serde(default)]
    pub user_collection_members: Vec<UserCollectionMember>,
    pub provider_matches: Vec<ProviderMatch>,
    pub catalogue_identifiers: Vec<CatalogueIdentifier>,
    pub metadata_values: Vec<MetadataValue>,
    pub metadata_observations: Vec<MetadataObservation>,
    pub artwork_assets: Vec<ArtworkAsset>,
    /// Wide and Square picks and SteamGridDB credits (schema 48). Older snapshots have none.
    #[serde(default)]
    pub artwork_variants: Vec<ArtworkVariant>,
    #[serde(default)]
    pub artwork_credits: Vec<ArtworkCreditRow>,
    pub metadata_refresh: Vec<RefreshState>,
    pub metadata_audit: Vec<MetadataAudit>,
}
impl MetadataSnapshot {
    pub fn validate(&self, snapshot: &super::LibrarySnapshot) -> Result<(), &'static str> {
        use std::collections::HashSet;
        let games: HashSet<_> = snapshot.games.iter().map(|g| g.id.as_str()).collect();
        let valid_text =
            |s: &str, max: usize| !s.trim().is_empty() && s.len() <= max && !s.contains('\0');
        let game = |s: &str| games.contains(s);
        let mut keys = HashSet::new();
        let mut collection_ids = HashSet::new();
        let mut collection_names = HashSet::new();
        for r in &self.user_collections {
            if !valid_text(&r.id, 64)
                || super::collections::clean_name(&r.name).as_deref() != Ok(r.name.as_str())
                || !collection_ids.insert(r.id.as_str())
                || !collection_names.insert(r.name.to_lowercase())
                || r.created_at < 0
                || r.updated_at < r.created_at
            {
                return Err("user collection");
            }
        }
        let mut members = HashSet::new();
        for r in &self.user_collection_members {
            if !game(&r.game_id)
                || !collection_ids.contains(r.collection_id.as_str())
                || !members.insert((r.collection_id.as_str(), r.game_id.as_str()))
                || r.added_at < 0
            {
                return Err("user collection member");
            }
        }
        for r in &self.collection_entries {
            if !game(&r.game_id)
                || !keys.insert((&r.game_id, "collection", ""))
                || r.updated_at < 0
                || r.status
                    .as_deref()
                    .is_some_and(|s| !matches!(s, "wanted" | "backlog" | "playing" | "completed"))
            {
                return Err("collection state");
            }
        }
        for r in &self.provider_matches {
            if !game(&r.game_id)
                || !keys.insert((&r.game_id, "match", &r.provider_id))
                || !valid_text(&r.provider_id, 128)
                || r.updated_at < 0
                || (r.disabled && (!r.manual || r.match_id.is_some()))
                || (!r.disabled && !r.match_id.as_deref().is_some_and(|s| valid_text(s, 512)))
            {
                return Err("provider match");
            }
        }
        let mut identifiers = HashSet::new();
        for r in &self.catalogue_identifiers {
            if !game(&r.game_id)
                || !valid_text(&r.namespace, 128)
                || !valid_text(&r.value, 512)
                || !identifiers.insert((&r.game_id, &r.namespace, &r.value))
            {
                return Err("catalogue identity");
            }
        }
        let provenance: HashSet<_> = snapshot
            .field_provenance
            .iter()
            .map(|p| (&p.game_id, &p.field_name))
            .collect();
        for r in &self.metadata_values {
            if !game(&r.game_id)
                || !keys.insert((&r.game_id, "value", &r.field_name))
                || !provenance.contains(&(&r.game_id, &r.field_name))
            {
                return Err("metadata provenance");
            }
            crate::domain::metadata::validate_field(&r.field_name, r.value_json.as_deref())?;
        }
        let mut observations = HashSet::new();
        for r in &self.metadata_observations {
            if !game(&r.game_id)
                || !valid_text(&r.provider_id, 128)
                || !valid_text(&r.match_id, 512)
                || r.observed_at < 0
                || !observations.insert((&r.game_id, &r.provider_id, &r.field_name))
            {
                return Err("metadata observation");
            }
            crate::domain::metadata::validate_field(&r.field_name, r.value_json.as_deref())?;
        }
        let mut ids = HashSet::new();
        let mut selected = HashSet::new();
        let mut urls = HashSet::new();
        for r in &self.artwork_assets {
            if !game(&r.game_id)
                || !valid_text(&r.id, 128)
                || !ids.insert(&r.id)
                || !valid_text(&r.provider_id, 128)
                || !matches!(
                    r.kind.as_str(),
                    "cover" | "hero" | "logo" | "icon" | "screenshot"
                )
                || !valid_text(&r.attribution, 2048)
                || r.updated_at < 0
                || !urls.insert((&r.game_id, &r.provider_id, &r.kind, &r.source_url))
                || (r.selected && r.kind != "screenshot" && !selected.insert((&r.game_id, &r.kind)))
            {
                return Err("artwork record");
            }
            validate_artwork_source(&r.source_url)?;
            if r.relative_path
                .as_deref()
                .is_some_and(|s| !valid_image_path(s))
            {
                return Err("artwork path");
            }
        }
        for r in &self.metadata_refresh {
            if !game(&r.game_id)
                || !keys.insert((&r.game_id, "refresh", &r.provider_id))
                || !valid_text(&r.provider_id, 128)
                || !matches!(
                    r.state.as_str(),
                    "idle" | "running" | "completed" | "failed" | "cancelled" | "needs_match"
                )
                || r.updated_at < 0
                || r.last_success_at.is_some_and(|t| t < 0)
                || r.error_code.as_deref().is_some_and(|s| !valid_text(s, 128))
            {
                return Err("metadata refresh");
            }
        }
        for r in &self.metadata_audit {
            if !game(&r.game_id)
                || !ids.insert(&r.id)
                || !valid_text(&r.id, 128)
                || !valid_text(&r.original_game_id, 512)
                || !valid_text(&r.field_name, 128)
                || r.recorded_at < 0
                || r.payload_json.len() > 262_144
                || serde_json::from_str::<serde_json::Value>(&r.payload_json).is_err()
            {
                return Err("metadata audit");
            }
        }
        Ok(())
    }
    pub fn record_count(&self) -> usize {
        self.collection_entries.len()
            + self.user_collections.len()
            + self.user_collection_members.len()
            + self.provider_matches.len()
            + self.catalogue_identifiers.len()
            + self.metadata_values.len()
            + self.metadata_observations.len()
            + self.artwork_assets.len()
            + self.artwork_variants.len()
            + self.artwork_credits.len()
            + self.metadata_refresh.len()
            + self.metadata_audit.len()
    }
    pub async fn export(tx: &mut Transaction<'_, Sqlite>) -> Result<Self, sqlx::Error> {
        Ok(Self {
            collection_entries: sqlx::query_as::<_, CollectionEntry>(
                "SELECT * FROM collection_entries ORDER BY game_id",
            )
            .fetch_all(&mut **tx)
            .await?,
            user_collections: sqlx::query_as::<_, UserCollectionRow>(
                "SELECT id,name,created_at,updated_at FROM user_collections ORDER BY id",
            )
            .fetch_all(&mut **tx)
            .await?,
            user_collection_members: sqlx::query_as::<_, UserCollectionMember>(
                "SELECT collection_id,game_id,added_at FROM user_collection_members ORDER BY collection_id,game_id",
            )
            .fetch_all(&mut **tx)
            .await?,
            provider_matches: sqlx::query_as::<_, ProviderMatch>(
                "SELECT * FROM provider_matches ORDER BY game_id,provider_id",
            )
            .fetch_all(&mut **tx)
            .await?,
            catalogue_identifiers: sqlx::query_as::<_, CatalogueIdentifier>(
                "SELECT * FROM catalogue_identifiers ORDER BY game_id,namespace,value",
            )
            .fetch_all(&mut **tx)
            .await?,
            metadata_values: sqlx::query_as::<_, MetadataValue>(
                "SELECT * FROM metadata_values ORDER BY game_id,field_name",
            )
            .fetch_all(&mut **tx)
            .await?,
            metadata_observations: sqlx::query_as::<_, MetadataObservation>(
                "SELECT * FROM metadata_observations ORDER BY game_id,provider_id,field_name",
            )
            .fetch_all(&mut **tx)
            .await?,
            artwork_assets: sqlx::query_as::<_, ArtworkAsset>(
                "SELECT * FROM artwork_assets ORDER BY id",
            )
            .fetch_all(&mut **tx)
            .await?,
            artwork_variants: sqlx::query_as::<_, ArtworkVariant>(
                "SELECT * FROM artwork_variants ORDER BY game_id,kind",
            )
            .fetch_all(&mut **tx)
            .await?,
            artwork_credits: sqlx::query_as::<_, ArtworkCreditRow>(
                "SELECT * FROM artwork_credits ORDER BY game_id,kind",
            )
            .fetch_all(&mut **tx)
            .await?,
            metadata_refresh: sqlx::query_as::<_, RefreshState>(
                "SELECT * FROM metadata_refresh ORDER BY game_id,provider_id",
            )
            .fetch_all(&mut **tx)
            .await?,
            metadata_audit: sqlx::query_as::<_, MetadataAudit>(
                "SELECT * FROM metadata_audit ORDER BY id",
            )
            .fetch_all(&mut **tx)
            .await?,
        })
    }
    pub async fn clear(tx: &mut Transaction<'_, Sqlite>) -> Result<(), sqlx::Error> {
        sqlx::query("DELETE FROM user_collection_members")
            .execute(&mut **tx)
            .await?;
        sqlx::query("DELETE FROM user_collections")
            .execute(&mut **tx)
            .await?;
        sqlx::query("DELETE FROM collection_entries")
            .execute(&mut **tx)
            .await?;
        sqlx::query("DELETE FROM provider_matches")
            .execute(&mut **tx)
            .await?;
        sqlx::query("DELETE FROM catalogue_identifiers")
            .execute(&mut **tx)
            .await?;
        sqlx::query("DELETE FROM metadata_values")
            .execute(&mut **tx)
            .await?;
        sqlx::query("DELETE FROM metadata_observations")
            .execute(&mut **tx)
            .await?;
        sqlx::query("DELETE FROM artwork_assets")
            .execute(&mut **tx)
            .await?;
        sqlx::query("DELETE FROM artwork_variants")
            .execute(&mut **tx)
            .await?;
        sqlx::query("DELETE FROM artwork_credits")
            .execute(&mut **tx)
            .await?;
        sqlx::query("DELETE FROM metadata_refresh")
            .execute(&mut **tx)
            .await?;
        sqlx::query("DELETE FROM metadata_audit")
            .execute(&mut **tx)
            .await?;
        Ok(())
    }
    pub async fn insert(&self, tx: &mut Transaction<'_, Sqlite>) -> Result<(), sqlx::Error> {
        for r in &self.collection_entries {
            sqlx::query("INSERT INTO collection_entries VALUES(?,?,?,?,?)")
                .bind(&r.game_id)
                .bind(r.favorite)
                .bind(&r.status)
                .bind(r.hidden)
                .bind(r.updated_at)
                .execute(&mut **tx)
                .await?;
        }
        for r in &self.user_collections {
            sqlx::query("INSERT INTO user_collections VALUES(?,?,?,?)")
                .bind(&r.id)
                .bind(&r.name)
                .bind(r.created_at)
                .bind(r.updated_at)
                .execute(&mut **tx)
                .await?;
        }
        for r in &self.user_collection_members {
            sqlx::query("INSERT INTO user_collection_members VALUES(?,?,?)")
                .bind(&r.collection_id)
                .bind(&r.game_id)
                .bind(r.added_at)
                .execute(&mut **tx)
                .await?;
        }
        for r in &self.provider_matches {
            sqlx::query("INSERT INTO provider_matches VALUES(?,?,?,?,?,?)")
                .bind(&r.game_id)
                .bind(&r.provider_id)
                .bind(&r.match_id)
                .bind(r.manual)
                .bind(r.disabled)
                .bind(r.updated_at)
                .execute(&mut **tx)
                .await?;
        }
        for r in &self.catalogue_identifiers {
            sqlx::query("INSERT INTO catalogue_identifiers VALUES(?,?,?)")
                .bind(&r.game_id)
                .bind(&r.namespace)
                .bind(&r.value)
                .execute(&mut **tx)
                .await?;
        }
        for r in &self.metadata_values {
            sqlx::query("INSERT INTO metadata_values VALUES(?,?,?)")
                .bind(&r.game_id)
                .bind(&r.field_name)
                .bind(&r.value_json)
                .execute(&mut **tx)
                .await?;
        }
        for r in &self.metadata_observations {
            sqlx::query("INSERT INTO metadata_observations VALUES(?,?,?,?,?,?)")
                .bind(&r.game_id)
                .bind(&r.provider_id)
                .bind(&r.match_id)
                .bind(&r.field_name)
                .bind(&r.value_json)
                .bind(r.observed_at)
                .execute(&mut **tx)
                .await?;
        }
        for r in &self.artwork_assets {
            sqlx::query("INSERT INTO artwork_assets VALUES(?,?,?,?,?,?,?,?,?,?)")
                .bind(&r.id)
                .bind(&r.game_id)
                .bind(&r.provider_id)
                .bind(&r.kind)
                .bind(&r.source_url)
                .bind(&r.relative_path)
                .bind(&r.attribution)
                .bind(r.selected)
                .bind(r.manual)
                .bind(r.updated_at)
                .execute(&mut **tx)
                .await?;
        }
        for r in &self.artwork_variants {
            sqlx::query("INSERT INTO artwork_variants VALUES(?,?,?,?,?,?)")
                .bind(&r.game_id)
                .bind(&r.kind)
                .bind(&r.relative_path)
                .bind(&r.source_url)
                .bind(&r.attribution)
                .bind(r.updated_at)
                .execute(&mut **tx)
                .await?;
        }
        for r in &self.artwork_credits {
            sqlx::query("INSERT INTO artwork_credits VALUES(?,?,?,?,?,?,?,?,?)")
                .bind(&r.game_id)
                .bind(&r.kind)
                .bind(&r.source)
                .bind(r.image_id)
                .bind(&r.artist_name)
                .bind(&r.artist_id)
                .bind(&r.original_url)
                .bind(&r.animated_path)
                .bind(r.applied_at)
                .execute(&mut **tx)
                .await?;
        }
        for r in &self.metadata_refresh {
            sqlx::query("INSERT INTO metadata_refresh VALUES(?,?,?,?,?,?)")
                .bind(&r.game_id)
                .bind(&r.provider_id)
                .bind(&r.state)
                .bind(&r.error_code)
                .bind(r.last_success_at)
                .bind(r.updated_at)
                .execute(&mut **tx)
                .await?;
        }
        for r in &self.metadata_audit {
            sqlx::query("INSERT INTO metadata_audit VALUES(?,?,?,?,?,?)")
                .bind(&r.id)
                .bind(&r.game_id)
                .bind(&r.original_game_id)
                .bind(&r.field_name)
                .bind(&r.payload_json)
                .bind(r.recorded_at)
                .execute(&mut **tx)
                .await?;
        }
        Ok(())
    }
}

/// Paths are application-generated content hashes, never imported absolute paths.
pub fn valid_image_path(path: &str) -> bool {
    path.strip_prefix("images/").is_some_and(|name| {
        name.strip_suffix(".png").is_some_and(|hash| {
            hash.len() == 64
                && hash
                    .bytes()
                    .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
        })
    })
}

/// A stored art record's source: an allowed https address, or a marker for art that came from a
/// file on this PC (`local://file/<id>` for the person's own image, `local://gog/<product>/<kind>`
/// for an image GOG Galaxy had cached). Markers are never fetched; they only name where it came from.
pub fn validate_artwork_source(raw: &str) -> Result<(), &'static str> {
    let Some(rest) = raw.strip_prefix("local://") else {
        return validate_artwork_url(raw);
    };
    let parts: Vec<&str> = rest.split('/').collect();
    let word = |s: &str, max: usize| {
        !s.is_empty()
            && s.len() <= max
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    };
    let ok = match parts.as_slice() {
        ["file", id] => word(id, 64),
        ["gog", product, kind] => {
            !product.is_empty()
                && product.len() <= 20
                && product.bytes().all(|b| b.is_ascii_digit())
                && matches!(*kind, "cover" | "hero" | "logo" | "icon")
        }
        _ => false,
    };
    if ok {
        Ok(())
    } else {
        Err("artwork source marker")
    }
}

pub fn validate_artwork_url(raw: &str) -> Result<(), &'static str> {
    let url = reqwest::Url::parse(raw).map_err(|_| "artwork URL")?;
    if raw.len() > 4096
        || url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || !matches!(
            url.host_str(),
            Some(
                "images.igdb.com"
                    | "cdn1.epicgames.com"
                    | "cdn2.steamgriddb.com"
                    | "cdn.steamgriddb.com"
                    | "cdn.akamai.steamstatic.com"
                    | "shared.akamai.steamstatic.com"
                    | "shared.cloudflare.steamstatic.com"
                    | "shared.steamstatic.com"
                    | "media.retroachievements.org"
            )
        ) && !url
            .host_str()
            .is_some_and(|host| host.ends_with(".steamstatic.com") || gog_image_host(host))
    {
        return Err("artwork URL host or scheme");
    }
    Ok(())
}

/// GOG's own picture host (`images.gog-statics.com`, `images-<n>.gog-statics.com`), for the Store tab's
/// official pictures.
fn gog_image_host(host: &str) -> bool {
    host == "images.gog-statics.com"
        || host
            .strip_prefix("images-")
            .and_then(|rest| rest.strip_suffix(".gog-statics.com"))
            .is_some_and(|n| !n.is_empty() && n.len() <= 3 && n.bytes().all(|b| b.is_ascii_digit()))
}

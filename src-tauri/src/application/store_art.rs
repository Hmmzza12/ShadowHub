//! The artwork picker's Store source: the official pictures a game's own store publishes, read without a
//! sign-in.
//!
//! - **Epic:** the launcher's own catalog cache on this PC (`keyImages`: tall box art, wide box art,
//!   thumbnails, logo, icons), only addresses on Epic's image host.
//! - **GOG:** GOG's public product data (`api.gog.com/v2/games/<id>`): box art, background, Galaxy
//!   background, logo and icon, on GOG's image host.
//!
//! Each picture is offered for the kinds its shape suits. Nothing is stored until the person applies one.

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use std::{path::PathBuf, sync::Arc, time::Duration};

const EPIC_HOST: &str = "cdn1.epicgames.com";
const MAX_CATALOG: u64 = 64 * 1024 * 1024;

/// One official picture, for one kind.
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StoreImage {
    pub kind: &'static str,
    /// "Epic Games Store" or "GOG".
    pub store: &'static str,
    /// What the store calls it ("Box art", "Background", …).
    pub label: String,
    pub url: String,
    pub width: u32,
    pub height: u32,
}

#[derive(Clone)]
pub struct StoreArt {
    epic_catalog: Arc<dyn Fn() -> Option<PathBuf> + Send + Sync>,
    http: reqwest::Client,
}

impl StoreArt {
    pub fn new(
        epic_catalog: Arc<dyn Fn() -> Option<PathBuf> + Send + Sync>,
    ) -> Result<Self, String> {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .connect_timeout(Duration::from_secs(6))
            .redirect(reqwest::redirect::Policy::limited(2))
            .user_agent(concat!("SHADOW HUB/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|_| "Store art could not be set up.".to_owned())?;
        Ok(Self { epic_catalog, http })
    }

    /// Every official picture for a game's store sources (`(source type, external id)`), each for the kinds
    /// it suits. A store that cannot be read gives nothing.
    pub async fn images(&self, sources: &[(String, String)]) -> Vec<StoreImage> {
        let mut found = Vec::new();
        for (kind, external_id) in sources {
            match kind.as_str() {
                "epic" => {
                    let Some(item) = epic_catalog_item(external_id) else {
                        continue;
                    };
                    let catalog = (self.epic_catalog)();
                    let bytes = tokio::task::spawn_blocking(move || read_catalog(catalog?))
                        .await
                        .ok()
                        .flatten();
                    if let Some(bytes) = bytes {
                        found.extend(epic_images(&bytes, &item));
                    }
                }
                "gog" => {
                    let id = external_id.trim();
                    if !id.is_empty() && id.len() <= 20 && id.bytes().all(|b| b.is_ascii_digit()) {
                        found.extend(self.gog_images(id).await);
                    }
                }
                _ => {}
            }
        }
        found
    }

    async fn gog_images(&self, product: &str) -> Vec<StoreImage> {
        #[derive(Deserialize)]
        struct Link {
            href: String,
        }
        #[derive(Deserialize)]
        struct Game {
            #[serde(rename = "_links", default)]
            links: std::collections::HashMap<String, serde_json::Value>,
        }
        let url = format!("https://api.gog.com/v2/games/{product}?locale=en-US");
        let Ok(response) = self.http.get(url).send().await else {
            return Vec::new();
        };
        if !response.status().is_success() {
            return Vec::new();
        }
        let Ok(game) = response.json::<Game>().await else {
            return Vec::new();
        };
        let link = |name: &str| {
            game.links
                .get(name)
                .and_then(|value| serde_json::from_value::<Link>(value.clone()).ok())
                .map(|link| link.href)
                .filter(|href| on_gog_host(href))
        };
        let mut found = Vec::new();
        let mut offer = |kinds: &[&'static str], label: &str, url: Option<String>| {
            if let Some(url) = url {
                for kind in kinds {
                    found.push(StoreImage {
                        kind,
                        store: "GOG",
                        label: label.to_owned(),
                        url: url.clone(),
                        width: 0,
                        height: 0,
                    });
                }
            }
        };
        offer(&["cover"], "Box art", link("boxArtImage"));
        offer(&["hero", "wide"], "Background", link("backgroundImage"));
        offer(
            &["hero", "wide"],
            "Galaxy background",
            link("galaxyBackgroundImage"),
        );
        offer(&["logo"], "Logo", link("logo"));
        offer(
            &["icon", "square"],
            "Icon",
            link("squareIcon").or_else(|| link("icon")),
        );
        found
    }
}

fn on_gog_host(url: &str) -> bool {
    reqwest::Url::parse(url).is_ok_and(|url| {
        url.scheme() == "https"
            && url.host_str().is_some_and(|host| {
                host == "images.gog-statics.com"
                    || host
                        .strip_prefix("images-")
                        .and_then(|rest| rest.strip_suffix(".gog-statics.com"))
                        .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
            })
    })
}

fn read_catalog(path: PathBuf) -> Option<Vec<u8>> {
    let metadata = std::fs::symlink_metadata(&path).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_CATALOG {
        return None;
    }
    std::fs::read(path).ok()
}

/// Epic's `external_id` is `[namespace, catalogItemId, appName]`.
fn epic_catalog_item(external_id: &str) -> Option<String> {
    let parts: Vec<String> = serde_json::from_str(external_id).ok()?;
    parts.get(1).filter(|id| !id.is_empty()).cloned()
}

/// Every picture Epic's catalog cache lists for one item, for the kinds each suits by its type and shape.
pub fn epic_images(catalog: &[u8], catalog_item_id: &str) -> Vec<StoreImage> {
    #[derive(Deserialize)]
    struct Item {
        id: String,
        #[serde(default, rename = "keyImages")]
        key_images: Vec<Key>,
    }
    #[derive(Deserialize)]
    struct Key {
        #[serde(rename = "type")]
        kind: String,
        url: String,
        #[serde(default)]
        width: u32,
        #[serde(default)]
        height: u32,
    }
    let clean: Vec<u8> = catalog
        .iter()
        .copied()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    let Ok(decoded) = base64::engine::general_purpose::STANDARD.decode(clean) else {
        return Vec::new();
    };
    let Ok(items) = serde_json::from_slice::<Vec<Item>>(&decoded) else {
        return Vec::new();
    };
    let Some(item) = items.into_iter().find(|item| item.id == catalog_item_id) else {
        return Vec::new();
    };
    let mut found: Vec<StoreImage> = Vec::new();
    for key in item.key_images {
        let on_epics_host = reqwest::Url::parse(&key.url)
            .is_ok_and(|url| url.scheme() == "https" && url.host_str() == Some(EPIC_HOST));
        if !on_epics_host {
            continue;
        }
        let (label, kinds): (&str, &[&'static str]) = match key.kind.as_str() {
            "DieselGameBoxTall" | "OfferImageTall" | "DieselStoreFrontTall" => {
                ("Box art", &["cover"])
            }
            "DieselGameBox" | "OfferImageWide" | "DieselStoreFrontWide" => {
                ("Wide box art", &["hero", "wide"])
            }
            "DieselGameBoxLogo" => ("Logo", &["logo"]),
            "AndroidIcon" | "Featured" => ("Icon", &["icon", "square"]),
            "Thumbnail" if key.height > key.width => ("Thumbnail", &["cover"]),
            "Thumbnail" if key.width > 0 && key.width == key.height => {
                ("Thumbnail", &["icon", "square"])
            }
            _ => continue,
        };
        for kind in kinds {
            let image = StoreImage {
                kind,
                store: "Epic Games Store",
                label: label.to_owned(),
                url: key.url.clone(),
                width: key.width,
                height: key.height,
            };
            if !found
                .iter()
                .any(|known| known.kind == *kind && known.url == image.url)
            {
                found.push(image);
            }
        }
    }
    found
}

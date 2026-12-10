//! Art for games no store manages (D81): a game added by hand or found by a folder scan has no store
//! to supply its pictures, so it showed a title tile. Its title is looked up on Steam's public store,
//! by name, in the PC's Windows region and with no key, and when exactly one game by that name is
//! there its cover, background, logo and icon are fetched. Nothing is guessed: a title that matches no
//! game exactly keeps its title tile.
//!
//! Only kinds with no selected art are filled, so anything the person picked (or any other provider
//! supplied) is never replaced. A game is looked up once and again after a week if art is still
//! missing, and every game that has none is looked at once after this arrives. Paused while a game runs.

use crate::{
    application::store_service::{FeedItem, StoreFeed},
    infrastructure::artwork::ArtworkCache,
};
use async_trait::async_trait;
use sqlx::SqlitePool;
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};
use tokio::sync::Notify;
use unicode_normalization::UnicodeNormalization;

const KINDS: [&str; 4] = ["cover", "hero", "logo", "icon"];
/// The provider the pictures are recorded under (the same Steam store pictures the launcher art uses).
const PROVIDER: &str = "steam-store";
/// Where a look-up is recorded, so that it is not repeated for a week.
const ATTEMPT: &str = "steam-title";
const RETRY_MS: i64 = 7 * 24 * 3_600_000;
/// Games looked up in one pass.
const BATCH: i64 = 12;

/// Fetches a picture into the cache. The cache's own download in the app; the tests' own pictures there.
#[async_trait]
pub trait PictureFetcher: Send + Sync {
    /// The picture's path in the cache.
    async fn fetch(&self, url: &str) -> Result<String, String>;
}

#[async_trait]
impl PictureFetcher for ArtworkCache {
    async fn fetch(&self, url: &str) -> Result<String, String> {
        self.download(url).await
    }
}

/// Words that only say which edition of a game it is; two titles that differ in nothing else are the same game.
const EDITIONS: [&str; 19] = [
    "digital deluxe edition",
    "game of the year edition",
    "game of the year",
    "goty edition",
    "goty",
    "definitive edition",
    "complete edition",
    "deluxe edition",
    "ultimate edition",
    "enhanced edition",
    "special edition",
    "gold edition",
    "legendary edition",
    "anniversary edition",
    "collectors edition",
    "premium edition",
    "standard edition",
    "remastered",
    "directors cut",
];

/// The title as a person typed a folder or a game: no brackets, no version, no dots standing for spaces.
pub fn search_term(title: &str) -> String {
    let characters: Vec<char> = title.chars().collect();
    let mut depth = 0u32;
    let mut plain = String::new();
    for (index, &character) in characters.iter().enumerate() {
        match character {
            '(' | '[' | '{' => depth += 1,
            ')' | ']' | '}' => depth = depth.saturating_sub(1),
            _ if depth > 0 => {}
            // A dot between two digits is part of a version (v1.02); any other dot or underscore is a space.
            '.' if index > 0
                && characters[index - 1].is_ascii_digit()
                && characters.get(index + 1).is_some_and(char::is_ascii_digit) =>
            {
                plain.push('.')
            }
            '_' | '.' => plain.push(' '),
            '™' | '®' | '©' => {}
            other => plain.push(other),
        }
    }
    let mut words: Vec<&str> = Vec::new();
    let mut after_build = false;
    for word in plain.split_whitespace() {
        let lower = word.to_lowercase();
        // "build 1234": the number goes with the word.
        if after_build && lower.chars().all(|c| c.is_ascii_digit()) {
            after_build = false;
            continue;
        }
        after_build = lower == "build";
        // v1.02, 1.0.3: which version a copy is, not what the game is called.
        let version = lower.strip_prefix('v').unwrap_or(&lower);
        let dotted = version.contains('.')
            && version.starts_with(|c: char| c.is_ascii_digit())
            && version.chars().all(|c| c.is_ascii_digit() || c == '.');
        if after_build
            || dotted
            || matches!(
                lower.as_str(),
                "gog" | "drm-free" | "drmfree" | "win64" | "x64"
            )
        {
            continue;
        }
        words.push(word);
    }
    words.join(" ")
}

/// What a title says, with case, accents, ™ ® ©, punctuation, spacing, a leading "the" and a trailing
/// edition word left out.
pub fn comparable(title: &str) -> String {
    // The marks first: normalising would turn ™ into the letters "TM".
    let mut text: String = title
        .replace(['™', '®', '©'], "")
        .nfkd()
        .filter(|c| !('\u{300}'..='\u{36f}').contains(c))
        .collect::<String>()
        .to_lowercase()
        .replace('&', " and ");
    text = text
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    loop {
        let before = text.len();
        for edition in EDITIONS {
            if let Some(shorter) = text.strip_suffix(edition) {
                text = shorter.trim_end().to_owned();
            }
        }
        if text.len() == before {
            break;
        }
    }
    let text = text.strip_prefix("the ").unwrap_or(&text);
    text.chars().filter(|c| !c.is_whitespace()).collect()
}

/// The one game on Steam's search page that has this title, or none. A title that merely contains the
/// game's name (a sequel, an add-on, a soundtrack) is not it.
pub fn best_match<'a>(title: &str, found: &'a [FeedItem]) -> Option<&'a FeedItem> {
    let wanted = comparable(&search_term(title));
    if wanted.is_empty() {
        return None;
    }
    found
        .iter()
        .filter(|item| item.store == "steam")
        .find(|item| comparable(&item.title) == wanted)
}

#[derive(Clone)]
pub struct TitleArtService {
    pool: SqlitePool,
    feed: Arc<dyn StoreFeed>,
    fetcher: Arc<dyn PictureFetcher>,
    clock: Arc<dyn Fn() -> i64 + Send + Sync>,
    wake: Arc<Notify>,
}

impl TitleArtService {
    pub fn new(
        pool: SqlitePool,
        feed: Arc<dyn StoreFeed>,
        fetcher: Arc<dyn PictureFetcher>,
        clock: Arc<dyn Fn() -> i64 + Send + Sync>,
    ) -> Self {
        Self {
            pool,
            feed,
            fetcher,
            clock,
            wake: Arc::new(Notify::new()),
        }
    }

    /// A game was just added: look it up now instead of at the next pass.
    pub fn wake(&self) {
        self.wake.notify_one();
    }

    /// Games added by hand or by a folder scan (no store has them) that lack some art and were not looked
    /// up lately: (game id, title).
    pub async fn pending(&self) -> Result<Vec<(String, String)>, String> {
        let since = (self.clock)() - RETRY_MS;
        sqlx::query_as(
            "SELECT g.id, g.title FROM games g \
             WHERE EXISTS (SELECT 1 FROM game_sources gs JOIN source_instances si ON si.id=gs.source_instance_id \
                           WHERE gs.game_id=g.id AND si.source_type_id IN ('manual','folder')) \
               AND NOT EXISTS (SELECT 1 FROM game_sources gs JOIN source_instances si ON si.id=gs.source_instance_id \
                               WHERE gs.game_id=g.id AND si.source_type_id NOT IN ('manual','folder')) \
               AND (SELECT COUNT(DISTINCT a.kind) FROM artwork_assets a WHERE a.game_id=g.id AND a.selected=1 \
                    AND a.kind IN ('cover','hero','logo','icon')) < 4 \
               AND NOT EXISTS (SELECT 1 FROM artwork_attempts t WHERE t.game_id=g.id AND t.provider_id=?1 AND t.attempted_at > ?2) \
             ORDER BY g.created_at DESC, g.id LIMIT ?3",
        )
        .bind(ATTEMPT)
        .bind(since)
        .bind(BATCH)
        .fetch_all(&self.pool)
        .await
        .map_err(|_| "Games missing art could not be read.".to_owned())
    }

    /// Looks one game up and fills the kinds it lacks. Returns how many kinds were filled. A look-up
    /// that could not be made (Steam unreachable) is not recorded, so it is made again at the next pass.
    pub async fn fill(&self, game_id: &str, title: &str) -> Result<usize, String> {
        let term = search_term(title);
        let mut filled = 0;
        if !term.is_empty() {
            let Ok(found) = self.feed.search(&term).await else {
                return Ok(0);
            };
            if let Some(item) = best_match(title, &found) {
                let app_id = item.external_id.clone();
                let Ok(all) = self.feed.assets(std::slice::from_ref(&app_id)).await else {
                    return Ok(0);
                };
                let own = all.get(&app_id).cloned().unwrap_or_default();
                let wanted = [
                    ("cover", own.portrait),
                    ("hero", own.hero),
                    ("logo", own.logo),
                    ("icon", own.icon),
                ];
                for (kind, url) in wanted {
                    let Some(url) = url else { continue };
                    if self.taken(game_id, kind).await? {
                        continue;
                    }
                    let Ok(relative) = self.fetcher.fetch(&url).await else {
                        continue;
                    };
                    if self.select(game_id, kind, &url, &relative).await? {
                        filled += 1;
                    }
                }
            }
        }
        sqlx::query(
            "INSERT INTO artwork_attempts(game_id,provider_id,attempted_at) VALUES(?,?,?) \
             ON CONFLICT(game_id,provider_id) DO UPDATE SET attempted_at=excluded.attempted_at",
        )
        .bind(game_id)
        .bind(ATTEMPT)
        .bind((self.clock)())
        .execute(&self.pool)
        .await
        .map_err(|_| "Artwork progress could not be saved.")?;
        Ok(filled)
    }

    async fn taken(&self, game_id: &str, kind: &str) -> Result<bool, String> {
        sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM artwork_assets WHERE game_id=? AND kind=? AND selected=1)",
        )
        .bind(game_id)
        .bind(kind)
        .fetch_one(&self.pool)
        .await
        .map_err(|_| "Artwork could not be read.".to_owned())
    }

    /// Adds the picture and selects it only if nothing is selected for that kind by now.
    async fn select(
        &self,
        game_id: &str,
        kind: &str,
        url: &str,
        relative: &str,
    ) -> Result<bool, String> {
        debug_assert!(KINDS.contains(&kind));
        let db = |_| "Artwork could not be saved.".to_owned();
        let mut tx = self.pool.begin().await.map_err(db)?;
        if self.taken_in(&mut tx, game_id, kind).await? {
            return Ok(false);
        }
        sqlx::query(
            "INSERT INTO artwork_assets(id,game_id,provider_id,kind,source_url,relative_path,attribution,selected,manual,updated_at) \
             VALUES(?,?,?,?,?,?,'Steam store',1,0,?) \
             ON CONFLICT(game_id,provider_id,kind,source_url) DO UPDATE SET relative_path=excluded.relative_path,selected=1,updated_at=excluded.updated_at",
        )
        .bind(uuid::Uuid::new_v4().to_string())
        .bind(game_id)
        .bind(PROVIDER)
        .bind(kind)
        .bind(url)
        .bind(relative)
        .bind((self.clock)())
        .execute(&mut *tx)
        .await
        .map_err(db)?;
        sqlx::query(
            "UPDATE library_meta SET library_revision=library_revision+1 WHERE singleton=1",
        )
        .execute(&mut *tx)
        .await
        .map_err(db)?;
        tx.commit().await.map_err(db)?;
        Ok(true)
    }

    async fn taken_in(
        &self,
        tx: &mut sqlx::SqliteConnection,
        game_id: &str,
        kind: &str,
    ) -> Result<bool, String> {
        sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM artwork_assets WHERE game_id=? AND kind=? AND selected=1)",
        )
        .bind(game_id)
        .bind(kind)
        .fetch_one(tx)
        .await
        .map_err(|_| "Artwork could not be read.".to_owned())
    }

    /// One pass over the games that are pending; returns the kinds filled. Skipped while a game runs.
    pub async fn run_once(&self, playing: bool) -> Result<usize, String> {
        if playing {
            return Ok(0);
        }
        let mut filled = 0;
        for (game, title) in self.pending().await? {
            filled += self.fill(&game, &title).await?;
            tokio::task::yield_now().await;
        }
        if filled > 0 {
            crate::events::notify("artwork");
        }
        Ok(filled)
    }

    /// The background worker: a pass shortly after start (this is when games that already have no art are
    /// looked up, once), then at the next wake or every 30 s for games a scan has added.
    pub async fn run(
        self,
        launches: crate::application::launch_service::LaunchService,
        stopping: Arc<AtomicBool>,
    ) {
        tokio::time::sleep(Duration::from_secs(6)).await;
        while !stopping.load(Ordering::Acquire) {
            let playing = launches
                .statuses()
                .await
                .iter()
                .any(|status| status.state == "running");
            if let Err(error) = self.run_once(playing).await {
                tracing::warn!(event = "title_art_pass_failed", message = %error, "Title art pass skipped");
            }
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(30)) => {}
                _ = self.wake.notified() => {}
            }
        }
    }
}

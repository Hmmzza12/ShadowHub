//! Art for games no store manages (D81, D95): a game added by hand or found by a folder scan has no store
//! to supply its pictures, so it showed a title tile. Its title is looked up on Steam's public store,
//! by name, in the PC's Windows region and with no key. Each of the top results is scored by how alike its
//! title is (case, accents, punctuation, trademark marks, roman and arabic numerals, "Demo", edition words and
//! a subtitle on one side only do not count against it), and when one game is clearly the one its cover,
//! background, logo and icon are fetched. Nothing is guessed: when no result is confidently the game, the
//! title tile stays and the best four results are kept (`art_matches`) for the person to choose from.
//!
//! Only kinds with no selected art are filled, so anything the person picked (or any other provider
//! supplied) is never replaced. A game is looked up once and again after a week if art is still
//! missing, and every game that has none is looked at once after this arrives. Paused while a game runs.

use crate::{
    application::store_service::{FeedItem, StoreFeed},
    infrastructure::artwork::ArtworkCache,
};
use async_trait::async_trait;
use serde::Serialize;
use sqlx::SqlitePool;
use std::{
    collections::HashSet,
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
/// Where a look-up is recorded, so that it is not repeated for a week. D95 changed how titles are matched
/// (they are scored, no longer compared exactly), so games the old way had looked up are looked up again once.
const ATTEMPT: &str = "steam-title-2";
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

/// Words that mean "this is a copy of the game, not another game", wherever they stand.
const NOISE: [&str; 4] = ["demo", "playtest", "beta", "trial"];
/// Roman numerals that stand for a number in a title ("Final Fantasy VII" is "Final Fantasy 7").
const ROMAN: [(&str, u32); 14] = [
    ("ii", 2),
    ("iii", 3),
    ("iv", 4),
    ("v", 5),
    ("vi", 6),
    ("vii", 7),
    ("viii", 8),
    ("ix", 9),
    ("x", 10),
    ("xi", 11),
    ("xii", 12),
    ("xiii", 13),
    ("xiv", 14),
    ("xv", 15),
];
/// A score from this up is the same game (an exact match, or the same title with a subtitle on one side).
const SURE: f64 = 0.9;
/// A better leader than the next different game by at least this much is a confident match.
const MARGIN: f64 = 0.05;
/// The candidates kept for the person, and the least a result must resemble the title to be one.
const KEPT: usize = 4;
const LEAST: f64 = 0.25;

/// What a title says: its words in lower case, without accents, ™ ® ©, punctuation, a leading "the", a
/// trailing edition phrase, "demo" and its kind, and with roman numerals as numbers (never the first word:
/// "V Rising" is not "5 Rising").
fn words(title: &str) -> Vec<String> {
    // The marks first: normalising would turn ™ into the letters "TM".
    let text: String = title
        .replace(['™', '®', '©', '\'', '’'], "")
        .nfkd()
        .filter(|c| !('\u{300}'..='\u{36f}').contains(c))
        .collect::<String>()
        .to_lowercase()
        .replace('&', " and ");
    let mut list: Vec<String> = text
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .map(str::to_owned)
        .collect();
    loop {
        let before = list.len();
        for edition in EDITIONS {
            let phrase: Vec<&str> = edition.split(' ').collect();
            if list.len() > phrase.len()
                && list[list.len() - phrase.len()..]
                    .iter()
                    .map(String::as_str)
                    .eq(phrase.iter().copied())
            {
                list.truncate(list.len() - phrase.len());
            }
        }
        if list.len() == before {
            break;
        }
    }
    let plain: Vec<String> = list
        .iter()
        .filter(|word| !NOISE.contains(&word.as_str()))
        .cloned()
        .collect();
    if !plain.is_empty() {
        list = plain;
    }
    if list.len() > 1 && list[0] == "the" {
        list.remove(0);
    }
    for word in list.iter_mut().skip(1) {
        if let Some((_, number)) = ROMAN.iter().find(|(roman, _)| roman == word) {
            *word = number.to_string();
        }
    }
    list
}

/// Whether a title says it is a demo or a test copy.
fn is_demo(title: &str) -> bool {
    title
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .any(|word| NOISE.contains(&word))
}

/// The part of a title before its subtitle ("Hollow Tide: Ember Saga" is "Hollow Tide"), and whether it had one.
fn main_part(title: &str) -> (&str, bool) {
    for mark in [": ", " - ", " – ", " — "] {
        if let Some((main, _)) = title.split_once(mark) {
            return (main, true);
        }
    }
    (title, false)
}

/// How alike a title found on Steam is to the one that was looked up, from 0 to 1. 1 is the same game
/// (whatever case, punctuation, numeral style, demo or edition word it was written with), 0.9 the same title
/// with a subtitle on one side only; anything else is the share of its words the two have in common and stays
/// below 0.9, so a sequel, an add-on or a soundtrack is never taken for the game.
pub fn similarity(wanted: &str, found: &str) -> f64 {
    let (a, b) = (words(wanted), words(found));
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    if a.concat() == b.concat() {
        return 1.0;
    }
    let ((main_a, sub_a), (main_b, sub_b)) = (main_part(wanted), main_part(found));
    if sub_a != sub_b {
        let (ma, mb) = (words(main_a).concat(), words(main_b).concat());
        if ma == mb && (ma.len() >= 6 || words(main_a).len() > 1) {
            return SURE;
        }
    }
    let (sa, sb): (HashSet<&String>, HashSet<&String>) = (a.iter().collect(), b.iter().collect());
    let shared = sa.intersection(&sb).count() as f64;
    (2.0 * shared / (sa.len() + sb.len()) as f64).min(SURE - 0.01)
}

/// A Steam result and how alike its title is.
#[derive(Clone, Debug)]
pub struct Scored {
    pub item: FeedItem,
    pub score: f64,
}

/// The game results of Steam's search page, scored against the title, best first (Steam's own order breaks a tie).
pub fn rank_results(title: &str, found: &[FeedItem]) -> Vec<Scored> {
    let wanted = search_term(title);
    let mut scored: Vec<Scored> = found
        .iter()
        .filter(|item| item.store == "steam")
        .take(10)
        .map(|item| Scored {
            score: similarity(&wanted, &item.title),
            item: item.clone(),
        })
        .collect();
    scored.sort_by(|a, b| b.score.total_cmp(&a.score));
    scored
}

/// The index of the one result that is confidently the game, or none. Several copies of one game (the game,
/// its demo, an edition) are one game, and the copy of the kind the title asked for is the one; a different
/// game that is nearly as alike, or two copies that cannot be told apart, make it no sure thing.
pub fn confident(title: &str, scored: &[Scored]) -> Option<usize> {
    let top = scored.first()?;
    if top.score < SURE {
        return None;
    }
    let key = words(&top.item.title);
    let family: Vec<usize> = (0..scored.len())
        .filter(|&i| scored[i].score >= top.score - 1e-9 && words(&scored[i].item.title) == key)
        .collect();
    let rival = scored.iter().enumerate().any(|(i, other)| {
        !family.contains(&i) && other.score >= SURE && other.score > top.score - MARGIN
    });
    if rival {
        return None;
    }
    let wanted_demo = is_demo(title);
    let same_kind: Vec<usize> = family
        .iter()
        .copied()
        .filter(|&i| is_demo(&scored[i].item.title) == wanted_demo)
        .collect();
    match same_kind.as_slice() {
        [] => family.first().copied(),
        [one] => Some(*one),
        [first, rest @ ..] => {
            let name = scored[*first].item.title.to_lowercase();
            // The same name twice (two apps called alike) cannot be told apart.
            (!rest
                .iter()
                .any(|&i| scored[i].item.title.to_lowercase() == name))
            .then_some(*first)
        }
    }
}

/// A game on Steam the title may be, for the person to choose from.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    pub app_id: String,
    pub title: String,
    /// How alike its title is to the game's, 0 to 1.
    pub score: f64,
    /// A small picture of it on Steam's own picture host.
    pub image: Option<String>,
    /// Its pictures are the ones the game has.
    pub linked: bool,
}

/// What is known of a game's match: the one its pictures came from, and the others that were close.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtMatch {
    pub linked: Option<Candidate>,
    pub candidates: Vec<Candidate>,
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
    /// Whether the person said this game is not to be matched on its own.
    pub async fn skipped(&self, game_id: &str) -> Result<bool, String> {
        let found: Option<i64> =
            sqlx::query_scalar("SELECT 1 FROM art_match_skips WHERE game_id=?")
                .bind(game_id)
                .fetch_optional(&self.pool)
                .await
                .map_err(|_| "The setting could not be read.".to_owned())?;
        Ok(found.is_some())
    }

    /// "Don't match this game": it is left out of automatic matching (what it has is kept), or put back.
    pub async fn set_skipped(&self, game_id: &str, skip: bool) -> Result<(), String> {
        let failed = |_| "The setting could not be saved.".to_owned();
        if skip {
            sqlx::query(
                "INSERT INTO art_match_skips (game_id,created_at) VALUES (?,?) ON CONFLICT(game_id) DO NOTHING",
            )
            .bind(game_id)
            .bind((self.clock)())
            .execute(&self.pool)
            .await
            .map_err(failed)?;
        } else {
            sqlx::query("DELETE FROM art_match_skips WHERE game_id=?")
                .bind(game_id)
                .execute(&self.pool)
                .await
                .map_err(failed)?;
            // Looked up again on the next round.
            sqlx::query("DELETE FROM artwork_attempts WHERE game_id=? AND provider_id=?")
                .bind(game_id)
                .bind(ATTEMPT)
                .execute(&self.pool)
                .await
                .map_err(failed)?;
        }
        Ok(())
    }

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
               AND NOT EXISTS (SELECT 1 FROM art_match_skips s WHERE s.game_id=g.id) \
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
    /// that could not be made (Steam unreachable) is not recorded, so it is made again at the next pass. When the
    /// person chose which game it is, only that game's pictures are looked at again.
    pub async fn fill(&self, game_id: &str, title: &str) -> Result<usize, String> {
        let mut filled = 0;
        if let Some(app) = self.chosen_app(game_id).await? {
            let Ok(count) = self.apply(game_id, &app).await else {
                return Ok(0);
            };
            filled = count;
        } else {
            let term = search_term(title);
            if !term.is_empty() {
                let Some(scored) = self.look_up(title, &term).await else {
                    return Ok(0);
                };
                let winner = confident(title, &scored);
                if let Some(index) = winner {
                    let Ok(count) = self.apply(game_id, &scored[index].item.external_id).await
                    else {
                        return Ok(0);
                    };
                    filled = count;
                }
                self.remember(game_id, &scored, winner).await?;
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

    /// The scored results for a title: Steam's search for it as typed, and when that finds no confident game,
    /// for its words alone (no "Demo", no edition, numerals as numbers) as well. None when Steam is unreachable.
    async fn look_up(&self, title: &str, term: &str) -> Option<Vec<Scored>> {
        let mut found = self.feed.search(term).await.ok()?;
        let mut scored = rank_results(title, &found);
        let plain = words(term).join(" ");
        if confident(title, &scored).is_none()
            && !plain.is_empty()
            && !plain.eq_ignore_ascii_case(term)
        {
            if let Ok(more) = self.feed.search(&plain).await {
                for item in more {
                    if !found
                        .iter()
                        .any(|known| known.external_id == item.external_id)
                    {
                        found.push(item);
                    }
                }
                scored = rank_results(title, &found);
            }
        }
        Some(scored)
    }

    /// Fetches the pictures of one Steam game for the kinds the game lacks. Err when Steam cannot be reached.
    async fn apply(&self, game_id: &str, app_id: &str) -> Result<usize, ()> {
        let all = self
            .feed
            .assets(&[app_id.to_owned()])
            .await
            .map_err(|_| ())?;
        let own = all.get(app_id).cloned().unwrap_or_default();
        let wanted = [
            ("cover", own.portrait),
            ("hero", own.hero),
            ("logo", own.logo),
            ("icon", own.icon),
        ];
        let mut filled = 0;
        for (kind, url) in wanted {
            let Some(url) = url else { continue };
            if self.taken(game_id, kind).await.map_err(|_| ())? {
                continue;
            }
            let Ok(relative) = self.fetcher.fetch(&url).await else {
                continue;
            };
            if self
                .select(game_id, kind, &url, &relative)
                .await
                .map_err(|_| ())?
            {
                filled += 1;
            }
        }
        Ok(filled)
    }

    /// Keeps the best results of a look-up (and which one the pictures came from) in place of the last ones,
    /// except a match the person chose.
    async fn remember(
        &self,
        game_id: &str,
        scored: &[Scored],
        linked: Option<usize>,
    ) -> Result<(), String> {
        let db = |_| "The store match could not be saved.".to_owned();
        let mut tx = self.pool.begin().await.map_err(db)?;
        sqlx::query("DELETE FROM art_matches WHERE game_id=? AND chosen=0")
            .bind(game_id)
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        for (rank, entry) in scored
            .iter()
            .enumerate()
            .filter(|(_, entry)| entry.score >= LEAST)
            .take(KEPT)
        {
            sqlx::query(
                "INSERT INTO art_matches(game_id,store_app_id,rank,title,score,image_url,linked,chosen,updated_at) \
                 VALUES(?,?,?,?,?,?,?,0,?) ON CONFLICT(game_id,store_app_id) DO NOTHING",
            )
            .bind(game_id)
            .bind(&entry.item.external_id)
            .bind(rank as i64)
            .bind(entry.item.title.chars().take(400).collect::<String>())
            .bind(entry.score.clamp(0.0, 1.0))
            .bind(entry.item.header.clone())
            .bind(i64::from(linked == Some(rank)))
            .bind((self.clock)())
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        }
        tx.commit().await.map_err(db)?;
        Ok(())
    }

    /// The Steam game the person chose for this game, if they did.
    async fn chosen_app(&self, game_id: &str) -> Result<Option<String>, String> {
        sqlx::query_scalar(
            "SELECT store_app_id FROM art_matches WHERE game_id=? AND chosen=1 AND linked=1",
        )
        .bind(game_id)
        .fetch_optional(&self.pool)
        .await
        .map_err(|_| "The store match could not be read.".to_owned())
    }

    /// What is known of the game's match: the one its pictures came from, and the other candidates.
    pub async fn candidates(&self, game_id: &str) -> Result<ArtMatch, String> {
        let rows: Vec<(String, String, f64, Option<String>, i64)> = sqlx::query_as(
            "SELECT store_app_id,title,score,image_url,linked FROM art_matches WHERE game_id=? ORDER BY linked DESC, rank, score DESC",
        )
        .bind(game_id)
        .fetch_all(&self.pool)
        .await
        .map_err(|_| "The store match could not be read.".to_owned())?;
        let mut linked = None;
        let mut candidates = Vec::new();
        for (app_id, title, score, image, is_linked) in rows {
            let candidate = Candidate {
                app_id,
                title,
                score,
                image,
                linked: is_linked == 1,
            };
            if candidate.linked {
                linked = Some(candidate);
            } else {
                candidates.push(candidate);
            }
        }
        Ok(ArtMatch { linked, candidates })
    }

    /// Searches Steam's store by name, as the person typed it: the games it lists, scored against the words typed.
    pub async fn search(&self, term: &str) -> Result<Vec<Candidate>, String> {
        let term = term.trim();
        if term.is_empty() {
            return Ok(Vec::new());
        }
        let found = self.feed.search(term).await?;
        Ok(found
            .iter()
            .filter(|item| item.store == "steam")
            .take(12)
            .map(|item| Candidate {
                app_id: item.external_id.clone(),
                title: item.title.clone(),
                score: similarity(term, &item.title),
                image: item.header.clone(),
                linked: false,
            })
            .collect())
    }

    /// The person chose which Steam game this is: its pictures replace the ones an earlier match put there
    /// (never ones the person picked), and the game is not matched again on its own. Returns how many kinds
    /// were filled.
    pub async fn link(
        &self,
        game_id: &str,
        app_id: &str,
        title: &str,
        image: Option<&str>,
    ) -> Result<usize, String> {
        let all = self.feed.assets(&[app_id.to_owned()]).await?;
        let own = all.get(app_id).cloned().unwrap_or_default();
        if own.portrait.is_none() && own.hero.is_none() && own.logo.is_none() && own.icon.is_none()
        {
            return Err("Steam has no pictures for that game.".into());
        }
        let db = |_| "The store match could not be saved.".to_owned();
        let mut tx = self.pool.begin().await.map_err(db)?;
        sqlx::query("UPDATE art_matches SET linked=0 WHERE game_id=?")
            .bind(game_id)
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        let known: Option<f64> =
            sqlx::query_scalar("SELECT score FROM art_matches WHERE game_id=? AND store_app_id=?")
                .bind(game_id)
                .bind(app_id)
                .fetch_optional(&mut *tx)
                .await
                .map_err(db)?;
        let rank: i64 = sqlx::query_scalar(
            "SELECT COALESCE((SELECT rank FROM art_matches WHERE game_id=? AND store_app_id=?), \
                             (SELECT COALESCE(MAX(rank)+1,0) FROM art_matches WHERE game_id=?))",
        )
        .bind(game_id)
        .bind(app_id)
        .bind(game_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(db)?;
        sqlx::query(
            "INSERT INTO art_matches(game_id,store_app_id,rank,title,score,image_url,linked,chosen,updated_at) \
             VALUES(?,?,?,?,?,?,1,1,?) \
             ON CONFLICT(game_id,store_app_id) DO UPDATE SET linked=1,chosen=1,updated_at=excluded.updated_at",
        )
        .bind(game_id)
        .bind(app_id)
        .bind(rank)
        .bind(title.chars().take(400).collect::<String>())
        .bind(known.unwrap_or(0.0))
        .bind(image.map(str::to_owned))
        .bind((self.clock)())
        .execute(&mut *tx)
        .await
        .map_err(db)?;
        // The pictures an earlier match put there make room; the person's own stay.
        sqlx::query(
            "UPDATE artwork_assets SET selected=0 WHERE game_id=? AND selected=1 AND manual=0 AND provider_id=?",
        )
        .bind(game_id)
        .bind(PROVIDER)
        .execute(&mut *tx)
        .await
        .map_err(db)?;
        sqlx::query(
            "INSERT INTO artwork_attempts(game_id,provider_id,attempted_at) VALUES(?,?,?) \
             ON CONFLICT(game_id,provider_id) DO UPDATE SET attempted_at=excluded.attempted_at",
        )
        .bind(game_id)
        .bind(ATTEMPT)
        .bind((self.clock)())
        .execute(&mut *tx)
        .await
        .map_err(db)?;
        tx.commit().await.map_err(db)?;
        self.apply(game_id, app_id)
            .await
            .map_err(|_| "Steam could not be reached.".to_owned())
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

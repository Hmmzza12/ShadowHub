//! Art for games no store manages (D81, D95): a game added by hand or found by a folder scan has no store
//! to supply its pictures, so it showed a title tile. Its title is looked up on Steam's public store,
//! by name, in the PC's Windows region and with no key. Each of the top results is scored by how alike its
//! title is (case, accents, punctuation, trademark marks, roman and arabic numerals, "Demo", edition words and
//! a subtitle on one side only do not count against it), and when one game is clearly the one its cover,
//! background, logo and icon are fetched. Nothing is guessed: when no result is confidently the game, the
//! title tile stays and the best four results are kept (`art_matches`) for the person to choose from.
//!
//! Since the store match is used everywhere (description, news, players, achievements), every game that is not from
//! Steam is looked up, Epic and GOG games too, and only an exactly equal title is matched on its own; anything
//! less is asked on the game's page. What was decided is one row in `store_match_states`.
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
    collections::{HashMap, HashSet},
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
/// A game nothing on Steam resembled is looked up again after this long (it may come out there).
const NOTHING_AGAIN_MS: i64 = 30 * 24 * 3_600_000;
/// Games looked up in one pass.
const BATCH: i64 = 12;
/// Between two games, and after Steam could not be reached: Steam is asked gently.
const PACE: Duration = Duration::from_secs(4);
const BACK_OFF: Duration = Duration::from_secs(5 * 60);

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

/// The release year of a Steam game, when its store page says one.
#[async_trait]
pub trait ReleaseYears: Send + Sync {
    async fn year(&self, app_id: &str) -> Result<Option<i32>, String>;
}

/// The title as a person typed a folder or a game: no brackets, no version, no dots standing for spaces, no ".exe".
pub fn search_term(title: &str) -> String {
    let title = title.trim();
    let title = match title.len().checked_sub(4) {
        Some(at) if title.is_char_boundary(at) && title[at..].eq_ignore_ascii_case(".exe") => {
            &title[..at]
        }
        _ => title,
    };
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

/// Words that make another game of it, not an edition of the same one.
fn is_remaster(title: &str) -> bool {
    title
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .any(|word| matches!(word, "remastered" | "remaster" | "remake"))
}

/// The result that can be matched without asking: its title is exactly the game's (case, marks, numerals and edition
/// words aside), it is the only such game, and it is a remaster only when the title says so.
pub fn certain(title: &str, scored: &[Scored]) -> Option<usize> {
    let wanted = is_remaster(title);
    let alike: Vec<usize> = (0..scored.len())
        .filter(|&i| is_remaster(&scored[i].item.title) == wanted)
        .collect();
    let list: Vec<Scored> = alike.iter().map(|&i| scored[i].clone()).collect();
    let index = confident(title, &list)?;
    (list[index].score >= 1.0 - 1e-9).then(|| alike[index])
}

/// Things sold beside a game: never what a game is asked to be.
const EXTRAS: [&str; 20] = [
    "soundtrack",
    "ost",
    "artbook",
    "costume",
    "costumes",
    "pack",
    "bundle",
    "dlc",
    "skin",
    "season",
    "pass",
    "weapon",
    "kit",
    "upgrade",
    "expansion",
    "wallpaper",
    "wallpapers",
    "supporter",
    "demo",
    "playtest",
];

/// The result worth asking about ("Is this … ?"): more than half alike, not something sold beside the game, and not
/// another number of the series. None when nothing is close enough to ask.
pub fn suggestion(title: &str, scored: &[Scored]) -> Option<usize> {
    let plain = |text: &str| -> Vec<String> {
        text.to_lowercase()
            .split(|c: char| !c.is_alphanumeric())
            .map(str::to_owned)
            .collect()
    };
    let numbers = |text: &str| -> Vec<String> {
        words(text)
            .into_iter()
            .filter(|word| word.chars().all(|c| c.is_ascii_digit()))
            .collect()
    };
    let (asked, wanted) = (plain(title), numbers(&search_term(title)));
    scored.iter().position(|entry| {
        let found = numbers(&entry.item.title);
        entry.score > 0.5
            && (found.is_empty() || found == wanted)
            && !plain(&entry.item.title)
                .iter()
                .any(|word| EXTRAS.contains(&word.as_str()) && !asked.contains(word))
    })
}

/// "HorizonZeroDawn" as words, when a title is one word written together.
fn spaced(term: &str) -> Option<String> {
    if term.contains(' ') {
        return None;
    }
    let mut out = String::new();
    let mut last = ' ';
    for c in term.chars() {
        if (c.is_uppercase() && last.is_lowercase()) || (c.is_ascii_digit() && last.is_alphabetic())
        {
            out.push(' ');
        }
        out.push(c);
        last = c;
    }
    out.contains(' ').then_some(out)
}

/// The release year a title carries: in brackets ("Hades (2020)"), or at its end ("Resident Evil 2 2019"), then with
/// the title without it. A year that is the whole title, or part of a name, is not one.
fn year_in(title: &str) -> (Option<String>, Option<i32>) {
    let year = |text: &str| -> Option<i32> {
        (text.len() == 4)
            .then(|| text.parse::<i32>().ok())
            .flatten()
            .filter(|y| (1980..=2035).contains(y))
    };
    let mut rest = title;
    while let Some(open) = rest.find(['(', '[']) {
        let inner = &rest[open + 1..];
        let Some(close) = inner.find([')', ']']) else {
            break;
        };
        if let Some(found) = year(inner[..close].trim()) {
            return (None, Some(found));
        }
        rest = &inner[close + 1..];
    }
    let term = search_term(title);
    if let Some((main, last)) = term.rsplit_once(' ') {
        if let Some(found) = year(last) {
            return (Some(main.to_owned()), Some(found));
        }
    }
    (None, None)
}

/// What a look-up came to.
struct Decision {
    scored: Vec<Scored>,
    /// Matched on its own, or else the one to ask about.
    linked: Option<usize>,
    suggested: Option<usize>,
    years: HashMap<String, i32>,
}

/// How a game stands with Steam's store.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreMatch {
    /// "steam" (a Steam game: nothing to match), "unsupported" (an emulated game), "unchecked", "auto", "user",
    /// "none" (not on Steam), "unsure" or "nothing".
    pub state: String,
    /// The Steam game it is matched to.
    pub linked: Option<Candidate>,
    /// When unsure: the game to ask about.
    pub suggestion: Option<Candidate>,
    pub checked_at: Option<i64>,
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
    /// The year it came out, when it is known.
    pub year: Option<i32>,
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
    years: Option<Arc<dyn ReleaseYears>>,
    /// One look-up at a time, whoever asks.
    turn: Arc<tokio::sync::Mutex<()>>,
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
            years: None,
            turn: Arc::default(),
        }
    }

    /// Where the year of a Steam game is read (its store page, from the same cache the game page uses).
    pub fn with_years(mut self, years: Arc<dyn ReleaseYears>) -> Self {
        self.years = Some(years);
        self
    }

    /// A game was just added: look it up now instead of at the next pass.
    pub fn wake(&self) {
        self.wake.notify_one();
    }

    /// The decision kept for a game: (source, the title it was looked up by, when).
    async fn state(&self, game_id: &str) -> Result<Option<(String, String, i64)>, String> {
        sqlx::query_as(
            "SELECT source,searched_title,checked_at FROM store_match_states WHERE game_id=?",
        )
        .bind(game_id)
        .fetch_optional(&self.pool)
        .await
        .map_err(|_| "The store match could not be read.".to_owned())
    }

    /// "Not on Steam": the match (if any) goes with what it brought, and nothing asks or looks again. `false`
    /// forgets that, so the game is looked up like a new one.
    pub async fn set_skipped(&self, game_id: &str, skip: bool) -> Result<(), String> {
        let db = |_| "The setting could not be saved.".to_owned();
        let now = (self.clock)();
        let mut tx = self.pool.begin().await.map_err(db)?;
        bump(&mut tx).await?;
        if skip {
            let old = linked_app(&mut tx, game_id).await?;
            sqlx::query("UPDATE art_matches SET linked=0,chosen=0 WHERE game_id=?")
                .bind(game_id)
                .execute(&mut *tx)
                .await
                .map_err(db)?;
            if old.is_some() {
                release_pictures(&mut tx, game_id).await?;
            }
            switch_app(&mut tx, game_id, old.as_deref(), None).await?;
            keep_state(&mut tx, game_id, "none", None, None, now).await?;
        } else {
            for statement in [
                "DELETE FROM store_match_states WHERE game_id=? AND source<>'user'",
                "DELETE FROM artwork_attempts WHERE game_id=? AND provider_id='steam-title-2'",
            ] {
                sqlx::query(statement)
                    .bind(game_id)
                    .execute(&mut *tx)
                    .await
                    .map_err(db)?;
            }
        }
        tx.commit().await.map_err(db)
    }

    /// Games that are not from Steam (or emulated) and are due: not looked up yet, renamed since, nothing found a
    /// month ago, or matched and still missing some art for a week. (game id, title), the newest first.
    pub async fn pending(&self) -> Result<Vec<(String, String)>, String> {
        let now = (self.clock)();
        sqlx::query_as(
            "SELECT g.id, g.title FROM games g LEFT JOIN store_match_states s ON s.game_id=g.id \
             WHERE EXISTS (SELECT 1 FROM game_sources gs WHERE gs.game_id=g.id) \
               AND NOT EXISTS (SELECT 1 FROM game_sources gs JOIN source_instances si ON si.id=gs.source_instance_id \
                               WHERE gs.game_id=g.id AND si.source_type_id IN ('steam','emulation')) \
               AND (s.game_id IS NULL \
                    OR (s.source IN ('auto','unsure','nothing') AND s.searched_title<>g.title) \
                    OR (s.source='nothing' AND s.checked_at<=?1) \
                    OR (s.source IN ('auto','user') \
                        AND (SELECT COUNT(DISTINCT a.kind) FROM artwork_assets a WHERE a.game_id=g.id AND a.selected=1 \
                             AND a.kind IN ('cover','hero','logo','icon')) < 4 \
                        AND NOT EXISTS (SELECT 1 FROM artwork_attempts t WHERE t.game_id=g.id AND t.provider_id=?2 AND t.attempted_at>?3))) \
             ORDER BY (s.game_id IS NULL) DESC, g.created_at DESC, g.id LIMIT ?4",
        )
        .bind(now - NOTHING_AGAIN_MS)
        .bind(ATTEMPT)
        .bind(now - RETRY_MS)
        .bind(BATCH)
        .fetch_all(&self.pool)
        .await
        .map_err(|_| "Games to match could not be read.".to_owned())
    }

    /// Matches one game when it is due and fills the art it lacks. Returns how many kinds were filled. A look-up
    /// that could not be made (Steam unreachable) is not recorded, so it is made again at the next pass. A game the
    /// person matched, or said is not on Steam, is never looked up.
    pub async fn fill(&self, game_id: &str, title: &str) -> Result<usize, String> {
        Ok(self.check(game_id, title).await?.unwrap_or(0))
    }

    /// `fill`, saying when Steam could not be reached (none).
    async fn check(&self, game_id: &str, title: &str) -> Result<Option<usize>, String> {
        let _turn = self.turn.lock().await;
        let state = self.state(game_id).await?;
        let settled = match state.as_ref() {
            Some((source, ..)) if source == "none" => return Ok(Some(0)),
            Some((source, ..)) if source == "user" => true,
            Some((source, searched, _)) if source == "auto" => searched == title,
            _ => false,
        };
        if !settled {
            let Some(decision) = self.decide(game_id, title).await else {
                return Ok(None);
            };
            self.remember(game_id, title, &decision).await?;
            crate::events::notify("store-match");
        }
        let mut filled = 0;
        if let Some(app) = self.linked(game_id).await? {
            let Ok(count) = self.apply(game_id, &app).await else {
                return Ok(None);
            };
            filled = count;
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
        Ok(Some(filled))
    }

    /// Looks a title up: as it is, as words when it is written together, and without a year at its end (which then has
    /// to be the game's). None when Steam cannot be reached.
    async fn decide(&self, game_id: &str, title: &str) -> Option<Decision> {
        let (without_year, title_year) = year_in(title);
        let known = match title_year {
            Some(year) => Some(year),
            None => self.known_year(game_id).await,
        };
        let term = search_term(title);
        let mut forms = vec![title.to_owned()];
        forms.extend(spaced(&term));
        forms.extend(without_year.clone());
        let mut best: Option<Decision> = None;
        for form in forms {
            let term = search_term(&form);
            if term.is_empty() {
                continue;
            }
            let scored = self.look_up(&form, &term).await?;
            let mut decision = Decision {
                linked: certain(&form, &scored),
                suggested: None,
                years: HashMap::new(),
                scored,
            };
            if let Some(index) = decision.linked {
                // A known year has to agree; one taken off the title has to be confirmed.
                if let (Some(wanted), Some(years)) = (known, self.years.as_ref()) {
                    let app = decision.scored[index].item.external_id.clone();
                    let found = years.year(&app).await.ok()?;
                    if let Some(year) = found {
                        decision.years.insert(app, year);
                    }
                    let taken_off = without_year.as_deref() == Some(form.as_str());
                    if found.map_or(taken_off, |year| year != wanted) {
                        decision.linked = None;
                        decision.suggested = Some(index);
                    }
                }
            } else {
                decision.suggested = suggestion(&form, &decision.scored);
            }
            if decision.linked.is_some() {
                best = Some(decision);
                break;
            }
            if best
                .as_ref()
                .is_none_or(|kept| kept.suggested.is_none() && decision.suggested.is_some())
            {
                best = Some(decision);
            }
        }
        let mut decision = best.unwrap_or(Decision {
            scored: Vec::new(),
            linked: None,
            suggested: None,
            years: HashMap::new(),
        });
        // The question names the year; without it the question is still asked.
        if let (Some(index), Some(years)) = (decision.suggested, self.years.as_ref()) {
            let app = decision.scored[index].item.external_id.clone();
            if let std::collections::hash_map::Entry::Vacant(slot) = decision.years.entry(app) {
                if let Ok(Some(year)) = years.year(slot.key()).await {
                    slot.insert(year);
                }
            }
        }
        Some(decision)
    }

    /// The year the library already knows for a game (IGDB's release date, in seconds).
    async fn known_year(&self, game_id: &str) -> Option<i32> {
        let json: String = sqlx::query_scalar(
            "SELECT value_json FROM metadata_values WHERE game_id=? AND field_name='release_date'",
        )
        .bind(game_id)
        .fetch_optional(&self.pool)
        .await
        .ok()
        .flatten()?;
        let seconds = serde_json::from_str::<serde_json::Value>(&json)
            .ok()?
            .as_i64()?;
        // Average Gregorian year: exact enough away from New Year, and a wrong year only means asking.
        let year = 1970.0 + seconds as f64 / 31_556_952.0;
        Some(year.floor() as i32).filter(|year| (1950..=2100).contains(year))
    }

    /// How a game stands with Steam's store, for its page and its Properties.
    pub async fn status(&self, game_id: &str) -> Result<StoreMatch, String> {
        let kinds: Vec<String> = sqlx::query_scalar(
            "SELECT DISTINCT si.source_type_id FROM game_sources gs JOIN source_instances si ON si.id=gs.source_instance_id WHERE gs.game_id=?",
        )
        .bind(game_id)
        .fetch_all(&self.pool)
        .await
        .map_err(|_| "The store match could not be read.".to_owned())?;
        let plain = |state: &str| StoreMatch {
            state: state.into(),
            linked: None,
            suggestion: None,
            checked_at: None,
        };
        if kinds.iter().any(|kind| kind == "steam") {
            return Ok(plain("steam"));
        }
        if kinds.is_empty() || kinds.iter().any(|kind| kind == "emulation") {
            return Ok(plain("unsupported"));
        }
        let Some((source, _, checked_at)) = self.state(game_id).await? else {
            return Ok(plain("unchecked"));
        };
        let known = self.candidates(game_id).await?;
        Ok(StoreMatch {
            suggestion: (source == "unsure")
                .then(|| known.candidates.first().cloned())
                .flatten(),
            linked: known.linked,
            state: source,
            checked_at: Some(checked_at),
        })
    }

    /// The game's page opened before it was looked up: look now instead of waiting for its turn.
    pub async fn check_now(&self, game_id: &str) -> Result<StoreMatch, String> {
        let status = self.status(game_id).await?;
        if status.state != "unchecked" {
            return Ok(status);
        }
        let title: Option<String> = sqlx::query_scalar("SELECT title FROM games WHERE id=?")
            .bind(game_id)
            .fetch_optional(&self.pool)
            .await
            .map_err(|_| "The game could not be read.".to_owned())?;
        if let Some(title) = title {
            if self.check(game_id, &title).await?.unwrap_or(0) > 0 {
                crate::events::notify("artwork");
            }
        }
        self.status(game_id).await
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

    /// Keeps the best results of a look-up in place of the last ones, with what was decided, in one step. A match the
    /// person chose while this looked is never replaced.
    async fn remember(
        &self,
        game_id: &str,
        title: &str,
        decision: &Decision,
    ) -> Result<(), String> {
        let db = |_| "The store match could not be saved.".to_owned();
        let now = (self.clock)();
        let mut tx = self.pool.begin().await.map_err(db)?;
        bump(&mut tx).await?;
        let theirs: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM store_match_states WHERE game_id=? AND source IN ('user','none'))",
        )
        .bind(game_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(db)?;
        if theirs {
            return Ok(());
        }
        let old = linked_app(&mut tx, game_id).await?;
        sqlx::query("DELETE FROM art_matches WHERE game_id=?")
            .bind(game_id)
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        // The match, or the one to ask about, comes first; then the others that are alike.
        let first = decision.linked.or(decision.suggested);
        let order = first.into_iter().chain(
            (0..decision.scored.len())
                .filter(|&i| Some(i) != first && decision.scored[i].score >= LEAST),
        );
        for (rank, index) in order.take(KEPT).enumerate() {
            let entry = &decision.scored[index];
            sqlx::query(
                "INSERT INTO art_matches(game_id,store_app_id,rank,title,score,image_url,linked,chosen,updated_at,release_year) \
                 VALUES(?,?,?,?,?,?,?,0,?,?) ON CONFLICT(game_id,store_app_id) DO NOTHING",
            )
            .bind(game_id)
            .bind(&entry.item.external_id)
            .bind(rank as i64)
            .bind(entry.item.title.chars().take(400).collect::<String>())
            .bind(entry.score.clamp(0.0, 1.0))
            .bind(entry.item.header.clone())
            .bind(i64::from(decision.linked == Some(index)))
            .bind(now)
            .bind(decision.years.get(&entry.item.external_id))
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        }
        let new = decision
            .linked
            .map(|index| decision.scored[index].item.external_id.as_str());
        if old.is_some() && new.is_some() && old.as_deref() != new {
            release_pictures(&mut tx, game_id).await?;
        }
        switch_app(&mut tx, game_id, old.as_deref(), new).await?;
        let source = match (decision.linked, decision.suggested) {
            (Some(_), _) => "auto",
            (None, Some(_)) => "unsure",
            (None, None) => "nothing",
        };
        let confidence = first.map(|index| decision.scored[index].score.clamp(0.0, 1.0));
        keep_state(&mut tx, game_id, source, confidence, Some(title), now).await?;
        tx.commit().await.map_err(db)
    }

    /// The Steam game this game is matched to.
    async fn linked(&self, game_id: &str) -> Result<Option<String>, String> {
        sqlx::query_scalar("SELECT store_app_id FROM art_matches WHERE game_id=? AND linked=1")
            .bind(game_id)
            .fetch_optional(&self.pool)
            .await
            .map_err(|_| "The store match could not be read.".to_owned())
    }

    /// What is known of the game's match: the one its pictures came from, and the other candidates.
    pub async fn candidates(&self, game_id: &str) -> Result<ArtMatch, String> {
        type Row = (String, String, f64, Option<String>, i64, Option<i32>);
        let rows: Vec<Row> = sqlx::query_as(
            "SELECT store_app_id,title,score,image_url,linked,release_year FROM art_matches WHERE game_id=? ORDER BY linked DESC, rank, score DESC",
        )
        .bind(game_id)
        .fetch_all(&self.pool)
        .await
        .map_err(|_| "The store match could not be read.".to_owned())?;
        let mut linked = None;
        let mut candidates = Vec::new();
        for (app_id, title, score, image, is_linked, year) in rows {
            let candidate = Candidate {
                app_id,
                title,
                score,
                image,
                linked: is_linked == 1,
                year,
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
                year: None,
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
        let db = |_| "The store match could not be saved.".to_owned();
        let _turn = self.turn.lock().await;
        let mut tx = self.pool.begin().await.map_err(db)?;
        bump(&mut tx).await?;
        let old = linked_app(&mut tx, game_id).await?;
        sqlx::query("UPDATE art_matches SET linked=0,chosen=0 WHERE game_id=?")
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
        release_pictures(&mut tx, game_id).await?;
        switch_app(&mut tx, game_id, old.as_deref(), Some(app_id)).await?;
        keep_state(&mut tx, game_id, "user", known, None, (self.clock)()).await?;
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
        // The choice is kept; pictures Steam cannot give now are asked for again later.
        Ok(self.apply(game_id, app_id).await.unwrap_or(0))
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

    /// One game of the background work.
    async fn step(&self) -> Result<Step, String> {
        let Some((game, title)) = self.pending().await?.into_iter().next() else {
            return Ok(Step::Idle);
        };
        Ok(match self.check(&game, &title).await? {
            None => Step::Unreachable,
            Some(filled) => {
                if filled > 0 {
                    crate::events::notify("artwork");
                }
                Step::Worked
            }
        })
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
            let mut wait = Duration::from_secs(30);
            if !playing {
                match self.step().await {
                    Ok(Step::Idle) => {}
                    Ok(Step::Worked) => wait = PACE,
                    Ok(Step::Unreachable) => wait = BACK_OFF,
                    Err(error) => {
                        tracing::warn!(event = "title_art_pass_failed", message = %error, "Title art pass skipped");
                    }
                }
            }
            tokio::select! {
                _ = tokio::time::sleep(wait) => {}
                _ = self.wake.notified() => {}
            }
        }
    }
}

enum Step {
    Idle,
    Worked,
    Unreachable,
}

const NOT_SAVED: &str = "The store match could not be saved.";

/// The Steam game a game is matched to, inside a transaction.
async fn linked_app(
    tx: &mut sqlx::SqliteConnection,
    game_id: &str,
) -> Result<Option<String>, String> {
    sqlx::query_scalar("SELECT store_app_id FROM art_matches WHERE game_id=? AND linked=1")
        .bind(game_id)
        .fetch_optional(tx)
        .await
        .map_err(|_| NOT_SAVED.to_owned())
}

/// The pictures an earlier match put there are no longer used; the person's own and other stores' stay.
async fn release_pictures(tx: &mut sqlx::SqliteConnection, game_id: &str) -> Result<(), String> {
    sqlx::query(
        "UPDATE artwork_assets SET selected=0 WHERE game_id=? AND selected=1 AND manual=0 AND provider_id=?",
    )
    .bind(game_id)
    .bind(PROVIDER)
    .execute(tx)
    .await
    .map(|_| ())
    .map_err(|_| NOT_SAVED.to_owned())
}

/// Another Steam game (or none) from now on: the old one's achievement list is not this game's, so it is forgotten
/// and read again. What the person ticked on it is put aside under that Steam game, and comes back if they return to it.
async fn switch_app(
    tx: &mut sqlx::SqliteConnection,
    game_id: &str,
    old: Option<&str>,
    new: Option<&str>,
) -> Result<(), String> {
    if old == new {
        return Ok(());
    }
    let failed = |_| NOT_SAVED.to_owned();
    if let Some(old) = old {
        for statement in [
            "DELETE FROM achievement_observations WHERE game_id=? AND provider_id IN ('steam-achievements','steam-local-achievements','steam-public-list')",
            "DELETE FROM achievement_sync_state WHERE game_id=? AND provider_id IN ('steam-achievements','steam-local-achievements','steam-public-list')",
            "DELETE FROM achievement_definitions WHERE game_id=? AND provider_id IN ('steam-achievements','steam-local-achievements','steam-public-list')",
            "DELETE FROM achievement_unlock_notices WHERE game_id=?",
            "DELETE FROM achievement_game_summary WHERE game_id=? AND source<>'custom'",
        ] {
            sqlx::query(statement)
                .bind(game_id)
                .execute(&mut *tx)
                .await
                .map_err(failed)?;
        }
        sqlx::query(
            "UPDATE OR REPLACE achievement_manual_unlocks SET achievement_id='app:'||?||':'||achievement_id \
             WHERE game_id=? AND source='manual' AND achievement_id NOT GLOB 'app:[0-9]*:*' AND length(achievement_id)<=480",
        )
        .bind(old)
        .bind(game_id)
        .execute(&mut *tx)
        .await
        .map_err(failed)?;
    }
    if let Some(new) = new {
        let mark = format!("app:{new}:");
        sqlx::query(
            "UPDATE OR REPLACE achievement_manual_unlocks SET achievement_id=substr(achievement_id,?) \
             WHERE game_id=? AND source='manual' AND substr(achievement_id,1,?)=? AND length(achievement_id)>?",
        )
        .bind(mark.len() as i64 + 1)
        .bind(game_id)
        .bind(mark.len() as i64)
        .bind(&mark)
        .bind(mark.len() as i64)
        .execute(&mut *tx)
        .await
        .map_err(failed)?;
    }
    Ok(())
}

/// Writes what was decided for a game. Without a title, the game's own is kept as the one it was decided for.
async fn keep_state(
    tx: &mut sqlx::SqliteConnection,
    game_id: &str,
    source: &str,
    confidence: Option<f64>,
    title: Option<&str>,
    now: i64,
) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO store_match_states(game_id,source,confidence,searched_title,checked_at) \
         VALUES(?1,?2,?3,COALESCE(?4,(SELECT title FROM games WHERE id=?1),''),?5) \
         ON CONFLICT(game_id) DO UPDATE SET source=excluded.source,confidence=excluded.confidence,searched_title=excluded.searched_title,checked_at=excluded.checked_at",
    )
    .bind(game_id)
    .bind(source)
    .bind(confidence)
    .bind(title)
    .bind(now)
    .execute(tx)
    .await
    .map(|_| ())
    .map_err(|_| NOT_SAVED.to_owned())
}

/// The library changed. Also the first statement of each save: a transaction that starts by writing waits its turn,
/// one that reads first can be refused when something else writes at the same moment.
async fn bump(tx: &mut sqlx::SqliteConnection) -> Result<(), String> {
    sqlx::query("UPDATE library_meta SET library_revision=library_revision+1 WHERE singleton=1")
        .execute(tx)
        .await
        .map(|_| ())
        .map_err(|_| NOT_SAVED.to_owned())
}

//! Stats, Year in review and Disk space (C2, C3, C5), all read from what this PC recorded: play
//! sessions (never a made-up figure), collection statuses, and the install folders of installed
//! games. Nothing leaves the PC. Months are in the person's own time zone.

use super::launch_service::{folder_size, InstallSize, LaunchService};
use async_trait::async_trait;
use serde::Serialize;
use sqlx::{Row, SqlitePool};
use std::path::PathBuf;
use std::sync::Arc;
use tokio::sync::Mutex;

/// The disk figures are walked from the install folders, so they are kept for ten minutes.
const DISK_TTL_MS: i64 = 10 * 60_000;

pub type Clock = Arc<dyn Fn() -> i64 + Send + Sync>;

/// One recorded session's length, as everywhere else: its end, else the last time it was seen
/// running, else zero. Games the person removed are left out.
const SESSIONS: &str = "FROM play_sessions p \
    LEFT JOIN session_tracking t ON t.session_id=p.id \
    JOIN games g ON g.id=p.game_id \
    WHERE NOT EXISTS (SELECT 1 FROM removed_games r WHERE r.game_id=p.game_id)";
const DURATION: &str = "(COALESCE(p.ended_at,t.last_observed_at,p.started_at)-p.started_at)";

type Q = sqlx::query::Query<'static, sqlx::Sqlite, <sqlx::Sqlite as sqlx::Database>::Arguments>;

/// SQL built from the fixed pieces above and a period the code itself formatted: no outside text.
fn q(text: String) -> Q {
    sqlx::query(sqlx::AssertSqlSafe(text))
}

/// A query whose one answer is a whole number.
fn scalar(text: String) -> ScalarI64 {
    ScalarI64(q(text))
}
fn scalar_i32(text: String) -> ScalarI32 {
    ScalarI32(q(text))
}

struct ScalarI64(Q);
struct ScalarI32(Q);

impl ScalarI64 {
    async fn fetch_one(self, pool: &SqlitePool) -> Result<i64, sqlx::Error> {
        self.0.fetch_one(pool).await?.try_get(0)
    }
}
impl ScalarI32 {
    async fn fetch_all(self, pool: &SqlitePool) -> Result<Vec<i32>, sqlx::Error> {
        self.0
            .fetch_all(pool)
            .await?
            .iter()
            .map(|row| row.try_get(0))
            .collect()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Period {
    Month,
    Year(i32),
    All,
}

impl Period {
    pub fn parse(period: &str, year: Option<i32>, now_year: i32) -> Option<Self> {
        Some(match period {
            "month" => Self::Month,
            "year" => Self::Year(year.unwrap_or(now_year).clamp(1970, 2200)),
            "all" => Self::All,
            _ => return None,
        })
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Longest {
    pub game_id: String,
    pub title: String,
    pub ms: i64,
    pub started_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Played {
    pub game_id: String,
    pub title: String,
    pub cover_id: Option<String>,
    pub ms: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bucket {
    /// 1-12 for a year, 1-31 for a month, the year itself for all time.
    pub key: i32,
    pub ms: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreShare {
    pub store_id: String,
    pub label: String,
    pub ms: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatsView {
    pub period: String,
    pub year: i32,
    pub played_ms: i64,
    /// All time only: play the stores report that no recorded session covers ("incl. Steam"). The
    /// charts stay session-based; only the all-time total may add this.
    pub store_extra_ms: i64,
    /// The year before (or nothing for a month or all time); None when it has no play.
    pub previous_ms: Option<i64>,
    pub games_played: i64,
    pub first_time: i64,
    pub completed: i64,
    pub completed_previous: Option<i64>,
    pub longest: Option<Longest>,
    pub buckets: Vec<Bucket>,
    pub most_played: Vec<Played>,
    pub by_store: Vec<StoreShare>,
    pub stores: i64,
    /// Years with recorded play, newest first.
    pub years: Vec<i32>,
}

/// Local time zone: the filter and the grouping both use the same expression.
fn local(column: &str, format: &str) -> String {
    format!("strftime('{format}', {column}/1000, 'unixepoch', 'localtime')")
}

fn filter(period: Period, now: &str) -> String {
    let started = local("p.started_at", "%Y-%m");
    let year = local("p.started_at", "%Y");
    match period {
        Period::Month => format!(" AND {started} = {now}"),
        Period::Year(y) => format!(" AND {year} = '{y:04}'"),
        Period::All => String::new(),
    }
}

#[derive(Clone)]
pub struct StatsService {
    pool: SqlitePool,
    clock: Clock,
    data_root: PathBuf,
    disk: Arc<Mutex<Option<(i64, DiskView)>>>,
}

/// Where the size of an installed game comes from (the store's own figure, or its folder).
#[async_trait]
pub trait InstallSizes: Send + Sync {
    /// None when the size cannot be read: it is then counted as unknown, never estimated.
    async fn install_size(&self, game: &str) -> Result<Option<InstallSize>, String>;
}

#[async_trait]
impl InstallSizes for LaunchService {
    async fn install_size(&self, game: &str) -> Result<Option<InstallSize>, String> {
        LaunchService::install_size(self, game).await
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskGame {
    pub game_id: String,
    pub title: String,
    pub cover_id: Option<String>,
    pub bytes: u64,
    pub drive: Option<String>,
    pub last_played_at: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Drive {
    pub drive: String,
    pub total_bytes: Option<u64>,
    pub free_bytes: Option<u64>,
    /// What the installed games on this drive take.
    pub games_bytes: u64,
    /// The drive's own name, such as "Games"; none when it has none.
    pub label: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskView {
    pub drives: Vec<Drive>,
    /// Biggest first.
    pub games: Vec<DiskGame>,
    /// Installed games whose size could not be read (never guessed).
    pub unknown: i64,
    /// SHADOW HUB's own data: library, saves backups, logs.
    pub own_bytes: Option<u64>,
    /// The log files' part of that.
    pub logs_bytes: Option<u64>,
}

/// The name a drive has in File Explorer ("Games"), when it was given one.
#[cfg(windows)]
fn drive_label(drive: &str) -> Option<String> {
    use windows_sys::Win32::Storage::FileSystem::GetVolumeInformationW;
    let root: Vec<u16> = format!("{drive}\\").encode_utf16().chain(Some(0)).collect();
    let mut name = [0_u16; 261];
    let ok = unsafe {
        GetVolumeInformationW(
            root.as_ptr(),
            name.as_mut_ptr(),
            name.len() as u32,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            0,
        )
    };
    let end = name.iter().position(|unit| *unit == 0)?;
    let label = String::from_utf16_lossy(&name[..end]).trim().to_owned();
    (ok != 0 && !label.is_empty()).then_some(label)
}
#[cfg(not(windows))]
fn drive_label(_drive: &str) -> Option<String> {
    None
}

/// Total and free bytes of a drive such as "D:", from Windows.
#[cfg(windows)]
fn drive_space(drive: &str) -> Option<(u64, u64)> {
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let root: Vec<u16> = format!("{drive}\\").encode_utf16().chain(Some(0)).collect();
    let (mut free, mut total, mut total_free) = (0_u64, 0_u64, 0_u64);
    let ok = unsafe { GetDiskFreeSpaceExW(root.as_ptr(), &mut free, &mut total, &mut total_free) };
    (ok != 0 && total > 0).then_some((total, free))
}
#[cfg(not(windows))]
fn drive_space(_drive: &str) -> Option<(u64, u64)> {
    None
}

impl StatsService {
    pub fn new(pool: SqlitePool, clock: Clock, data_root: PathBuf) -> Self {
        Self {
            pool,
            clock,
            data_root,
            disk: Arc::new(Mutex::new(None)),
        }
    }

    /// Disk space (C5): what the installed games take, per drive, biggest first. Sizes come from the
    /// store's own figure or the install folder, exactly as on a game's page; a game whose size
    /// cannot be read is counted as unknown, never estimated.
    pub async fn disk(&self, launches: &dyn InstallSizes, fresh: bool) -> Result<DiskView, String> {
        let now = (self.clock)();
        if !fresh {
            if let Some((at, view)) = self.disk.lock().await.as_ref() {
                if now >= *at && now - *at < DISK_TTL_MS {
                    return Ok(view.clone());
                }
            }
        }
        let rows = sqlx::query(
            "SELECT g.id, g.title, \
                    (SELECT a.id FROM artwork_assets a WHERE a.game_id=g.id AND a.kind='cover' \
                       AND a.selected=1 AND a.relative_path IS NOT NULL LIMIT 1), \
                    NULLIF(MAX(COALESCE((SELECT MAX(p.started_at) FROM play_sessions p WHERE p.game_id=g.id),0), \
                               COALESCE((SELECT MAX(r.last_played_at) FROM reported_playtime r JOIN game_sources s2 ON s2.id=r.game_source_id WHERE s2.game_id=g.id),0)),0) \
             FROM games g WHERE EXISTS (SELECT 1 FROM installations i \
                    JOIN game_sources gs ON gs.id=i.game_source_id \
                    WHERE gs.game_id=g.id AND i.state='installed') \
               AND NOT EXISTS (SELECT 1 FROM removed_games r WHERE r.game_id=g.id) \
             ORDER BY g.title_sort",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(|_| "Disk space could not be read.")?;
        let mut games = Vec::new();
        let mut unknown = 0_i64;
        for row in &rows {
            let game_id: String = row.try_get(0).unwrap_or_default();
            match launches.install_size(&game_id).await {
                Ok(Some(size)) => games.push(DiskGame {
                    title: row.try_get(1).unwrap_or_default(),
                    cover_id: row.try_get(2).ok().flatten(),
                    last_played_at: row.try_get(3).ok().flatten(),
                    game_id,
                    bytes: size.bytes,
                    drive: size.drive,
                }),
                _ => unknown += 1,
            }
        }
        games.sort_by(|a, b| b.bytes.cmp(&a.bytes).then_with(|| a.title.cmp(&b.title)));
        let mut drives: Vec<Drive> = Vec::new();
        for game in &games {
            let name = game.drive.clone().unwrap_or_else(|| "Other".into());
            match drives.iter_mut().find(|d| d.drive == name) {
                Some(drive) => drive.games_bytes += game.bytes,
                None => {
                    let space = drive_space(&name);
                    drives.push(Drive {
                        total_bytes: space.map(|(total, _)| total),
                        free_bytes: space.map(|(_, free)| free),
                        label: drive_label(&name),
                        drive: name,
                        games_bytes: game.bytes,
                    });
                }
            }
        }
        drives.sort_by(|a, b| a.drive.cmp(&b.drive));
        let root = self.data_root.clone();
        let (own_bytes, logs_bytes) = tokio::task::spawn_blocking(move || {
            // The logs folder appears with the first entry: not there yet is nothing used.
            let logs = root.join("logs");
            let logs = if logs.is_dir() {
                folder_size(&logs)
            } else {
                Some(0)
            };
            (folder_size(&root), logs)
        })
        .await
        .unwrap_or((None, None));
        let view = DiskView {
            drives,
            games,
            unknown,
            own_bytes,
            logs_bytes,
        };
        *self.disk.lock().await = Some((now, view.clone()));
        Ok(view)
    }

    async fn local_now(&self) -> Result<(String, i32), String> {
        let ms = (self.clock)();
        let row = sqlx::query(
            "SELECT strftime('%Y-%m', ?1/1000, 'unixepoch', 'localtime'), \
                    CAST(strftime('%Y', ?1/1000, 'unixepoch', 'localtime') AS INTEGER)",
        )
        .bind(ms)
        .fetch_one(&self.pool)
        .await
        .map_err(|_| "Stats could not be read.")?;
        Ok((
            row.try_get::<String, _>(0)
                .map_err(|_| "Stats could not be read.")?,
            row.try_get::<i32, _>(1)
                .map_err(|_| "Stats could not be read.")?,
        ))
    }

    pub async fn stats(&self, period: &str, year: Option<i32>) -> Result<StatsView, String> {
        let (month_now, year_now) = self.local_now().await?;
        let period = Period::parse(period, year, year_now).ok_or("That period isn't available.")?;
        let now_quoted = format!("'{month_now}'");
        let range = filter(period, &now_quoted);
        let err = |_| "Stats could not be read.".to_owned();

        let totals = q(format!(
            "SELECT COALESCE(SUM({DURATION}),0), COUNT(DISTINCT p.game_id) {SESSIONS}{range}"
        ))
        .fetch_one(&self.pool)
        .await
        .map_err(err)?;
        let played_ms: i64 = totals.try_get(0).unwrap_or(0);
        let games_played: i64 = totals.try_get(1).unwrap_or(0);
        let store_extra_ms: i64 = if matches!(period, Period::All) {
            sqlx::query_scalar(
                "SELECT COALESCE(SUM(MAX(0, s - l)),0) FROM (SELECT \
                   (SELECT COALESCE(SUM(r.reported_ms),0) FROM reported_playtime r \
                      JOIN game_sources gs ON gs.id=r.game_source_id WHERE gs.game_id=g.id) AS s, \
                   (SELECT COALESCE(SUM(COALESCE(p.ended_at,t.last_observed_at,p.started_at)-p.started_at),0) \
                      FROM play_sessions p LEFT JOIN session_tracking t ON t.session_id=p.id \
                      WHERE p.game_id=g.id) AS l \
                 FROM games g WHERE NOT EXISTS (SELECT 1 FROM removed_games r WHERE r.game_id=g.id))",
            )
            .fetch_one(&self.pool)
            .await
            .unwrap_or(0)
        } else {
            0
        };

        // Games whose very first recorded session falls in the period.
        let first_time: i64 = scalar(format!(
            "SELECT COUNT(*) FROM (SELECT p.game_id, MIN(p.started_at) AS first {SESSIONS} \
             GROUP BY p.game_id) f WHERE 1=1 {}",
            match period {
                Period::Month => format!(" AND {} = {now_quoted}", local("f.first", "%Y-%m")),
                Period::Year(y) => format!(" AND {} = '{y:04}'", local("f.first", "%Y")),
                Period::All => String::new(),
            }
        ))
        .fetch_one(&self.pool)
        .await
        .map_err(err)?;

        let completed_in = |p: Period| -> String {
            let when = match p {
                Period::Month => format!(" AND {} = {now_quoted}", local("c.updated_at", "%Y-%m")),
                Period::Year(y) => format!(" AND {} = '{y:04}'", local("c.updated_at", "%Y")),
                Period::All => String::new(),
            };
            format!(
                "SELECT COUNT(*) FROM collection_entries c WHERE c.status='completed' \
                 AND NOT EXISTS (SELECT 1 FROM removed_games r WHERE r.game_id=c.game_id){when}"
            )
        };
        let completed = scalar(completed_in(period))
            .fetch_one(&self.pool)
            .await
            .map_err(err)?;

        let longest = q(format!(
            "SELECT p.game_id, g.title, {DURATION} AS ms, p.started_at {SESSIONS}{range} \
             ORDER BY ms DESC, p.started_at DESC LIMIT 1"
        ))
        .fetch_optional(&self.pool)
        .await
        .map_err(err)?
        .and_then(|row| {
            let ms: i64 = row.try_get(2).ok()?;
            (ms > 0).then(|| Longest {
                game_id: row.try_get(0).unwrap_or_default(),
                title: row.try_get(1).unwrap_or_default(),
                ms,
                started_at: row.try_get(3).unwrap_or(0),
            })
        });

        let bucket_format = match period {
            Period::Month => "%d",
            Period::Year(_) => "%m",
            Period::All => "%Y",
        };
        let buckets = q(format!(
            "SELECT CAST({} AS INTEGER) AS k, SUM({DURATION}) {SESSIONS}{range} \
             GROUP BY k ORDER BY k",
            local("p.started_at", bucket_format)
        ))
        .fetch_all(&self.pool)
        .await
        .map_err(err)?
        .iter()
        .map(|row| Bucket {
            key: row.try_get(0).unwrap_or(0),
            ms: row.try_get(1).unwrap_or(0).max(0),
        })
        .collect();

        let most_played = q(format!(
            "SELECT p.game_id, g.title, \
                    (SELECT a.id FROM artwork_assets a WHERE a.game_id=p.game_id AND a.kind='cover' \
                       AND a.selected=1 AND a.relative_path IS NOT NULL LIMIT 1), \
                    SUM({DURATION}) AS ms {SESSIONS}{range} \
             GROUP BY p.game_id HAVING ms > 0 ORDER BY ms DESC, g.title LIMIT 5"
        ))
        .fetch_all(&self.pool)
        .await
        .map_err(err)?
        .iter()
        .map(|row| Played {
            game_id: row.try_get(0).unwrap_or_default(),
            title: row.try_get(1).unwrap_or_default(),
            cover_id: row.try_get(2).ok().flatten(),
            ms: row.try_get(3).unwrap_or(0),
        })
        .collect();

        // A game with several stores counts toward the first one it has.
        let by_store = self.by_store(&range).await?;
        let stores = by_store.len() as i64;

        let previous_ms = match period {
            Period::Year(y) => {
                let prev = filter(Period::Year(y - 1), &now_quoted);
                let ms: i64 = scalar(format!(
                    "SELECT COALESCE(SUM({DURATION}),0) {SESSIONS}{prev}"
                ))
                .fetch_one(&self.pool)
                .await
                .map_err(err)?;
                (ms > 0).then_some(ms)
            }
            _ => None,
        };
        let completed_previous = match period {
            Period::Year(y) => Some(
                scalar(completed_in(Period::Year(y - 1)))
                    .fetch_one(&self.pool)
                    .await
                    .map_err(err)?,
            ),
            _ => None,
        };

        let years: Vec<i32> = scalar_i32(format!(
            "SELECT DISTINCT CAST({} AS INTEGER) AS y {SESSIONS} ORDER BY y DESC",
            local("p.started_at", "%Y")
        ))
        .fetch_all(&self.pool)
        .await
        .map_err(err)?;

        Ok(StatsView {
            period: match period {
                Period::Month => "month",
                Period::Year(_) => "year",
                Period::All => "all",
            }
            .into(),
            year: match period {
                Period::Year(y) => y,
                _ => year_now,
            },
            played_ms,
            store_extra_ms,
            previous_ms,
            games_played,
            first_time,
            completed,
            completed_previous,
            longest,
            buckets,
            most_played,
            by_store,
            stores,
            years,
        })
    }

    async fn by_store(&self, range: &str) -> Result<Vec<StoreShare>, String> {
        let rows = q(format!(
            "SELECT COALESCE(st.source_type_id,'other'), COALESCE(st.display_name,'Other'), \
                    SUM({DURATION}) AS ms {SESSIONS}{range} \
             GROUP BY 1 HAVING ms > 0 ORDER BY ms DESC"
        ).replace(
            "JOIN games g ON g.id=p.game_id",
            "JOIN games g ON g.id=p.game_id \
             LEFT JOIN source_instances st ON st.id = (SELECT gs.source_instance_id FROM game_sources gs \
               WHERE gs.game_id=p.game_id ORDER BY gs.id LIMIT 1)",
        ))
        .fetch_all(&self.pool)
        .await
        .map_err(|_| "Stats could not be read.")?;
        Ok(rows
            .iter()
            .map(|row| StoreShare {
                store_id: row.try_get(0).unwrap_or_default(),
                label: row.try_get(1).unwrap_or_default(),
                ms: row.try_get(2).unwrap_or(0),
            })
            .collect())
    }
}

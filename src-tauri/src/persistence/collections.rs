//! User collections: named lists of games the user makes ("After hours", "Next up"). Local and
//! free. Statuses (wanted, backlog, playing, completed) are separate and live in
//! `collection_entries`; a collection may share a status name but is never a status.
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, Sqlite, SqlitePool, Transaction};
use uuid::Uuid;

pub const MAX_COLLECTION_NAME: usize = 80;
pub const MAX_COLLECTIONS: i64 = 500;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct UserCollection {
    pub id: String,
    pub name: String,
    /// Games in the collection that are not hidden.
    pub game_count: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum CollectionError {
    #[error("Give the collection a name of 1 to 80 characters.")]
    InvalidName,
    #[error("A collection with this name already exists.")]
    DuplicateName,
    #[error("You can have up to 500 collections.")]
    TooMany,
    #[error("That collection no longer exists.")]
    NotFound,
    #[error("One or more games no longer exist.")]
    UnknownGame,
    #[error("Collections could not be saved.")]
    Database,
}

fn db(error: sqlx::Error) -> CollectionError {
    match &error {
        sqlx::Error::Database(e) if e.is_unique_violation() => CollectionError::DuplicateName,
        sqlx::Error::Database(e) if e.is_foreign_key_violation() => CollectionError::UnknownGame,
        _ => CollectionError::Database,
    }
}

/// Trims and checks a collection name; status names are allowed (they stay collections).
pub fn clean_name(name: &str) -> Result<String, CollectionError> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed.chars().count() > MAX_COLLECTION_NAME
        || trimmed.chars().any(char::is_control)
    {
        return Err(CollectionError::InvalidName);
    }
    Ok(trimmed.to_owned())
}

fn now() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

// sqlx accepts only static SQL, so the shared select is a macro used with concat!.
macro_rules! list_sql {
    () => {
        "SELECT c.id,c.name,c.created_at,c.updated_at,\
         (SELECT COUNT(*) FROM user_collection_members m WHERE m.collection_id=c.id \
          AND NOT EXISTS(SELECT 1 FROM collection_entries e WHERE e.game_id=m.game_id AND e.hidden=1)) AS game_count \
         FROM user_collections c"
    };
}

#[derive(Clone)]
pub struct CollectionStore(pub SqlitePool);

impl CollectionStore {
    pub async fn list(&self) -> Result<Vec<UserCollection>, CollectionError> {
        sqlx::query_as::<_, UserCollection>(concat!(
            list_sql!(),
            " ORDER BY c.name COLLATE NOCASE,c.id"
        ))
        .fetch_all(&self.0)
        .await
        .map_err(db)
    }

    async fn get(&self, id: &str) -> Result<UserCollection, CollectionError> {
        sqlx::query_as::<_, UserCollection>(concat!(list_sql!(), " WHERE c.id=?"))
            .bind(id)
            .fetch_optional(&self.0)
            .await
            .map_err(db)?
            .ok_or(CollectionError::NotFound)
    }

    pub async fn create(&self, name: &str) -> Result<UserCollection, CollectionError> {
        let name = clean_name(name)?;
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM user_collections")
            .fetch_one(&self.0)
            .await
            .map_err(db)?;
        if count >= MAX_COLLECTIONS {
            return Err(CollectionError::TooMany);
        }
        let id = Uuid::new_v4().to_string();
        let stamp = now();
        sqlx::query("INSERT INTO user_collections VALUES(?,?,?,?)")
            .bind(&id)
            .bind(&name)
            .bind(stamp)
            .bind(stamp)
            .execute(&self.0)
            .await
            .map_err(db)?;
        self.get(&id).await
    }

    pub async fn rename(&self, id: &str, name: &str) -> Result<UserCollection, CollectionError> {
        let name = clean_name(name)?;
        let changed = sqlx::query(
            "UPDATE user_collections SET name=?,updated_at=MAX(updated_at,?) WHERE id=?",
        )
        .bind(&name)
        .bind(now())
        .bind(id)
        .execute(&self.0)
        .await
        .map_err(db)?;
        if changed.rows_affected() == 0 {
            return Err(CollectionError::NotFound);
        }
        self.get(id).await
    }

    /// Deletes the collection only; its games stay in the library.
    pub async fn delete(&self, id: &str) -> Result<(), CollectionError> {
        let changed = sqlx::query("DELETE FROM user_collections WHERE id=?")
            .bind(id)
            .execute(&self.0)
            .await
            .map_err(db)?;
        if changed.rows_affected() == 0 {
            return Err(CollectionError::NotFound);
        }
        Ok(())
    }

    /// Adds games; games already in the collection are left as they are.
    pub async fn add_games(
        &self,
        id: &str,
        game_ids: &[String],
    ) -> Result<UserCollection, CollectionError> {
        let mut tx = self.0.begin().await.map_err(db)?;
        let stamp = now();
        let exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM user_collections WHERE id=?")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(db)?;
        if exists.is_none() {
            return Err(CollectionError::NotFound);
        }
        for game in game_ids {
            sqlx::query("INSERT OR IGNORE INTO user_collection_members VALUES(?,?,?)")
                .bind(id)
                .bind(game)
                .bind(stamp)
                .execute(&mut *tx)
                .await
                .map_err(db)?;
        }
        sqlx::query("UPDATE user_collections SET updated_at=MAX(updated_at,?) WHERE id=?")
            .bind(stamp)
            .bind(id)
            .execute(&mut *tx)
            .await
            .map_err(db)?;
        tx.commit().await.map_err(db)?;
        self.get(id).await
    }

    /// The collections a game is in, for the details page's Collections menu.
    pub async fn of_game(&self, game_id: &str) -> Result<Vec<String>, CollectionError> {
        sqlx::query_scalar(
            "SELECT collection_id FROM user_collection_members WHERE game_id=? ORDER BY collection_id",
        )
        .bind(game_id)
        .fetch_all(&self.0)
        .await
        .map_err(db)
    }

    pub async fn remove_games(
        &self,
        id: &str,
        game_ids: &[String],
    ) -> Result<UserCollection, CollectionError> {
        let mut tx = self.0.begin().await.map_err(db)?;
        for game in game_ids {
            sqlx::query("DELETE FROM user_collection_members WHERE collection_id=? AND game_id=?")
                .bind(id)
                .bind(game)
                .execute(&mut *tx)
                .await
                .map_err(db)?;
        }
        tx.commit().await.map_err(db)?;
        self.get(id).await
    }
}

/// On a merge the surviving game keeps every collection either game was in.
pub(crate) async fn merge(
    tx: &mut Transaction<'_, Sqlite>,
    winner: &str,
    loser: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT OR IGNORE INTO user_collection_members \
         SELECT collection_id,?,added_at FROM user_collection_members WHERE game_id=?",
    )
    .bind(winner)
    .bind(loser)
    .execute(&mut **tx)
    .await?;
    sqlx::query("DELETE FROM user_collection_members WHERE game_id=?")
        .bind(loser)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

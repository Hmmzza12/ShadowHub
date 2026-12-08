//! A merge of two games keeps what the person's profile points at: a pinned game, or a game chosen for the
//! round picture or the banner, follows the game that survives. (The profile holds plain game ids, not
//! foreign keys, so nothing here can block a merge, a split or a restore.)

use sqlx::{Sqlite, Transaction};

pub(crate) async fn merge(
    tx: &mut Transaction<'_, Sqlite>,
    winner: &str,
    loser: &str,
) -> Result<(), sqlx::Error> {
    // Both pinned: one place is simply freed. Otherwise the pin moves to the survivor.
    sqlx::query(
        "DELETE FROM profile_showcase WHERE game_id=?2 \
         AND EXISTS (SELECT 1 FROM profile_showcase WHERE game_id=?1)",
    )
    .bind(winner)
    .bind(loser)
    .execute(&mut **tx)
    .await?;
    sqlx::query("UPDATE profile_showcase SET game_id=? WHERE game_id=?")
        .bind(winner)
        .bind(loser)
        .execute(&mut **tx)
        .await?;
    sqlx::query("UPDATE user_profile SET avatar_game_id=? WHERE avatar_game_id=?")
        .bind(winner)
        .bind(loser)
        .execute(&mut **tx)
        .await?;
    sqlx::query("UPDATE user_profile SET banner_game_id=? WHERE banner_game_id=?")
        .bind(winner)
        .bind(loser)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

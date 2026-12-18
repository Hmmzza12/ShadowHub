//! Canonical merge handling for provider-scoped achievement records.
//! Splits keep cached evidence on the original game because source ownership is ambiguous.

use sqlx::{Sqlite, Transaction};

pub(crate) async fn merge(
    transaction: &mut Transaction<'_, Sqlite>,
    winner: &str,
    loser: &str,
) -> Result<(), sqlx::Error> {
    // Profile identities remain distinct. Consent is revoked after identity changes.
    // A conflicting same-pack/profile binding requires user resolution, not silent merging.
    sqlx::query("UPDATE local_bindings SET game_id=?,enabled=0,grants_json='{}',generation=generation+1,status='identity_changed' WHERE game_id=?")
        .bind(winner).bind(loser).execute(&mut **transaction).await?;
    sqlx::query(
        "INSERT INTO achievement_provider_preferences(game_id,provider_id,updated_at) \
         SELECT ?,provider_id,updated_at FROM achievement_provider_preferences WHERE game_id=? \
         ON CONFLICT(game_id) DO NOTHING",
    )
    .bind(winner)
    .bind(loser)
    .execute(&mut **transaction)
    .await?;
    sqlx::query("DELETE FROM achievement_provider_preferences WHERE game_id=?")
        .bind(loser)
        .execute(&mut **transaction)
        .await?;

    sqlx::query(
        "INSERT INTO achievement_definitions \
         SELECT ?,provider_id,achievement_id,display_name,description,hidden,icon_url,icon_locked_url,icon_path,icon_locked_path,global_percent,observed_at \
         FROM achievement_definitions WHERE game_id=? AND true \
         ON CONFLICT(game_id,provider_id,achievement_id) DO UPDATE SET \
         description=COALESCE(achievement_definitions.description,excluded.description), \
         icon_url=COALESCE(achievement_definitions.icon_url,excluded.icon_url), \
         icon_locked_url=COALESCE(achievement_definitions.icon_locked_url,excluded.icon_locked_url), \
         icon_path=COALESCE(achievement_definitions.icon_path,excluded.icon_path), \
         icon_locked_path=COALESCE(achievement_definitions.icon_locked_path,excluded.icon_locked_path), \
         global_percent=COALESCE(achievement_definitions.global_percent,excluded.global_percent), \
         observed_at=MAX(achievement_definitions.observed_at,excluded.observed_at)",
    )
    .bind(winner)
    .bind(loser)
    .execute(&mut **transaction)
    .await?;
    sqlx::query(
        "INSERT INTO achievement_observations \
         SELECT ?,provider_id,achievement_id,evidence_kind,unlock_state,unlocked_at,progress_current,progress_target,observed_at \
         FROM achievement_observations WHERE game_id=? AND true \
         ON CONFLICT(game_id,provider_id,achievement_id,evidence_kind) DO UPDATE SET \
         unlock_state=CASE WHEN achievement_observations.unlock_state='unlocked' OR excluded.unlock_state='unlocked' THEN 'unlocked' ELSE excluded.unlock_state END, \
         unlocked_at=COALESCE(achievement_observations.unlocked_at,excluded.unlocked_at), \
         progress_current=COALESCE(achievement_observations.progress_current,excluded.progress_current), \
         progress_target=COALESCE(achievement_observations.progress_target,excluded.progress_target), \
         observed_at=MAX(achievement_observations.observed_at,excluded.observed_at)",
    )
    .bind(winner)
    .bind(loser)
    .execute(&mut **transaction)
    .await?;
    sqlx::query("UPDATE achievement_user_corrections SET game_id=? WHERE game_id=?")
        .bind(winner)
        .bind(loser)
        .execute(&mut **transaction)
        .await?;
    sqlx::query("UPDATE local_achievement_rules SET game_id=? WHERE game_id=?")
        .bind(winner)
        .bind(loser)
        .execute(&mut **transaction)
        .await?;
    sqlx::query(
        "INSERT INTO achievement_sync_state \
         SELECT ?,provider_id,state,completeness,error_code,error_message,last_attempt_at,last_success_at,updated_at \
         FROM achievement_sync_state WHERE game_id=? AND true \
         ON CONFLICT(game_id,provider_id) DO UPDATE SET \
         state=CASE WHEN excluded.updated_at>achievement_sync_state.updated_at THEN excluded.state ELSE achievement_sync_state.state END, \
         completeness=CASE WHEN excluded.updated_at>achievement_sync_state.updated_at THEN excluded.completeness ELSE achievement_sync_state.completeness END, \
         error_code=CASE WHEN excluded.updated_at>achievement_sync_state.updated_at THEN excluded.error_code ELSE achievement_sync_state.error_code END, \
         error_message=CASE WHEN excluded.updated_at>achievement_sync_state.updated_at THEN excluded.error_message ELSE achievement_sync_state.error_message END, \
         last_attempt_at=MAX(achievement_sync_state.last_attempt_at,excluded.last_attempt_at), \
         last_success_at=MAX(achievement_sync_state.last_success_at,excluded.last_success_at), \
         updated_at=MAX(achievement_sync_state.updated_at,excluded.updated_at)",
    )
    .bind(winner)
    .bind(loser)
    .execute(&mut **transaction)
    .await?;
    // What the person tracks themselves moves with the game; the winner keeps its own on a clash.
    for statement in [
        "INSERT OR IGNORE INTO achievement_custom_definitions          SELECT ?,achievement_id,display_name,description,hidden,icon_kind,icon_ref,position,created_at,updated_at          FROM achievement_custom_definitions WHERE game_id=?",
        "INSERT OR IGNORE INTO achievement_manual_unlocks          SELECT ?,source,achievement_id,unlocked_at,created_at,updated_at FROM achievement_manual_unlocks WHERE game_id=?",
        "INSERT OR IGNORE INTO achievement_unlock_notices          SELECT ?,achievement_id,notified_at FROM achievement_unlock_notices WHERE game_id=?",
        // Which RPCS3 trophy set or RetroAchievements game it is: the winner keeps its own on a clash.
        "INSERT OR IGNORE INTO rpcs3_trophy_matches          SELECT ?,np_comm_id,method,matched_at FROM rpcs3_trophy_matches WHERE game_id=?",
        "INSERT OR IGNORE INTO retro_achievements_matches          SELECT ?,ra_game_id,ra_title,console_id,method,matched_at FROM retro_achievements_matches WHERE game_id=?",
        "INSERT OR IGNORE INTO achievement_item_extras          SELECT ?,provider_id,achievement_id,grade,points,hardcore_unlocked_at,observed_at FROM achievement_item_extras WHERE game_id=?",
    ] {
        sqlx::query(statement)
            .bind(winner)
            .bind(loser)
            .execute(&mut **transaction)
            .await?;
    }
    // The winner's summary is worked out again the next time its achievements are read.
    sqlx::query("DELETE FROM achievement_game_summary WHERE game_id IN (?,?)")
        .bind(winner)
        .bind(loser)
        .execute(&mut **transaction)
        .await?;
    for statement in [
        "DELETE FROM achievement_manual_unlocks WHERE game_id=?",
        "DELETE FROM achievement_custom_definitions WHERE game_id=?",
        "DELETE FROM achievement_unlock_notices WHERE game_id=?",
        "DELETE FROM rpcs3_trophy_matches WHERE game_id=?",
        "DELETE FROM retro_achievements_matches WHERE game_id=?",
        "DELETE FROM achievement_item_extras WHERE game_id=?",
        "DELETE FROM achievement_sync_state WHERE game_id=?",
        "DELETE FROM achievement_observations WHERE game_id=?",
        "DELETE FROM achievement_definitions WHERE game_id=?",
    ] {
        sqlx::query(statement)
            .bind(loser)
            .execute(&mut **transaction)
            .await?;
    }
    Ok(())
}

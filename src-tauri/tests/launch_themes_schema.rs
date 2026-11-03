use sqlx::sqlite::SqliteConnectOptions;

#[tokio::test]
async fn migration_017_maps_phase_five_presets_and_keeps_the_sync_timestamp() {
    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(SqliteConnectOptions::new().in_memory(true))
        .await
        .unwrap();
    sqlx::raw_sql(include_str!("../migrations/0006_presentation_settings.sql"))
        .execute(&pool)
        .await
        .unwrap();

    for (stored, expected) in [
        ("shadow-dark", "obsidian"),
        ("shadow-light", "obsidian"),
        ("console-blue", "aurora"),
        ("console-green", "obsidian"),
        ("my-custom-theme", "my-custom-theme"),
    ] {
        sqlx::query("UPDATE presentation_settings SET theme_id=?, updated_at=1234")
            .bind(stored)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::raw_sql(include_str!("../migrations/0017_launch_themes.sql"))
            .execute(&pool)
            .await
            .unwrap();
        let (theme, updated_at): (String, i64) =
            sqlx::query_as("SELECT theme_id, updated_at FROM presentation_settings")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(theme, expected, "{stored}");
        assert_eq!(
            updated_at, 1234,
            "{stored}: the rename must not win a sync merge"
        );
    }
}

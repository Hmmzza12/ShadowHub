use shadow_hub_lib::{
    infrastructure::storage::StoragePaths,
    persistence::{Database, ScanRunStore},
};
use tempfile::TempDir;

/// A failed store keeps its last games; the status says when its last good scan finished.
#[tokio::test]
async fn latest_status_carries_the_last_completed_scan_time() {
    let temporary = TempDir::new().unwrap();
    let root = temporary.path().to_path_buf();
    let paths = StoragePaths {
        database: root.join("shadow-hub.db"),
        logs: root.join("logs"),
        backups: root.join("backups"),
        temp: root.join("temp"),
        webview: root.join("webview"),
        root,
    };
    std::fs::create_dir_all(&paths.backups).unwrap();
    let database = Database::initialize(&paths).await.unwrap();
    for statement in [
        "INSERT INTO source_instances (id,source_type_id,display_name,enabled,created_at,updated_at) VALUES('steam-main','steam','Steam',1,1,1)",
        "INSERT INTO source_instances (id,source_type_id,display_name,enabled,created_at,updated_at) VALUES('gog-main','gog','GOG',1,1,1)",
        // Steam: completed at 2000, partial at 3000, then failed at 5000.
        "INSERT INTO scan_runs (id,source_instance_id,status,created_at,started_at,finished_at) VALUES('s1','steam-main','completed',1000,1000,2000)",
        "INSERT INTO scan_runs (id,source_instance_id,status,created_at,started_at,finished_at) VALUES('s2','steam-main','partial',2500,2500,3000)",
        "INSERT INTO scan_runs (id,source_instance_id,status,created_at,started_at,finished_at,error_code,error_message) VALUES('s3','steam-main','failed',4000,4000,5000,'E','Failed.')",
        // GOG never completed.
        "INSERT INTO scan_runs (id,source_instance_id,status,created_at,started_at,finished_at,error_code,error_message) VALUES('g1','gog-main','failed',4000,4000,4500,'E','Failed.')",
    ] {
        sqlx::query(statement)
            .execute(database.pool())
            .await
            .unwrap();
    }
    let statuses = ScanRunStore::new(database.pool().clone())
        .latest_by_source()
        .await
        .unwrap();
    let times: Vec<_> = statuses
        .iter()
        .map(|status| (status.source_instance_id.as_str(), status.last_completed_at))
        .collect();
    assert_eq!(times, [("gog-main", None), ("steam-main", Some(3000))]);
}

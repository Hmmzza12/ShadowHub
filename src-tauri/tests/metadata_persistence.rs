use shadow_hub_lib::{
    domain::{ExternalIdentifier, FieldUpdate, MetadataPatch},
    infrastructure::storage::StoragePaths,
    persistence::{
        identity::IdentityStore, metadata::MetadataStore, metadata_snapshot::CollectionEntry,
        Database,
    },
};

async fn fixture() -> (tempfile::TempDir, Database, MetadataStore) {
    let temp = tempfile::tempdir().unwrap();
    let r = temp.path();
    let paths = StoragePaths {
        root: r.into(),
        database: r.join("db"),
        logs: r.join("logs"),
        backups: r.join("backups"),
        temp: r.join("temp"),
        webview: r.join("webview"),
    };
    let db = Database::initialize(&paths).await.unwrap();
    let store = MetadataStore(db.pool().clone());
    (temp, db, store)
}
#[tokio::test]
async fn provider_omission_and_refresh_never_replace_user_values_or_clears() {
    let (_temp, _db, s) = fixture().await;
    let g = s.add_manual("Game").await.unwrap();
    let matched = s
        .choose_match(&g, "igdb", Some("1"), true, None)
        .await
        .unwrap();
    let mut p = MetadataPatch::default();
    p.fields
        .insert("summary".into(), FieldUpdate::Set("\"First\"".into()));
    s.apply(&matched, p.clone()).await.unwrap();
    let d = s.details(&g).await.unwrap();
    assert_eq!(d.fields[0].provenance_kind, "provider");
    s.apply(&matched, MetadataPatch::default()).await.unwrap();
    assert_eq!(
        s.details(&g).await.unwrap().fields[0].value_json.as_deref(),
        Some("\"First\"")
    );
    let revision = s.details(&g).await.unwrap().revision;
    s.correct(&g, "summary", Some("\"Mine\""), revision)
        .await
        .unwrap();
    s.apply(&matched, p.clone()).await.unwrap();
    assert_eq!(
        s.details(&g).await.unwrap().fields[0].value_json.as_deref(),
        Some("\"Mine\"")
    );
    let revision = s.details(&g).await.unwrap().revision;
    s.correct(&g, "summary", None, revision).await.unwrap();
    s.apply(&matched, p).await.unwrap();
    let d = s.details(&g).await.unwrap();
    assert_eq!(d.fields[0].value_json, None);
    assert_eq!(d.fields[0].provenance_kind, "user");
    assert_eq!(d.audit.len(), 2);
}
#[tokio::test]
async fn manual_removal_and_stale_fetch_cannot_restore_old_match() {
    let (_temp, _db, s) = fixture().await;
    let g = s.add_manual("Game").await.unwrap();
    let selected = s
        .choose_match(&g, "igdb", Some("1"), true, None)
        .await
        .unwrap();
    let removed = s.choose_match(&g, "igdb", None, true, None).await.unwrap();
    assert!(removed.disabled);
    assert!(s.apply(&selected, MetadataPatch::default()).await.is_err());
    assert!(s
        .choose_match(&g, "igdb", Some("1"), false, None)
        .await
        .is_err());
}
#[tokio::test]
async fn collection_is_not_ownership_and_conflicts_remain_auditable_after_merge() {
    let (_temp, db, s) = fixture().await;
    let a = s.add_manual("A").await.unwrap();
    let b = s.add_manual("B").await.unwrap();
    let rev = s.details(&a).await.unwrap().revision;
    s.collection(
        CollectionEntry {
            game_id: a.clone(),
            favorite: true,
            status: Some("completed".into()),
            hidden: false,
            updated_at: 0,
        },
        rev,
    )
    .await
    .unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM game_sources")
            .fetch_one(db.pool())
            .await
            .unwrap(),
        0
    );
    let rev = s.details(&a).await.unwrap().revision;
    s.correct(&a, "summary", Some("\"Winner\""), rev)
        .await
        .unwrap();
    let rev = s.details(&b).await.unwrap().revision;
    s.correct(&b, "summary", Some("\"Other user value\""), rev)
        .await
        .unwrap();
    let rev = s.details(&a).await.unwrap().revision;
    IdentityStore::new(db.pool().clone())
        .merge(vec![a.clone(), b], rev as u64)
        .await
        .unwrap();
    let d = s.details(&a).await.unwrap();
    assert_eq!(d.fields[0].value_json.as_deref(), Some("\"Winner\""));
    assert!(d.collection.unwrap().favorite);
    assert!(d
        .audit
        .iter()
        .any(|a| a.payload_json.contains("Other user value")));
    let svc = shadow_hub_lib::application::LibrarySnapshotService::new(&db);
    assert!(svc.export_json().await.is_ok());
}
#[tokio::test]
async fn reliable_source_identity_attaches_to_existing_wishlist_record() {
    use shadow_hub_lib::{
        domain::{OwnershipState, ScanContext, ScanObservation, SourceGameRef},
        persistence::LibraryStore,
    };
    let (_temp, db, s) = fixture().await;
    let g = s.add_manual("Confirmed catalogue").await.unwrap();
    let m = s
        .choose_match(&g, "igdb", Some("1"), true, None)
        .await
        .unwrap();
    let evidence = ExternalIdentifier {
        namespace: "steam:appid".into(),
        value: "620".into(),
    };
    s.apply(
        &m,
        MetadataPatch {
            identifiers: vec![evidence.clone()],
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let library = LibraryStore::new(db.pool().clone());
    library
        .register_source(&"steam:test".into(), &"steam".into(), "Steam")
        .await
        .unwrap();
    library
        .ingest_batch(
            ScanContext::default()
                .batch(vec![ScanObservation {
                    game: SourceGameRef {
                        source_instance_id: "steam:test".into(),
                        source_game_id: "620".into(),
                    },
                    title: Some("Imported title".into()),
                    identifiers: vec![evidence],
                    ownership: OwnershipState::Owned,
                    installations: vec![],
                    reported_playtime_ms: None,
                    reported_last_played_at: None,
                }])
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT game_id FROM game_sources")
            .fetch_one(db.pool())
            .await
            .unwrap(),
        g
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM games")
            .fetch_one(db.pool())
            .await
            .unwrap(),
        1
    );
    assert_eq!(s.details(&g).await.unwrap().title, "Confirmed catalogue");
}

#[tokio::test]
async fn filters_are_bound_and_split_keeps_personal_state_on_original() {
    use shadow_hub_lib::persistence::{LibraryPageRequest, LibraryStore};
    let (_temp, db, s) = fixture().await;
    let g = s.add_manual("Quoted ' % Ω").await.unwrap();
    sqlx::query("INSERT INTO source_instances VALUES('s','fixture','Fixture',1,1,1)")
        .execute(db.pool())
        .await
        .unwrap();
    for id in ["a", "b"] {
        sqlx::query("INSERT INTO game_sources(id,game_id,source_instance_id,external_id,ownership_status,first_seen_at,last_seen_at) VALUES(?,?,'s',?,'owned',1,1)").bind(id).bind(&g).bind(id).execute(db.pool()).await.unwrap();
    }
    let d = s.details(&g).await.unwrap();
    s.collection(
        CollectionEntry {
            game_id: g.clone(),
            favorite: true,
            status: Some("playing".into()),
            hidden: false,
            updated_at: 0,
        },
        d.revision,
    )
    .await
    .unwrap();
    let library = LibraryStore::new(db.pool().clone());
    let page = library
        .page(
            LibraryPageRequest::new(0, 100)
                .unwrap()
                .filtered("favorites", "' %")
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(page.total, 1);
    assert!(page.items[0].favorite);
    assert_eq!(
        library
            .page(
                LibraryPageRequest::new(0, 100)
                    .unwrap()
                    .filtered("owned", "x' OR 1=1 --")
                    .unwrap()
            )
            .await
            .unwrap()
            .total,
        0
    );
    let d = s.details(&g).await.unwrap();
    let split = IdentityStore::new(db.pool().clone())
        .split(&g, vec!["b".into()], d.revision as u64)
        .await
        .unwrap();
    assert_eq!(
        s.details(&g)
            .await
            .unwrap()
            .collection
            .unwrap()
            .status
            .as_deref(),
        Some("playing")
    );
    assert!(s.details(&split).await.unwrap().collection.is_none());
    let d = s.details(&g).await.unwrap();
    let mut c = d.collection.unwrap();
    c.hidden = true;
    s.collection(c, d.revision).await.unwrap();
    assert_eq!(
        library
            .page(
                LibraryPageRequest::new(0, 100)
                    .unwrap()
                    .filtered("hidden", "")
                    .unwrap()
            )
            .await
            .unwrap()
            .total,
        1
    );
    assert_eq!(
        library
            .page(LibraryPageRequest::new(0, 100).unwrap())
            .await
            .unwrap()
            .total,
        1
    );
}

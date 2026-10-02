-- Additive only. Save contents never enter SQLite.
CREATE TABLE save_settings (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    auto_backup INTEGER NOT NULL DEFAULT 1 CHECK(auto_backup IN (0,1)),
    keep_latest INTEGER NOT NULL DEFAULT 10 CHECK(keep_latest BETWEEN 2 AND 1000),
    daily_days INTEGER NOT NULL DEFAULT 30 CHECK(daily_days BETWEEN 0 AND 3650),
    cap_bytes INTEGER CHECK(cap_bytes IS NULL OR cap_bytes>=1048576)
);
INSERT INTO save_settings(singleton) VALUES(1);
CREATE TABLE save_profiles (
    id TEXT PRIMARY KEY,
    game_id TEXT NOT NULL REFERENCES games(id) ON DELETE RESTRICT,
    game_source_id TEXT REFERENCES game_sources(id) ON DELETE SET NULL,
    name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
    active INTEGER NOT NULL CHECK(active IN (0,1)),
    auto_backup INTEGER NOT NULL CHECK(auto_backup IN (0,1)),
    created_at INTEGER NOT NULL CHECK(created_at>=0)
);
CREATE INDEX save_profiles_game ON save_profiles(game_id,id);
CREATE TABLE save_roots (
    id TEXT PRIMARY KEY,
    profile_id TEXT NOT NULL REFERENCES save_profiles(id) ON DELETE RESTRICT,
    path TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('file','directory')),
    identity TEXT NOT NULL,
    origin TEXT NOT NULL,
    confidence TEXT NOT NULL CHECK(confidence IN ('user','exact_definition')),
    filters_json TEXT NOT NULL CHECK(json_valid(filters_json))
);
CREATE INDEX save_roots_profile ON save_roots(profile_id,id);
CREATE TABLE save_snapshots (
    id TEXT PRIMARY KEY,
    profile_id TEXT NOT NULL REFERENCES save_profiles(id) ON DELETE RESTRICT,
    created_at INTEGER NOT NULL CHECK(created_at>=0),
    reason TEXT NOT NULL CHECK(reason IN ('manual','post_session','pre_restore','external')),
    parent_id TEXT,
    content_hash TEXT NOT NULL CHECK(length(content_hash)=64),
    manifest_json TEXT NOT NULL CHECK(json_valid(manifest_json)),
    total_bytes INTEGER NOT NULL CHECK(total_bytes>=0),
    changed_files INTEGER NOT NULL CHECK(changed_files>=0),
    pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0,1)),
    state TEXT NOT NULL DEFAULT 'available' CHECK(state IN ('available','missing','corrupt','pruned'))
);
CREATE INDEX save_snapshots_profile_time ON save_snapshots(profile_id,created_at DESC,id);
CREATE TABLE save_snapshot_files (
    snapshot_id TEXT NOT NULL REFERENCES save_snapshots(id) ON DELETE CASCADE,
    root_id TEXT NOT NULL,
    relative_path TEXT NOT NULL,
    content_hash TEXT NOT NULL CHECK(length(content_hash)=64),
    byte_count INTEGER NOT NULL CHECK(byte_count>=0),
    PRIMARY KEY(snapshot_id,root_id,relative_path)
);
CREATE TABLE save_restore_jobs (
    id TEXT PRIMARY KEY,
    profile_id TEXT NOT NULL REFERENCES save_profiles(id) ON DELETE RESTRICT,
    snapshot_id TEXT NOT NULL REFERENCES save_snapshots(id) ON DELETE RESTRICT,
    safety_id TEXT NOT NULL REFERENCES save_snapshots(id) ON DELETE RESTRICT,
    created_at INTEGER NOT NULL CHECK(created_at>=0),
    state TEXT NOT NULL CHECK(state IN ('prepared','applying','completed','rolled_back','needs_recovery')),
    journal_json TEXT NOT NULL CHECK(json_valid(journal_json)),
    error_code TEXT
);
CREATE INDEX save_restore_jobs_profile ON save_restore_jobs(profile_id,created_at DESC);
CREATE UNIQUE INDEX save_restore_one_active ON save_restore_jobs(profile_id)
    WHERE state IN ('prepared','applying','needs_recovery');

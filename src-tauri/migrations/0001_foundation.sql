CREATE TABLE library_meta (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    dataset_id TEXT NOT NULL UNIQUE CHECK (length(trim(dataset_id)) > 0),
    library_revision INTEGER NOT NULL DEFAULT 0 CHECK (library_revision >= 0),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL CHECK (updated_at >= created_at)
) STRICT;

CREATE TABLE games (
    id TEXT PRIMARY KEY CHECK (length(trim(id)) > 0),
    title TEXT NOT NULL CHECK (length(trim(title)) > 0),
    title_sort TEXT NOT NULL CHECK (length(trim(title_sort)) > 0),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL CHECK (updated_at >= created_at)
) STRICT;

CREATE TABLE source_instances (
    id TEXT PRIMARY KEY CHECK (length(trim(id)) > 0),
    source_type_id TEXT NOT NULL CHECK (length(trim(source_type_id)) > 0),
    display_name TEXT NOT NULL CHECK (length(trim(display_name)) > 0),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL CHECK (updated_at >= created_at)
) STRICT;

CREATE TABLE game_sources (
    id TEXT PRIMARY KEY CHECK (length(trim(id)) > 0),
    game_id TEXT NOT NULL REFERENCES games(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    source_instance_id TEXT NOT NULL REFERENCES source_instances(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    external_id TEXT NOT NULL CHECK (length(trim(external_id)) > 0),
    ownership_status TEXT NOT NULL DEFAULT 'unknown'
        CHECK (ownership_status IN ('unknown', 'owned', 'accessible')),
    first_seen_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL CHECK (last_seen_at >= first_seen_at),
    UNIQUE (source_instance_id, external_id)
) STRICT;

CREATE TABLE installations (
    id TEXT PRIMARY KEY CHECK (length(trim(id)) > 0),
    game_source_id TEXT NOT NULL REFERENCES game_sources(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    location_key TEXT NOT NULL CHECK (length(trim(location_key)) > 0),
    state TEXT NOT NULL CHECK (state IN ('unknown', 'installed', 'not_installed')),
    install_path TEXT CHECK (install_path IS NULL OR length(trim(install_path)) > 0),
    discovered_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL CHECK (updated_at >= discovered_at),
    UNIQUE (game_source_id, location_key)
) STRICT;

CREATE TABLE field_provenance (
    game_id TEXT NOT NULL REFERENCES games(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    field_name TEXT NOT NULL CHECK (length(trim(field_name)) > 0),
    provenance_kind TEXT NOT NULL CHECK (provenance_kind IN ('user', 'source', 'provider', 'system')),
    game_source_id TEXT REFERENCES game_sources(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    provider_id TEXT CHECK (provider_id IS NULL OR length(trim(provider_id)) > 0),
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (game_id, field_name),
    CHECK (
        (provenance_kind = 'source' AND game_source_id IS NOT NULL AND provider_id IS NULL)
        OR (provenance_kind = 'provider' AND game_source_id IS NULL AND provider_id IS NOT NULL)
        OR (provenance_kind IN ('user', 'system') AND game_source_id IS NULL AND provider_id IS NULL)
    )
) STRICT;

CREATE TABLE play_sessions (
    id TEXT PRIMARY KEY CHECK (length(trim(id)) > 0),
    game_id TEXT NOT NULL REFERENCES games(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    started_at INTEGER NOT NULL,
    ended_at INTEGER CHECK (ended_at IS NULL OR ended_at >= started_at),
    created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE scan_runs (
    id TEXT PRIMARY KEY CHECK (length(trim(id)) > 0),
    source_instance_id TEXT NOT NULL REFERENCES source_instances(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'partial', 'failed', 'cancelled')),
    created_at INTEGER NOT NULL,
    started_at INTEGER,
    finished_at INTEGER,
    error_message TEXT CHECK (error_message IS NULL OR length(trim(error_message)) > 0),
    CHECK (started_at IS NULL OR started_at >= created_at),
    CHECK (finished_at IS NULL OR (started_at IS NOT NULL AND finished_at >= started_at)),
    CHECK (
        (status = 'queued' AND started_at IS NULL AND finished_at IS NULL)
        OR (status = 'running' AND started_at IS NOT NULL AND finished_at IS NULL)
        OR (status IN ('succeeded', 'partial', 'failed', 'cancelled') AND started_at IS NOT NULL AND finished_at IS NOT NULL)
    )
) STRICT;

CREATE INDEX ix_games_title_sort_id ON games(title_sort, id);
CREATE INDEX ix_game_sources_game_id ON game_sources(game_id);
CREATE INDEX ix_game_sources_source_instance_game ON game_sources(source_instance_id, game_id);
CREATE INDEX ix_installations_state_game_source ON installations(state, game_source_id);
CREATE INDEX ix_play_sessions_game_started ON play_sessions(game_id, started_at);
CREATE INDEX ix_scan_runs_source_started ON scan_runs(source_instance_id, started_at);
CREATE UNIQUE INDEX ux_scan_runs_active_source
    ON scan_runs(source_instance_id)
    WHERE status IN ('queued', 'running');

CREATE VIEW schema_version AS
SELECT COALESCE(MAX(version), 0) AS version
FROM _sqlx_migrations
WHERE success = TRUE;

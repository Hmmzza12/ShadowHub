-- Additive Phase 4 storage. Ownership and installations remain source facts.
CREATE TABLE collection_entries (
    game_id TEXT PRIMARY KEY REFERENCES games(id) ON DELETE RESTRICT,
    favorite INTEGER NOT NULL DEFAULT 0 CHECK (favorite IN (0,1)),
    status TEXT CHECK (status IN ('wanted','backlog','playing','completed')),
    hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0,1)),
    updated_at INTEGER NOT NULL CHECK (updated_at >= 0)
) STRICT;
CREATE INDEX ix_collection_status ON collection_entries(status,game_id);

CREATE TABLE provider_matches (
    game_id TEXT NOT NULL REFERENCES games(id) ON DELETE RESTRICT,
    provider_id TEXT NOT NULL CHECK (length(provider_id) BETWEEN 1 AND 128),
    match_id TEXT CHECK (length(match_id) BETWEEN 1 AND 512),
    manual INTEGER NOT NULL CHECK (manual IN (0,1)),
    disabled INTEGER NOT NULL CHECK (disabled IN (0,1)),
    updated_at INTEGER NOT NULL CHECK (updated_at >= 0),
    PRIMARY KEY(game_id,provider_id),
    CHECK ((disabled=1 AND match_id IS NULL AND manual=1) OR (disabled=0 AND match_id IS NOT NULL))
) STRICT;

CREATE TABLE catalogue_identifiers (
    game_id TEXT NOT NULL REFERENCES games(id) ON DELETE RESTRICT,
    namespace TEXT NOT NULL CHECK (length(namespace) BETWEEN 1 AND 128),
    value TEXT NOT NULL CHECK (length(value) BETWEEN 1 AND 512),
    PRIMARY KEY(game_id,namespace,value)
) STRICT;
CREATE INDEX ix_catalogue_identity ON catalogue_identifiers(namespace,value,game_id);

CREATE TABLE metadata_values (
    game_id TEXT NOT NULL,
    field_name TEXT NOT NULL,
    value_json TEXT CHECK (value_json IS NULL OR (json_valid(value_json) AND length(value_json)<=65536)),
    PRIMARY KEY(game_id,field_name),
    FOREIGN KEY(game_id,field_name) REFERENCES field_provenance(game_id,field_name) ON DELETE RESTRICT
) STRICT;

CREATE TABLE metadata_observations (
    game_id TEXT NOT NULL REFERENCES games(id) ON DELETE RESTRICT,
    provider_id TEXT NOT NULL CHECK (length(provider_id) BETWEEN 1 AND 128),
    match_id TEXT NOT NULL CHECK (length(match_id) BETWEEN 1 AND 512),
    field_name TEXT NOT NULL CHECK (length(field_name) BETWEEN 1 AND 128),
    value_json TEXT CHECK (value_json IS NULL OR (json_valid(value_json) AND length(value_json)<=65536)),
    observed_at INTEGER NOT NULL CHECK (observed_at >= 0),
    PRIMARY KEY(game_id,provider_id,field_name)
) STRICT;

CREATE TABLE artwork_assets (
    id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
    game_id TEXT NOT NULL REFERENCES games(id) ON DELETE RESTRICT,
    provider_id TEXT NOT NULL CHECK (length(provider_id) BETWEEN 1 AND 128),
    kind TEXT NOT NULL CHECK (kind IN ('cover','hero','logo','icon','screenshot')),
    source_url TEXT NOT NULL CHECK (length(source_url) BETWEEN 1 AND 4096),
    relative_path TEXT CHECK (length(relative_path) BETWEEN 1 AND 256),
    attribution TEXT NOT NULL CHECK (length(attribution) BETWEEN 1 AND 2048),
    selected INTEGER NOT NULL CHECK (selected IN (0,1)),
    manual INTEGER NOT NULL CHECK (manual IN (0,1)),
    updated_at INTEGER NOT NULL CHECK (updated_at>=0),
    UNIQUE(game_id,provider_id,kind,source_url)
) STRICT;
CREATE UNIQUE INDEX ux_artwork_selected ON artwork_assets(game_id,kind) WHERE selected=1 AND kind!='screenshot';
CREATE INDEX ix_artwork_game ON artwork_assets(game_id,kind,id);

CREATE TABLE metadata_refresh (
    game_id TEXT NOT NULL REFERENCES games(id) ON DELETE RESTRICT,
    provider_id TEXT NOT NULL CHECK (length(provider_id) BETWEEN 1 AND 128),
    state TEXT NOT NULL CHECK (state IN ('idle','running','completed','failed','cancelled','needs_match')),
    error_code TEXT CHECK (length(error_code) BETWEEN 1 AND 128),
    last_success_at INTEGER CHECK (last_success_at>=0),
    updated_at INTEGER NOT NULL CHECK (updated_at>=0),
    PRIMARY KEY(game_id,provider_id)
) STRICT;

-- Displaced user/provider values and identity choices are retained during merges.
CREATE TABLE metadata_audit (
    id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
    game_id TEXT NOT NULL REFERENCES games(id) ON DELETE RESTRICT,
    original_game_id TEXT NOT NULL CHECK (length(original_game_id) BETWEEN 1 AND 512),
    field_name TEXT NOT NULL CHECK (length(field_name) BETWEEN 1 AND 128),
    payload_json TEXT NOT NULL CHECK (json_valid(payload_json) AND length(payload_json)<=262144),
    recorded_at INTEGER NOT NULL CHECK (recorded_at>=0)
) STRICT;
CREATE INDEX ix_metadata_audit_game ON metadata_audit(game_id,recorded_at,id);

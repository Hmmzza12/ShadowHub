-- Association identity survives canonical merge/split operations.
ALTER TABLE game_sources ADD COLUMN reported_title TEXT;
ALTER TABLE game_sources ADD COLUMN matching_key TEXT;
UPDATE game_sources SET reported_title = (SELECT title FROM games WHERE games.id = game_sources.game_id);
CREATE INDEX ix_game_sources_matching_key ON game_sources(matching_key) WHERE matching_key IS NOT NULL;

CREATE TABLE source_identifiers (
    game_source_id TEXT NOT NULL REFERENCES game_sources(id) ON DELETE RESTRICT,
    namespace TEXT NOT NULL CHECK (length(trim(namespace)) > 0),
    value TEXT NOT NULL CHECK (length(trim(value)) > 0),
    PRIMARY KEY (game_source_id, namespace, value)
) STRICT;
CREATE INDEX ix_source_identifiers_match ON source_identifiers(namespace, value, game_source_id);

-- Pair order is canonical. User decisions take precedence over automatic evidence.
CREATE TABLE association_decisions (
    left_id TEXT NOT NULL REFERENCES game_sources(id) ON DELETE RESTRICT,
    right_id TEXT NOT NULL REFERENCES game_sources(id) ON DELETE RESTRICT,
    decision TEXT NOT NULL CHECK (decision IN ('merge', 'separate')),
    origin TEXT NOT NULL CHECK (origin IN ('user', 'automatic')),
    reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
    decided_at INTEGER NOT NULL CHECK (decided_at >= 0),
    PRIMARY KEY (left_id, right_id),
    CHECK (left_id < right_id),
    CHECK (decision != 'separate' OR origin = 'user')
) STRICT;
CREATE INDEX ix_association_decisions_right ON association_decisions(right_id);

-- Preserve displaced values and provenance, including competing user-authored titles.
CREATE TABLE merge_preserved_fields (
    id TEXT PRIMARY KEY,
    original_game_id TEXT NOT NULL,
    retained_game_id TEXT NOT NULL REFERENCES games(id) ON DELETE RESTRICT,
    field_name TEXT NOT NULL,
    value TEXT NOT NULL,
    provenance_kind TEXT NOT NULL CHECK (provenance_kind IN ('user', 'source', 'provider', 'system')),
    game_source_id TEXT REFERENCES game_sources(id) ON DELETE RESTRICT,
    provider_id TEXT,
    preserved_at INTEGER NOT NULL CHECK (preserved_at >= 0)
) STRICT;
CREATE INDEX ix_merge_preserved_fields_game ON merge_preserved_fields(retained_game_id);

-- Only non-secret scan-directory configuration belongs here.
CREATE TABLE source_scan_paths (
    source_instance_id TEXT NOT NULL REFERENCES source_instances(id) ON DELETE RESTRICT,
    path TEXT NOT NULL CHECK (length(trim(path)) > 0),
    PRIMARY KEY (source_instance_id, path)
) STRICT;

CREATE UNIQUE INDEX ux_game_sources_id_game ON game_sources(id, game_id);
CREATE TABLE preferred_game_sources (
    game_id TEXT PRIMARY KEY REFERENCES games(id) ON DELETE RESTRICT,
    game_source_id TEXT NOT NULL,
    FOREIGN KEY (game_source_id, game_id) REFERENCES game_sources(id, game_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

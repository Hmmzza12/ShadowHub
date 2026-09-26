-- Preserve legacy sessions verbatim; companion rows exist only for tracked sessions.
CREATE TABLE session_tracking (
    session_id TEXT PRIMARY KEY REFERENCES play_sessions(id) ON DELETE RESTRICT,
    game_source_id TEXT NOT NULL REFERENCES game_sources(id) ON DELETE RESTRICT,
    state TEXT NOT NULL CHECK (state IN ('running','completed','interrupted')),
    last_observed_at INTEGER NOT NULL CHECK (last_observed_at >= 0),
    end_reason TEXT CHECK (end_reason IS NULL OR length(trim(end_reason)) BETWEEN 1 AND 512),
    CHECK ((state = 'running' AND end_reason IS NULL) OR (state != 'running' AND end_reason IS NOT NULL))
) STRICT;
CREATE INDEX ix_session_tracking_source ON session_tracking(game_source_id);
CREATE UNIQUE INDEX ux_session_tracking_active_source ON session_tracking(game_source_id) WHERE state='running';

CREATE TABLE reported_playtime (
    game_source_id TEXT PRIMARY KEY REFERENCES game_sources(id) ON DELETE RESTRICT,
    reported_ms INTEGER NOT NULL CHECK (reported_ms BETWEEN 0 AND 3155760000000),
    observed_at INTEGER NOT NULL CHECK (observed_at >= 0),
    provenance TEXT NOT NULL CHECK (provenance='platform')
) STRICT;

CREATE TABLE playtime_corrections (
    id TEXT PRIMARY KEY CHECK (length(trim(id)) > 0),
    game_id TEXT NOT NULL REFERENCES games(id) ON DELETE RESTRICT,
    delta_ms INTEGER NOT NULL CHECK (delta_ms != 0 AND delta_ms BETWEEN -3155760000000 AND 3155760000000),
    reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 512),
    created_at INTEGER NOT NULL CHECK (created_at >= 0),
    reverses_id TEXT UNIQUE REFERENCES playtime_corrections(id) ON DELETE RESTRICT,
    CHECK (reverses_id IS NULL OR reverses_id != id)
) STRICT;
CREATE INDEX ix_playtime_corrections_game_created ON playtime_corrections(game_id,created_at,id);

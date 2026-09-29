-- Phase 7 achievement cache and hybrid provider evidence.
-- Credentials and cached image bytes deliberately remain outside SQLite.
CREATE TABLE achievement_providers (
    id TEXT PRIMARY KEY CHECK (length(trim(id)) BETWEEN 1 AND 128),
    display_name TEXT NOT NULL CHECK (length(trim(display_name)) BETWEEN 1 AND 128),
    provider_kind TEXT NOT NULL CHECK (provider_kind IN ('official','local')),
    updated_at INTEGER NOT NULL CHECK (updated_at >= 0)
) STRICT;

CREATE TABLE achievement_provider_preferences (
    game_id TEXT PRIMARY KEY REFERENCES games(id) ON DELETE RESTRICT,
    provider_id TEXT REFERENCES achievement_providers(id) ON DELETE RESTRICT,
    updated_at INTEGER NOT NULL CHECK (updated_at >= 0)
) STRICT;
CREATE INDEX ix_achievement_preferences_provider
    ON achievement_provider_preferences(provider_id, game_id);

CREATE TABLE achievement_definitions (
    game_id TEXT NOT NULL REFERENCES games(id) ON DELETE RESTRICT,
    provider_id TEXT NOT NULL REFERENCES achievement_providers(id) ON DELETE RESTRICT,
    achievement_id TEXT NOT NULL CHECK (length(trim(achievement_id)) BETWEEN 1 AND 512),
    display_name TEXT NOT NULL CHECK (length(trim(display_name)) BETWEEN 1 AND 512),
    description TEXT CHECK (description IS NULL OR length(description) <= 4096),
    hidden INTEGER NOT NULL CHECK (hidden IN (0, 1)),
    icon_url TEXT CHECK (icon_url IS NULL OR length(icon_url) BETWEEN 1 AND 4096),
    icon_locked_url TEXT CHECK (icon_locked_url IS NULL OR length(icon_locked_url) BETWEEN 1 AND 4096),
    icon_path TEXT CHECK (icon_path IS NULL OR length(icon_path) BETWEEN 1 AND 256),
    icon_locked_path TEXT CHECK (icon_locked_path IS NULL OR length(icon_locked_path) BETWEEN 1 AND 256),
    global_percent REAL CHECK (global_percent IS NULL OR global_percent BETWEEN 0.0 AND 100.0),
    observed_at INTEGER NOT NULL CHECK (observed_at >= 0),
    PRIMARY KEY (game_id, provider_id, achievement_id)
) STRICT;
CREATE INDEX ix_achievement_definitions_game_provider
    ON achievement_definitions(game_id, provider_id, hidden, achievement_id);

CREATE TABLE achievement_observations (
    game_id TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    achievement_id TEXT NOT NULL,
    evidence_kind TEXT NOT NULL CHECK (evidence_kind IN ('official','local')),
    unlock_state TEXT NOT NULL CHECK (unlock_state IN ('unknown','locked','unlocked')),
    unlocked_at INTEGER CHECK (unlocked_at IS NULL OR unlocked_at >= 0),
    progress_current REAL CHECK (progress_current IS NULL OR progress_current >= 0.0),
    progress_target REAL CHECK (progress_target IS NULL OR progress_target > 0.0),
    observed_at INTEGER NOT NULL CHECK (observed_at >= 0),
    PRIMARY KEY (game_id, provider_id, achievement_id, evidence_kind),
    FOREIGN KEY (game_id, provider_id, achievement_id)
        REFERENCES achievement_definitions(game_id, provider_id, achievement_id)
        ON DELETE RESTRICT,
    CHECK (unlocked_at IS NULL OR unlock_state = 'unlocked'),
    CHECK (progress_current IS NULL OR progress_target IS NOT NULL),
    CHECK (progress_current IS NULL OR progress_current <= progress_target)
) STRICT;
CREATE INDEX ix_achievement_observations_progress
    ON achievement_observations(game_id, provider_id, unlock_state, achievement_id);

CREATE TABLE achievement_sync_state (
    game_id TEXT NOT NULL REFERENCES games(id) ON DELETE RESTRICT,
    provider_id TEXT NOT NULL REFERENCES achievement_providers(id) ON DELETE RESTRICT,
    state TEXT NOT NULL CHECK (state IN ('idle','running','completed','incomplete','unavailable','failed','cancelled')),
    completeness TEXT NOT NULL CHECK (completeness IN ('none','partial','complete')),
    error_code TEXT CHECK (error_code IS NULL OR length(error_code) BETWEEN 1 AND 128),
    error_message TEXT CHECK (error_message IS NULL OR length(error_message) BETWEEN 1 AND 1024),
    last_attempt_at INTEGER CHECK (last_attempt_at IS NULL OR last_attempt_at >= 0),
    last_success_at INTEGER CHECK (last_success_at IS NULL OR last_success_at >= 0),
    updated_at INTEGER NOT NULL CHECK (updated_at >= 0),
    PRIMARY KEY (game_id, provider_id),
    CHECK ((state IN ('failed','unavailable') AND error_code IS NOT NULL) OR state NOT IN ('failed','unavailable'))
) STRICT;
CREATE INDEX ix_achievement_sync_state_status
    ON achievement_sync_state(state, updated_at, game_id, provider_id);

CREATE TABLE achievement_user_corrections (
    id TEXT PRIMARY KEY CHECK (length(trim(id)) BETWEEN 1 AND 128),
    game_id TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    achievement_id TEXT NOT NULL,
    unlock_state TEXT NOT NULL CHECK (unlock_state IN ('locked','unlocked')),
    reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 512),
    created_at INTEGER NOT NULL CHECK (created_at >= 0),
    reverses_id TEXT UNIQUE REFERENCES achievement_user_corrections(id) ON DELETE RESTRICT,
    FOREIGN KEY (game_id, provider_id, achievement_id)
        REFERENCES achievement_definitions(game_id, provider_id, achievement_id)
        ON DELETE RESTRICT,
    CHECK (reverses_id IS NULL OR reverses_id != id)
) STRICT;
CREATE INDEX ix_achievement_corrections_lookup
    ON achievement_user_corrections(game_id, provider_id, achievement_id, created_at, id);

CREATE TABLE local_achievement_rules (
    id TEXT PRIMARY KEY CHECK (length(trim(id)) BETWEEN 1 AND 128),
    game_id TEXT NOT NULL REFERENCES games(id) ON DELETE RESTRICT,
    provider_id TEXT NOT NULL REFERENCES achievement_providers(id) ON DELETE RESTRICT,
    achievement_id TEXT NOT NULL CHECK (length(trim(achievement_id)) BETWEEN 1 AND 512),
    rule_kind TEXT NOT NULL CHECK (rule_kind = 'json_scalar'),
    evidence_path TEXT NOT NULL CHECK (length(trim(evidence_path)) BETWEEN 1 AND 32768),
    configuration_json TEXT NOT NULL
        CHECK (json_valid(configuration_json) AND json_type(configuration_json) = 'object' AND length(configuration_json) <= 16384),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    approved_at INTEGER NOT NULL CHECK (approved_at >= 0),
    created_at INTEGER NOT NULL CHECK (created_at >= 0),
    updated_at INTEGER NOT NULL CHECK (updated_at >= created_at),
    UNIQUE (game_id, provider_id, achievement_id, id),
    FOREIGN KEY (game_id, provider_id, achievement_id)
        REFERENCES achievement_definitions(game_id, provider_id, achievement_id)
        ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_local_achievement_rules_game
    ON local_achievement_rules(game_id, provider_id, enabled, id);

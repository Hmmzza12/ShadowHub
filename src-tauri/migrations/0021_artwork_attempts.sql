-- Additive: when automatic art last looked at a game per provider, so a game whose art is
-- missing everywhere is not asked again on every pass (retried after a week).
CREATE TABLE artwork_attempts (
    game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    provider_id TEXT NOT NULL CHECK (length(provider_id) BETWEEN 1 AND 128),
    attempted_at INTEGER NOT NULL CHECK (attempted_at >= 0),
    PRIMARY KEY (game_id, provider_id)
) STRICT;

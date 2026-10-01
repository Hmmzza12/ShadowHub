-- Additive consent/audit data. Official achievement records are untouched.
CREATE TABLE local_packs (
    id TEXT PRIMARY KEY,
    current_version INTEGER NOT NULL CHECK(current_version > 0),
    removed INTEGER NOT NULL DEFAULT 0 CHECK(removed IN (0,1))
) STRICT;
CREATE TABLE local_pack_versions (
    pack_id TEXT NOT NULL REFERENCES local_packs(id),
    version INTEGER NOT NULL CHECK(version > 0),
    content_json TEXT NOT NULL CHECK(json_valid(content_json) AND length(content_json)<=524288),
    installed_at INTEGER NOT NULL CHECK(installed_at >= 0),
    PRIMARY KEY(pack_id,version)
) STRICT;
CREATE TABLE local_bindings (
    id TEXT PRIMARY KEY REFERENCES achievement_providers(id),
    pack_id TEXT NOT NULL REFERENCES local_packs(id),
    game_id TEXT NOT NULL REFERENCES games(id),
    profile TEXT NOT NULL CHECK(length(profile) BETWEEN 1 AND 80),
    enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
    grants_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(grants_json) AND json_type(grants_json)='object' AND length(grants_json)<=140000),
    generation INTEGER NOT NULL DEFAULT 1 CHECK(generation > 0),
    status TEXT NOT NULL DEFAULT 'ungranted' CHECK(length(status) BETWEEN 1 AND 80),
    last_evaluated_at INTEGER CHECK(last_evaluated_at IS NULL OR last_evaluated_at>=0),
    custom INTEGER NOT NULL DEFAULT 0 CHECK(custom IN(0,1)),
    UNIQUE(pack_id,game_id,profile)
) STRICT;
CREATE INDEX ix_local_bindings_game ON local_bindings(game_id,enabled,id);
CREATE TABLE local_evaluation_state (
    binding_id TEXT PRIMARY KEY REFERENCES local_bindings(id),
    fingerprint TEXT NOT NULL CHECK(length(fingerprint)=64),
    first_seen_at INTEGER NOT NULL CHECK(first_seen_at >= 0),
    last_seen_at INTEGER NOT NULL CHECK(last_seen_at >= first_seen_at),
    result_hash TEXT NOT NULL CHECK(length(result_hash)=64)
) STRICT;
CREATE TABLE local_unlock_audit (
    id TEXT PRIMARY KEY,
    binding_id TEXT NOT NULL REFERENCES local_bindings(id),
    achievement_id TEXT NOT NULL,
    pack_version INTEGER NOT NULL CHECK(pack_version>0),
    rule_version INTEGER NOT NULL CHECK(rule_version>0),
    evidence_hash TEXT NOT NULL CHECK(length(evidence_hash)=64),
    summary TEXT NOT NULL CHECK(length(summary) BETWEEN 1 AND 1024),
    observed_at INTEGER NOT NULL CHECK(observed_at>=0),
    UNIQUE(binding_id,achievement_id)
) STRICT;
CREATE INDEX ix_local_audit_binding ON local_unlock_audit(binding_id,observed_at,id);

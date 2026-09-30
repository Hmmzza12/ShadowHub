CREATE TABLE extension_settings (
    id TEXT PRIMARY KEY NOT NULL CHECK(length(id) BETWEEN 3 AND 80),
    manifest_json TEXT NOT NULL CHECK(json_valid(manifest_json) AND length(manifest_json) <= 32768),
    package_hash TEXT NOT NULL CHECK(length(package_hash) = 64),
    enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
    grants_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(grants_json) AND json_type(grants_json) = 'array'),
    settings_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(settings_json) AND json_type(settings_json) = 'object' AND length(settings_json) <= 32768),
    generation INTEGER NOT NULL DEFAULT 1 CHECK(generation > 0),
    failures INTEGER NOT NULL DEFAULT 0 CHECK(failures BETWEEN 0 AND 3),
    status TEXT NOT NULL DEFAULT 'disabled' CHECK(status IN ('disabled','ready','invalid','quarantined','restored')),
    error_code TEXT,
    updated_at INTEGER NOT NULL CHECK(updated_at >= 0)
) STRICT;

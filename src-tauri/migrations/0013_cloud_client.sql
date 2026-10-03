-- Optional transport state only. Never keys, bearer tokens, recovery material or payments.
CREATE TABLE cloud_account (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 endpoint TEXT NOT NULL, account_id TEXT NOT NULL, device_id TEXT NOT NULL,
 credential_ref TEXT NOT NULL, recovery_confirmed INTEGER NOT NULL DEFAULT 0 CHECK(recovery_confirmed IN(0,1)),
 created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE cloud_bindings (
 profile_id TEXT PRIMARY KEY REFERENCES save_profiles(id) ON DELETE CASCADE,
 remote_profile_id TEXT NOT NULL UNIQUE, root_map_json TEXT NOT NULL CHECK(json_valid(root_map_json)),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)),
 baseline_local_id TEXT, baseline_remote_id TEXT,
 remote_head TEXT, last_sync INTEGER,
 state TEXT NOT NULL DEFAULT 'not_uploaded' CHECK(state IN('not_uploaded','queued','uploading','synced','download_available','conflict','failed','deleted_remotely','entitlement_inactive','offline','paused')),
 error_code TEXT
) STRICT;
CREATE TABLE cloud_jobs (
 profile_id TEXT PRIMARY KEY REFERENCES cloud_bindings(profile_id) ON DELETE CASCADE,
 id TEXT NOT NULL UNIQUE,
 action TEXT NOT NULL CHECK(action IN('sync','keep_local','use_cloud','keep_both')),
 review_local_id TEXT, review_remote_id TEXT,
 state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN('queued','running','paused','failed')),
 attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5),
 next_attempt INTEGER NOT NULL DEFAULT 0,
 transfer_json TEXT CHECK(transfer_json IS NULL OR (json_valid(transfer_json) AND length(transfer_json)<=4194304)),
 error_code TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX cloud_jobs_pending ON cloud_jobs(state,next_attempt);
-- Downloaded archive history is not evidence of the current live save contents.
CREATE TABLE cloud_imports (
 remote_snapshot_id TEXT PRIMARY KEY,
 local_snapshot_id TEXT NOT NULL UNIQUE REFERENCES save_snapshots(id),
 profile_id TEXT NOT NULL REFERENCES save_profiles(id) ON DELETE CASCADE
) STRICT;

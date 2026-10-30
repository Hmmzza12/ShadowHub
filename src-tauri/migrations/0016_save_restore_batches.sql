-- Whole-PC restore to a date (Step 3B). Additive only. Restoring from this PC's
-- own history is free (D16); a batch records each profile's safety snapshot so a
-- failure part-way is put back (D17) and the whole restore can be undone.
CREATE TABLE save_restore_batches (
 id TEXT PRIMARY KEY,
 created_at INTEGER NOT NULL CHECK(created_at>=0),
 target_at INTEGER NOT NULL CHECK(target_at>=0),
 kind TEXT NOT NULL CHECK(kind IN('restore','undo')),
 undoes TEXT REFERENCES save_restore_batches(id) ON DELETE CASCADE,
 state TEXT NOT NULL CHECK(state IN('preparing','applying','completed','rolled_back','undone','interrupted','failed')),
 error_code TEXT
) STRICT;
CREATE INDEX save_restore_batches_time ON save_restore_batches(created_at DESC,id);
CREATE TABLE save_restore_batch_items (
 batch_id TEXT NOT NULL REFERENCES save_restore_batches(id) ON DELETE CASCADE,
 position INTEGER NOT NULL CHECK(position>=0),
 profile_id TEXT NOT NULL REFERENCES save_profiles(id) ON DELETE RESTRICT,
 target_id TEXT NOT NULL REFERENCES save_snapshots(id) ON DELETE RESTRICT,
 safety_id TEXT REFERENCES save_snapshots(id) ON DELETE RESTRICT,
 job_id TEXT,
 state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN('pending','restored','rolled_back','failed')),
 error_code TEXT,
 PRIMARY KEY(batch_id,profile_id)
) STRICT;

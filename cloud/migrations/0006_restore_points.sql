-- Restore points (Step 3B). Additive columns and indexes only.
-- A pinned save version is kept beyond the plan's history window; its label is encrypted on the PC.
ALTER TABLE snapshots ADD COLUMN pinned_at INTEGER CHECK(pinned_at IS NULL OR pinned_at>=0);
ALTER TABLE snapshots ADD COLUMN label_ct TEXT CHECK(label_ct IS NULL OR length(label_ct)<=512);
ALTER TABLE snapshots ADD COLUMN pinned_by TEXT;
CREATE INDEX snapshots_pins ON snapshots(account_id,pinned_at) WHERE pinned_at IS NOT NULL;
-- "Whole PC at a date": the newest version of each profile captured at or before a time.
CREATE INDEX snapshots_restore_at ON snapshots(account_id,profile_id,captured_at DESC);

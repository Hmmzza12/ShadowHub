-- Cloud metadata only. Independent of desktop migrations. No plaintext save data.
CREATE TABLE accounts (
 id TEXT PRIMARY KEY, subject TEXT NOT NULL UNIQUE,
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','deleting','deleted','suspended')),
 wrapped_key TEXT, entitlement TEXT NOT NULL DEFAULT 'free' CHECK(entitlement IN ('free','active','cancelled','grace','expired','suspended')),
 period_end INTEGER NOT NULL DEFAULT 0, grace_days INTEGER NOT NULL DEFAULT 30 CHECK(grace_days BETWEEN 1 AND 365),
 quota_bytes INTEGER NOT NULL DEFAULT 0 CHECK(quota_bytes>=0), used_bytes INTEGER NOT NULL DEFAULT 0 CHECK(used_bytes>=0),
 event_version INTEGER NOT NULL DEFAULT 0, keep_versions INTEGER NOT NULL DEFAULT 30 CHECK(keep_versions BETWEEN 2 AND 1000),
 created_at INTEGER NOT NULL, delete_after INTEGER, maintenance_at INTEGER NOT NULL DEFAULT 0, sweep_cursor TEXT
) STRICT;
CREATE TABLE devices (
 account_id TEXT NOT NULL REFERENCES accounts(id), id TEXT NOT NULL,
 name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80), platform TEXT NOT NULL,
 created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0 CHECK(revoked IN (0,1)),
 PRIMARY KEY(account_id,id)
) STRICT;
CREATE TABLE sessions (
 token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, device_id TEXT NOT NULL,
 expires_at INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0 CHECK(revoked IN (0,1)),
 FOREIGN KEY(account_id,device_id) REFERENCES devices(account_id,id)
) STRICT;
CREATE INDEX sessions_device ON sessions(account_id,device_id);
-- Transaction-scoped authorization fence. No values survive the insert trigger.
CREATE TABLE authorization_checks(token_hash TEXT NOT NULL) STRICT;
CREATE TRIGGER authorization_check BEFORE INSERT ON authorization_checks BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM sessions s JOIN devices d ON d.account_id=s.account_id AND d.id=s.device_id JOIN accounts a ON a.id=s.account_id WHERE s.token_hash=NEW.token_hash AND s.revoked=0 AND s.expires_at>unixepoch()*1000 AND d.revoked=0 AND a.status='active' AND a.entitlement IN ('active','cancelled') AND a.period_end>unixepoch()*1000)
 THEN RAISE(ABORT,'cloud_revoked') END;
END;
CREATE TRIGGER authorization_clear AFTER INSERT ON authorization_checks BEGIN
 DELETE FROM authorization_checks;
END;
CREATE TABLE entitlement_events (id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id), version INTEGER NOT NULL, received_at INTEGER NOT NULL) STRICT;
CREATE TABLE profiles (
 account_id TEXT NOT NULL REFERENCES accounts(id), id TEXT NOT NULL, head TEXT,
 PRIMARY KEY(account_id,id)
) STRICT;
CREATE TABLE objects (
 account_id TEXT NOT NULL REFERENCES accounts(id), id TEXT NOT NULL,
 size INTEGER NOT NULL CHECK(size BETWEEN 44 AND 4198400), digest TEXT NOT NULL CHECK(length(digest)=64),
 state TEXT NOT NULL CHECK(state IN ('reserved','ready','deleting')), created_at INTEGER NOT NULL, lease_until INTEGER NOT NULL,
 PRIMARY KEY(account_id,id)
) STRICT;
CREATE INDEX objects_cleanup ON objects(account_id,state,lease_until);
CREATE TRIGGER object_reserve BEFORE INSERT ON objects BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM accounts WHERE id=NEW.account_id AND status='active' AND entitlement IN ('active','cancelled') AND period_end>unixepoch()*1000 AND used_bytes+NEW.size<=quota_bytes)
 THEN RAISE(ABORT,'cloud_quota_or_account') END;
END;
CREATE TRIGGER object_account_insert AFTER INSERT ON objects BEGIN
 UPDATE accounts SET used_bytes=used_bytes+NEW.size WHERE id=NEW.account_id;
END;
CREATE TRIGGER object_account_delete AFTER DELETE ON objects BEGIN
 UPDATE accounts SET used_bytes=used_bytes-OLD.size WHERE id=OLD.account_id;
END;
CREATE TABLE grants (
 hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, device_id TEXT NOT NULL, object_id TEXT NOT NULL,
 operation TEXT NOT NULL CHECK(operation IN ('put','get')), expires_at INTEGER NOT NULL,
 FOREIGN KEY(account_id,device_id) REFERENCES devices(account_id,id),
 FOREIGN KEY(account_id,object_id) REFERENCES objects(account_id,id) ON DELETE CASCADE
) STRICT;
CREATE INDEX grants_expiry ON grants(expires_at);
CREATE TABLE snapshots (
 account_id TEXT NOT NULL, id TEXT NOT NULL, profile_id TEXT NOT NULL, device_id TEXT NOT NULL,
 parent_id TEXT, expected_head TEXT, advance INTEGER NOT NULL CHECK(advance IN (0,1)),
 preserved INTEGER NOT NULL CHECK(preserved IN (0,1)), manifest_object TEXT NOT NULL,
 content_id TEXT NOT NULL CHECK(length(content_id)=64), captured_at INTEGER NOT NULL,
 created_at INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'ready' CHECK(state IN ('ready','deleting','deleted')),
 PRIMARY KEY(account_id,id), FOREIGN KEY(account_id,profile_id) REFERENCES profiles(account_id,id),
 FOREIGN KEY(account_id,device_id) REFERENCES devices(account_id,id)
) STRICT;
CREATE INDEX snapshots_history ON snapshots(account_id,profile_id,created_at DESC,id);
CREATE TRIGGER snapshot_head_guard BEFORE INSERT ON snapshots BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM profiles WHERE account_id=NEW.account_id AND id=NEW.profile_id AND head IS NEW.expected_head)
 THEN RAISE(ABORT,'cloud_head_changed') END;
 SELECT CASE WHEN NEW.parent_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM snapshots WHERE account_id=NEW.account_id AND profile_id=NEW.profile_id AND id=NEW.parent_id)
 THEN RAISE(ABORT,'cloud_parent_missing') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM accounts a JOIN devices d ON d.account_id=a.id WHERE a.id=NEW.account_id AND a.status='active' AND a.entitlement IN ('active','cancelled') AND a.period_end>unixepoch()*1000 AND d.id=NEW.device_id AND d.revoked=0)
 THEN RAISE(ABORT,'cloud_revoked') END;
END;
CREATE TABLE snapshot_objects (
 account_id TEXT NOT NULL, snapshot_id TEXT NOT NULL, object_id TEXT NOT NULL,
 PRIMARY KEY(account_id,snapshot_id,object_id),
 FOREIGN KEY(account_id,snapshot_id) REFERENCES snapshots(account_id,id) ON DELETE CASCADE,
 FOREIGN KEY(account_id,object_id) REFERENCES objects(account_id,id)
) STRICT;
CREATE INDEX snapshot_objects_object ON snapshot_objects(account_id,object_id);
CREATE TRIGGER snapshot_object_ready BEFORE INSERT ON snapshot_objects BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM objects WHERE account_id=NEW.account_id AND id=NEW.object_id AND state='ready')
 THEN RAISE(ABORT,'cloud_object_not_ready') END;
END;

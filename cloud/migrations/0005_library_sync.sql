-- Library and settings sync (Step 3A). Additive columns; quota triggers re-created.
-- One end-to-end encrypted library document per account lives in a profile of kind 'library'.
ALTER TABLE profiles ADD COLUMN kind TEXT NOT NULL DEFAULT 'saves' CHECK(kind IN ('saves','library'));
CREATE UNIQUE INDEX profiles_one_library ON profiles(account_id) WHERE kind='library';
-- Library objects count toward the quota, and a 32 MiB allowance still admits them when saves are over quota (D12).
ALTER TABLE objects ADD COLUMN kind TEXT NOT NULL DEFAULT 'save' CHECK(kind IN ('save','library'));
ALTER TABLE accounts ADD COLUMN library_bytes INTEGER NOT NULL DEFAULT 0 CHECK(library_bytes>=0);
DROP TRIGGER object_reserve;
CREATE TRIGGER object_reserve BEFORE INSERT ON objects BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM accounts WHERE id=NEW.account_id AND status='active' AND entitlement IN ('active','cancelled') AND period_end>unixepoch()*1000 AND (used_bytes+NEW.size<=quota_bytes OR (NEW.kind='library' AND library_bytes+NEW.size<=33554432)))
 THEN RAISE(ABORT,'cloud_quota_or_account') END;
END;
DROP TRIGGER object_account_insert;
CREATE TRIGGER object_account_insert AFTER INSERT ON objects BEGIN
 UPDATE accounts SET used_bytes=used_bytes+NEW.size,library_bytes=library_bytes+CASE WHEN NEW.kind='library' THEN NEW.size ELSE 0 END WHERE id=NEW.account_id;
END;
DROP TRIGGER object_account_delete;
CREATE TRIGGER object_account_delete AFTER DELETE ON objects BEGIN
 UPDATE accounts SET used_bytes=used_bytes-OLD.size,library_bytes=library_bytes-CASE WHEN OLD.kind='library' THEN OLD.size ELSE 0 END WHERE id=OLD.account_id;
END;

-- Granted plans. Additive: one table, three account columns, and the upload/quota/authorization triggers re-created.
-- A grant is a server-side entitlement added by an administrator (scripts/grant-plan.ts or SQL), never from the
-- app. It holds the account ID only: the reason may not contain an email address. Paddle events, the daily
-- reconcile and fixture entitlements never write to or delete this table.
CREATE TABLE account_grants (
 account_id TEXT NOT NULL REFERENCES accounts(id),
 plan TEXT NOT NULL CHECK(plan IN ('cloud','plus')),
 reason TEXT NOT NULL CHECK(length(reason) BETWEEN 1 AND 200 AND reason NOT LIKE '%@%'),
 starts_at INTEGER NOT NULL CHECK(starts_at>=0),
 ends_at INTEGER NOT NULL,
 created_at INTEGER NOT NULL,
 CHECK(ends_at>starts_at)
) STRICT;
CREATE INDEX account_grants_account ON account_grants(account_id,ends_at);
-- Derived by the Worker from the effective account (src/entitlement.ts); Paddle projections never touch them.
-- grant_until/grant_quota_bytes let the database checks below admit a granted account; grant_settled_at is the
-- end of the last grant whose downgrade protection has been applied.
ALTER TABLE accounts ADD COLUMN grant_until INTEGER NOT NULL DEFAULT 0 CHECK(grant_until>=0);
ALTER TABLE accounts ADD COLUMN grant_quota_bytes INTEGER NOT NULL DEFAULT 0 CHECK(grant_quota_bytes>=0);
ALTER TABLE accounts ADD COLUMN grant_settled_at INTEGER NOT NULL DEFAULT 0 CHECK(grant_settled_at>=0);
-- Paid access is a paid period in force or an active grant.
DROP TRIGGER authorization_check;
CREATE TRIGGER authorization_check BEFORE INSERT ON authorization_checks BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM sessions s JOIN devices d ON d.account_id=s.account_id AND d.id=s.device_id JOIN accounts a ON a.id=s.account_id WHERE s.token_hash=NEW.token_hash AND s.revoked=0 AND s.expires_at>unixepoch()*1000 AND d.revoked=0 AND a.status='active' AND ((a.entitlement IN ('active','cancelled') AND a.period_end>unixepoch()*1000) OR a.grant_until>unixepoch()*1000))
 THEN RAISE(ABORT,'cloud_revoked') END;
END;
DROP TRIGGER object_reserve;
CREATE TRIGGER object_reserve BEFORE INSERT ON objects BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM accounts WHERE id=NEW.account_id AND status='active' AND ((entitlement IN ('active','cancelled') AND period_end>unixepoch()*1000) OR grant_until>unixepoch()*1000) AND (used_bytes+NEW.size<=MAX(CASE WHEN entitlement IN ('active','cancelled') AND period_end>unixepoch()*1000 THEN quota_bytes ELSE 0 END,CASE WHEN grant_until>unixepoch()*1000 THEN grant_quota_bytes ELSE 0 END) OR (NEW.kind='library' AND library_bytes+NEW.size<=33554432)))
 THEN RAISE(ABORT,'cloud_quota_or_account') END;
END;
DROP TRIGGER snapshot_head_guard;
CREATE TRIGGER snapshot_head_guard BEFORE INSERT ON snapshots BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM profiles WHERE account_id=NEW.account_id AND id=NEW.profile_id AND head IS NEW.expected_head)
 THEN RAISE(ABORT,'cloud_head_changed') END;
 SELECT CASE WHEN NEW.parent_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM snapshots WHERE account_id=NEW.account_id AND profile_id=NEW.profile_id AND id=NEW.parent_id)
 THEN RAISE(ABORT,'cloud_parent_missing') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM accounts a JOIN devices d ON d.account_id=a.id WHERE a.id=NEW.account_id AND a.status='active' AND ((a.entitlement IN ('active','cancelled') AND a.period_end>unixepoch()*1000) OR a.grant_until>unixepoch()*1000) AND d.id=NEW.device_id AND d.revoked=0)
 THEN RAISE(ABORT,'cloud_revoked') END;
END;

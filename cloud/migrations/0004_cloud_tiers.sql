-- Two Cloud tiers (cloud, plus). Additive columns; projection triggers re-created.
ALTER TABLE accounts ADD COLUMN tier TEXT NOT NULL DEFAULT 'free_account' CHECK(tier IN ('free_account','cloud','plus'));
ALTER TABLE accounts ADD COLUMN device_limit INTEGER NOT NULL DEFAULT 0 CHECK(device_limit BETWEEN 0 AND 100);
ALTER TABLE accounts ADD COLUMN history_days INTEGER NOT NULL DEFAULT 30 CHECK(history_days BETWEEN 1 AND 3660);
ALTER TABLE accounts ADD COLUMN history_protect_before INTEGER NOT NULL DEFAULT 0 CHECK(history_protect_before>=0);
-- Last Cloud data operation by a device; PCs count toward the tier limit for 30 days.
ALTER TABLE devices ADD COLUMN cloud_seen INTEGER NOT NULL DEFAULT 0 CHECK(cloud_seen>=0);
ALTER TABLE billing_subscriptions ADD COLUMN tier TEXT NOT NULL DEFAULT 'cloud' CHECK(tier IN ('cloud','plus','unsupported'));
ALTER TABLE billing_subscriptions ADD COLUMN device_limit INTEGER NOT NULL DEFAULT 2 CHECK(device_limit BETWEEN 1 AND 100);
ALTER TABLE billing_subscriptions ADD COLUMN history_days INTEGER NOT NULL DEFAULT 30 CHECK(history_days BETWEEN 1 AND 3660);
-- Accounts that already had paid access before tiers existed keep it as the Cloud tier.
UPDATE accounts SET tier='cloud',device_limit=2 WHERE entitlement IN ('active','cancelled','grace');
-- A shorter history window (downgrade) protects existing snapshots; a longer one lifts that.
-- An unsupported price keeps the previous tier and limits (its entitlement is suspended).
DROP TRIGGER billing_project_insert;
CREATE TRIGGER billing_project_insert AFTER INSERT ON billing_subscriptions BEGIN
 UPDATE accounts SET entitlement=NEW.entitlement,period_end=NEW.period_end,
 quota_bytes=NEW.quota_bytes,grace_days=NEW.grace_days,
 history_protect_before=CASE WHEN NEW.tier='unsupported' THEN history_protect_before WHEN NEW.history_days<history_days THEN unixepoch()*1000 WHEN NEW.history_days>history_days THEN 0 ELSE history_protect_before END,
 tier=CASE WHEN NEW.tier='unsupported' THEN tier ELSE NEW.tier END,
 device_limit=CASE WHEN NEW.tier='unsupported' THEN device_limit ELSE NEW.device_limit END,
 history_days=CASE WHEN NEW.tier='unsupported' THEN history_days ELSE NEW.history_days END,
 event_version=MAX(event_version+1,NEW.provider_version)
 WHERE id=NEW.account_id AND status='active' AND EXISTS(SELECT 1 FROM billing_accounts b WHERE b.account_id=NEW.account_id AND b.environment=NEW.environment AND b.current_subscription_id=NEW.id);
END;
DROP TRIGGER billing_project_update;
CREATE TRIGGER billing_project_update AFTER UPDATE OF provider_version ON billing_subscriptions BEGIN
 UPDATE accounts SET entitlement=NEW.entitlement,period_end=NEW.period_end,
 quota_bytes=NEW.quota_bytes,grace_days=NEW.grace_days,
 history_protect_before=CASE WHEN NEW.tier='unsupported' THEN history_protect_before WHEN NEW.history_days<history_days THEN unixepoch()*1000 WHEN NEW.history_days>history_days THEN 0 ELSE history_protect_before END,
 tier=CASE WHEN NEW.tier='unsupported' THEN tier ELSE NEW.tier END,
 device_limit=CASE WHEN NEW.tier='unsupported' THEN device_limit ELSE NEW.device_limit END,
 history_days=CASE WHEN NEW.tier='unsupported' THEN history_days ELSE NEW.history_days END,
 event_version=MAX(event_version+1,NEW.provider_version)
 WHERE id=NEW.account_id AND status='active' AND EXISTS(SELECT 1 FROM billing_accounts b WHERE b.account_id=NEW.account_id AND b.environment=NEW.environment AND b.current_subscription_id=NEW.id);
END;

-- Independent Cloud migration. No desktop schema change or payment instruments.
CREATE TABLE billing_environment (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 environment TEXT NOT NULL CHECK(environment IN ('sandbox','live'))
) STRICT;
CREATE TABLE billing_accounts (
 account_id TEXT PRIMARY KEY REFERENCES accounts(id),
 environment TEXT NOT NULL CHECK(environment IN ('sandbox','live')),
 customer_id TEXT UNIQUE, current_subscription_id TEXT,
 lock_token TEXT, lock_until INTEGER NOT NULL DEFAULT 0,
 reconcile_after INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TRIGGER billing_environment_guard BEFORE INSERT ON billing_accounts BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM billing_environment WHERE environment=NEW.environment)
 THEN RAISE(ABORT,'billing_environment_mismatch') END;
END;
CREATE TABLE billing_checkouts (
 id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES billing_accounts(account_id),
 environment TEXT NOT NULL CHECK(environment IN ('sandbox','live')),
 price_id TEXT NOT NULL, transaction_id TEXT UNIQUE,
 state TEXT NOT NULL CHECK(state IN ('creating','open','uncertain','completed','canceled')),
 created_at INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX billing_checkout_pending ON billing_checkouts(account_id)
 WHERE state IN ('creating','open','uncertain');
CREATE TRIGGER billing_checkout_active BEFORE INSERT ON billing_checkouts BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM accounts WHERE id=NEW.account_id AND status='active')
 THEN RAISE(ABORT,'billing_account_unavailable') END;
END;
CREATE TABLE billing_subscriptions (
 id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES billing_accounts(account_id),
 environment TEXT NOT NULL CHECK(environment IN ('sandbox','live')),
 customer_id TEXT NOT NULL, checkout_id TEXT NOT NULL REFERENCES billing_checkouts(id),
 price_id TEXT NOT NULL, plan TEXT NOT NULL CHECK(plan IN ('monthly','yearly','unsupported')),
 status TEXT NOT NULL, period_start INTEGER, period_end INTEGER NOT NULL,
 cancel_at_end INTEGER NOT NULL CHECK(cancel_at_end IN (0,1)),
 provider_version INTEGER NOT NULL, state_hash TEXT NOT NULL,
 last_event_id TEXT NOT NULL, last_event_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 entitlement TEXT NOT NULL CHECK(entitlement IN ('active','cancelled','grace','free','suspended')),
 quota_bytes INTEGER NOT NULL, grace_days INTEGER NOT NULL CHECK(grace_days BETWEEN 1 AND 365)
) STRICT;
CREATE INDEX billing_subscription_account ON billing_subscriptions(account_id);
CREATE TABLE billing_events (
 id TEXT PRIMARY KEY, environment TEXT NOT NULL,
 occurred_at INTEGER NOT NULL, received_at INTEGER NOT NULL,
 event_type TEXT NOT NULL, provider_id TEXT NOT NULL, checkout_id TEXT,
 outcome TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
 next_attempt INTEGER NOT NULL DEFAULT 0, error_code TEXT
) STRICT;
CREATE INDEX billing_events_pending ON billing_events(outcome,next_attempt);
CREATE TRIGGER billing_deletion_pending BEFORE UPDATE OF status ON accounts
WHEN NEW.status='deleting' AND OLD.status='active' BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM billing_checkouts WHERE account_id=NEW.id AND state IN ('creating','open','uncertain'))
 THEN RAISE(ABORT,'billing_checkout_pending') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM billing_accounts b JOIN billing_subscriptions s ON s.id=b.current_subscription_id
 WHERE b.account_id=NEW.id AND (s.updated_at<unixepoch()*1000-900000 OR NOT (s.status='canceled' OR (s.status IN ('past_due','paused') AND s.period_end+s.grace_days*86400000<unixepoch()*1000))))
 THEN RAISE(ABORT,'billing_cancellation_unverified') END;
END;
-- Only the current mapped subscription can project onto existing Cloud policy.
CREATE TRIGGER billing_project_insert AFTER INSERT ON billing_subscriptions BEGIN
 UPDATE accounts SET entitlement=NEW.entitlement,period_end=NEW.period_end,
 quota_bytes=NEW.quota_bytes,grace_days=NEW.grace_days,event_version=MAX(event_version+1,NEW.provider_version)
 WHERE id=NEW.account_id AND status='active' AND EXISTS(SELECT 1 FROM billing_accounts b WHERE b.account_id=NEW.account_id AND b.environment=NEW.environment AND b.current_subscription_id=NEW.id);
END;
CREATE TRIGGER billing_project_update AFTER UPDATE OF provider_version ON billing_subscriptions BEGIN
 UPDATE accounts SET entitlement=NEW.entitlement,period_end=NEW.period_end,
 quota_bytes=NEW.quota_bytes,grace_days=NEW.grace_days,event_version=MAX(event_version+1,NEW.provider_version)
 WHERE id=NEW.account_id AND status='active' AND EXISTS(SELECT 1 FROM billing_accounts b WHERE b.account_id=NEW.account_id AND b.environment=NEW.environment AND b.current_subscription_id=NEW.id);
END;

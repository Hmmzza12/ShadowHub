-- Identity proofs and credentials never belong in this database.
CREATE TABLE identity_configuration (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1), provider TEXT NOT NULL,
 issuer TEXT NOT NULL, environment TEXT NOT NULL
) STRICT;
CREATE TABLE account_identities (
 account_id TEXT PRIMARY KEY REFERENCES accounts(id), provider TEXT NOT NULL,
 issuer TEXT NOT NULL, subject TEXT NOT NULL, email TEXT, display_name TEXT,
 methods TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(methods)),
 mfa_required INTEGER NOT NULL DEFAULT 0 CHECK(mfa_required IN (0,1)),
 auth_not_before INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL,
 UNIQUE(provider,issuer,subject)
) STRICT;
ALTER TABLE sessions ADD COLUMN provider_session TEXT;
ALTER TABLE sessions ADD COLUMN assurance TEXT NOT NULL DEFAULT 'aal1' CHECK(assurance IN ('aal1','aal2'));
ALTER TABLE sessions ADD COLUMN authenticated_at INTEGER NOT NULL DEFAULT 0;
CREATE INDEX sessions_provider ON sessions(account_id,provider_session);
CREATE TABLE identity_device_sessions (
 account_id TEXT NOT NULL REFERENCES accounts(id), device_id TEXT NOT NULL,
 provider_session TEXT NOT NULL, PRIMARY KEY(account_id,device_id,provider_session)
) STRICT;
CREATE TABLE identity_revocations (
 account_id TEXT NOT NULL REFERENCES accounts(id), provider_session TEXT NOT NULL,
 created_at INTEGER NOT NULL, PRIMARY KEY(account_id,provider_session)
) STRICT;
CREATE TABLE identity_limits (
 key_hash TEXT PRIMARY KEY, window_start INTEGER NOT NULL,
 attempts INTEGER NOT NULL CHECK(attempts>0)
) STRICT;
CREATE INDEX identity_limits_expiry ON identity_limits(window_start);
CREATE TABLE identity_audit (
 id TEXT PRIMARY KEY, account_id TEXT REFERENCES accounts(id),
 event TEXT NOT NULL CHECK(event IN ('login','logout','logout_all','device_revoke','delete_requested','identity_deleted')),
 created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX identity_audit_expiry ON identity_audit(created_at);
CREATE TABLE identity_deletions (
 account_id TEXT PRIMARY KEY REFERENCES accounts(id),
 state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','complete')),
 attempts INTEGER NOT NULL DEFAULT 0, retry_at INTEGER NOT NULL DEFAULT 0
) STRICT;
-- Fence exchange against logout/revocation races, including in-flight provider verification.
CREATE TRIGGER identity_session_guard BEFORE INSERT ON sessions WHEN NEW.provider_session IS NOT NULL BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM identity_revocations r WHERE r.account_id=NEW.account_id AND r.provider_session=NEW.provider_session)
 OR NOT EXISTS(SELECT 1 FROM account_identities i JOIN accounts a ON a.id=i.account_id JOIN devices d ON d.account_id=a.id WHERE i.account_id=NEW.account_id AND a.status='active' AND d.id=NEW.device_id AND d.revoked=0 AND NEW.authenticated_at>i.auth_not_before AND (i.mfa_required=0 OR NEW.assurance='aal2'))
 THEN RAISE(ABORT,'identity_session_denied') END;
END;
CREATE TRIGGER identity_device_session AFTER INSERT ON sessions WHEN NEW.provider_session IS NOT NULL BEGIN
 INSERT INTO identity_device_sessions(account_id,device_id,provider_session) VALUES(NEW.account_id,NEW.device_id,NEW.provider_session) ON CONFLICT DO NOTHING;
END;

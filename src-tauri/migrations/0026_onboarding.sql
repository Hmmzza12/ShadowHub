-- Additive (5.9 Onboarding): whether this PC still shows the welcome (Batch G, G1-G5).
-- A library that already has games was set up before onboarding existed, so it is done;
-- a fresh data root (or an empty library) starts pending.
ALTER TABLE ui_preferences ADD COLUMN onboarding TEXT NOT NULL DEFAULT 'done'
    CHECK (onboarding IN ('pending', 'done'));

UPDATE ui_preferences SET onboarding = 'pending' WHERE NOT EXISTS (SELECT 1 FROM games);

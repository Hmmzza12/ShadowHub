-- Fix round after the second owner test of beta.2, item 1: one-time upkeep jobs that have finished on this PC
-- (for example the clean-up of pictures the old cache enlarged), so each runs once and a run that was
-- interrupted starts again. Never holds anything the person wrote. Additive: nothing existing changes.
CREATE TABLE maintenance_done (
    task TEXT PRIMARY KEY CHECK (length(task) BETWEEN 1 AND 64),
    done_at INTEGER NOT NULL CHECK (done_at >= 0)
) STRICT;

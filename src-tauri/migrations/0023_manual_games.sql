-- Additive (5.6 review 1): games the user adds by hand ("Added by you"). The program path is the
-- game's identity in its library source, so launching needs no lookup; the title is the user's.
CREATE TABLE manual_games (
    program TEXT PRIMARY KEY CHECK (length(program) BETWEEN 4 AND 1024),
    title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 512),
    created_at INTEGER NOT NULL CHECK (created_at >= 0)
) STRICT;

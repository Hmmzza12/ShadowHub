-- D99: what the person thinks of a game and how far they got (Rate & progress). Additive and forward-only: nothing
-- existing is touched. The status itself stays in `collection_entries` (Backlog is shown as "Want to play",
-- Completed as "Beaten"), so the lists, the Wishlist and Cloud sync keep working; this table holds what the
-- status cannot: "dropped", how a game was beaten, how far, and the person's scores. Scores are in half points:
-- 0 to 20 is 0 to 10 in 0.5 steps. A row exists only for a game the person rated or marked.
CREATE TABLE game_progress (
    game_id TEXT PRIMARY KEY CHECK (length(game_id) BETWEEN 1 AND 128),
    dropped INTEGER NOT NULL DEFAULT 0 CHECK (dropped IN (0, 1)),
    beaten_as TEXT CHECK (beaten_as IS NULL OR beaten_as IN ('story', 'story_sides', 'full', 'unknown')),
    completion_pct INTEGER CHECK (completion_pct IS NULL OR completion_pct BETWEEN 0 AND 100),
    rating INTEGER CHECK (rating IS NULL OR rating BETWEEN 0 AND 20),
    rating_story INTEGER CHECK (rating_story IS NULL OR rating_story BETWEEN 0 AND 20),
    rating_gameplay INTEGER CHECK (rating_gameplay IS NULL OR rating_gameplay BETWEEN 0 AND 20),
    rating_level_design INTEGER CHECK (rating_level_design IS NULL OR rating_level_design BETWEEN 0 AND 20),
    rating_side_quests INTEGER CHECK (rating_side_quests IS NULL OR rating_side_quests BETWEEN 0 AND 20),
    rated_at INTEGER CHECK (rated_at IS NULL OR rated_at >= 0),
    beaten_at INTEGER CHECK (beaten_at IS NULL OR beaten_at >= 0),
    updated_at INTEGER NOT NULL CHECK (updated_at >= 0)
) STRICT;
CREATE INDEX ix_game_progress_rating ON game_progress (rating) WHERE rating IS NOT NULL;
CREATE INDEX ix_game_progress_beaten ON game_progress (beaten_at) WHERE beaten_at IS NOT NULL;
-- First launch moves a game to Playing (Settings can turn that off); on by default.
CREATE TABLE progress_settings (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    first_play_sets_playing INTEGER NOT NULL DEFAULT 1 CHECK (first_play_sets_playing IN (0, 1))
) STRICT;
INSERT INTO progress_settings (singleton, first_play_sets_playing) VALUES (1, 1);

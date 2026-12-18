-- Achievements everywhere, part A: how many of a game's unlocks on the list its page shows were ticked by
-- hand, written with the game's summary. The profile adds these up, so ticks kept on a list the game no
-- longer shows (a Steam list after the game moved to RetroAchievements) are not counted.
ALTER TABLE achievement_game_summary
    ADD COLUMN by_hand INTEGER NOT NULL DEFAULT 0 CHECK (by_hand >= 0);

-- Existing summaries: the count the profile showed until now. Ticks kept per list ('list:…') are new with
-- this round, and ticks put aside with an earlier Steam match ('app:…') never counted.
UPDATE achievement_game_summary
SET by_hand = (
    SELECT COUNT(*) FROM achievement_manual_unlocks u
    WHERE u.game_id = achievement_game_summary.game_id
      AND u.source = achievement_game_summary.source
      AND u.achievement_id NOT GLOB 'app:[0-9]*:*'
      AND u.achievement_id NOT GLOB 'list:*'
      AND (u.source = 'custom' OR NOT EXISTS (
          SELECT 1 FROM achievement_observations o
          WHERE o.game_id = u.game_id AND o.achievement_id = u.achievement_id
            AND o.unlock_state = 'unlocked'
            AND o.provider_id IN ('steam-achievements', 'steam-local-achievements')))
);

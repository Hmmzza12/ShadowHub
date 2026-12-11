-- D97: how SHADOW HUB starts one game (Game properties › Launch): the words added when the game starts, the
-- folder it starts from, whether Windows is asked to run it as administrator, and whether SHADOW HUB goes to the
-- tray while it is played. A row exists only for a game the person changed something for; no row means the
-- defaults (nothing added, the program's own folder, normal rights, the window stays).
-- Additive and forward-only: nothing existing is touched. Which store starts the game stays in
-- `preferred_game_sources`.
CREATE TABLE game_launch_settings (
    game_id TEXT PRIMARY KEY CHECK (length(game_id) BETWEEN 1 AND 128),
    launch_options TEXT NOT NULL DEFAULT '' CHECK (length(launch_options) <= 1024),
    start_in TEXT CHECK (start_in IS NULL OR length(start_in) BETWEEN 1 AND 1024),
    run_as_admin INTEGER NOT NULL DEFAULT 0 CHECK (run_as_admin IN (0, 1)),
    close_to_tray INTEGER NOT NULL DEFAULT 0 CHECK (close_to_tray IN (0, 1)),
    updated_at INTEGER NOT NULL CHECK (updated_at >= 0)
) STRICT;

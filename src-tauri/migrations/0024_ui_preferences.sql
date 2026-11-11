-- Additive (5.7 Settings): this PC's own interface preferences, kept apart from the synced
-- presentation settings. reduce_motion (synced) stays "Reduce motion: On"; motion_ignore_system
-- is "Off" (animate even when Windows asks for less motion). Sound is stored only: no sounds
-- exist yet (D2, D36).
CREATE TABLE ui_preferences (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    motion_ignore_system INTEGER NOT NULL DEFAULT 0 CHECK (motion_ignore_system IN (0, 1)),
    performance_mode INTEGER NOT NULL DEFAULT 0 CHECK (performance_mode IN (0, 1)),
    open_details_first INTEGER NOT NULL DEFAULT 1 CHECK (open_details_first IN (0, 1)),
    hint_style TEXT NOT NULL DEFAULT 'auto'
        CHECK (hint_style IN ('auto', 'xbox', 'playstation', 'keyboard')),
    hold_power_menu INTEGER NOT NULL DEFAULT 1 CHECK (hold_power_menu IN (0, 1)),
    launch_window_desktop TEXT NOT NULL DEFAULT 'stay'
        CHECK (launch_window_desktop IN ('stay', 'minimize')),
    launch_window_tv TEXT NOT NULL DEFAULT 'minimize'
        CHECK (launch_window_tv IN ('stay', 'minimize')),
    sound_enabled INTEGER NOT NULL DEFAULT 1 CHECK (sound_enabled IN (0, 1)),
    sound_volume INTEGER NOT NULL DEFAULT 60 CHECK (sound_volume BETWEEN 0 AND 100),
    sound_where TEXT NOT NULL DEFAULT 'tv' CHECK (sound_where IN ('tv', 'everywhere'))
) STRICT;

INSERT INTO ui_preferences (singleton) VALUES (1);

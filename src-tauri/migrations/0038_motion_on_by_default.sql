-- Round 5 (D70): "Reduce motion" now defaults to Off, which is full motion: every animation plays, even when
-- Windows has its own animation effects turned off. Someone whose stored value is still the old default
-- (Follow Windows: neither "On" nor "Off" was chosen) moves to Off, once. A value chosen by hand is kept:
-- "On" is the synced reduce_motion, "Off" is motion_ignore_system already. The migrations also run on a
-- new install, so new installs start on Off the same way; "Follow Windows" chosen after this stays chosen.
UPDATE ui_preferences SET motion_ignore_system = 1
 WHERE motion_ignore_system = 0
   AND COALESCE((SELECT reduce_motion FROM presentation_settings WHERE singleton = 1), 0) = 0;

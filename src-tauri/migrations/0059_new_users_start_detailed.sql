-- New users start with Detailed library tiles (the time played and achievements under each cover). Everyone who
-- already uses the app keeps what is saved: "clean" was saved for everybody, chosen or not, so a real choice
-- cannot be told from the old default. New is a PC that never finished the welcome and has no games.
UPDATE ui_preferences SET library_tiles = 'detailed'
WHERE onboarding = 'pending' AND NOT EXISTS (SELECT 1 FROM games);

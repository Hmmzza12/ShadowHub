-- Launch theme set (Step 5, owner decision D43): Obsidian (default) and Aurora replace the
-- four Phase 5 presets. Forward-only data update; no schema change. updated_at is left as it
-- was so this rename never wins a Cloud settings merge against a newer choice on another PC.
-- The appearance service also maps these old ids when they arrive later (sync, restore).
UPDATE presentation_settings
SET theme_id = CASE theme_id
    WHEN 'shadow-dark' THEN 'obsidian'
    WHEN 'shadow-light' THEN 'obsidian'
    WHEN 'console-blue' THEN 'aurora'
    WHEN 'console-green' THEN 'obsidian'
END
WHERE theme_id IN ('shadow-dark', 'shadow-light', 'console-blue', 'console-green');

CREATE TABLE scan_runs_next (
    id TEXT PRIMARY KEY CHECK (length(trim(id)) > 0),
    source_instance_id TEXT NOT NULL REFERENCES source_instances(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    status TEXT NOT NULL
        CHECK (status IN ('queued', 'running', 'completed', 'partial', 'cancelled', 'failed', 'interrupted')),
    scope TEXT NOT NULL DEFAULT 'library' CHECK (length(trim(scope)) > 0),
    completeness TEXT NOT NULL DEFAULT 'unavailable'
        CHECK (completeness IN ('complete', 'partial', 'unavailable', 'cancelled')),
    committed_observations INTEGER NOT NULL DEFAULT 0 CHECK (committed_observations >= 0),
    committed_batches INTEGER NOT NULL DEFAULT 0 CHECK (committed_batches >= 0),
    cancellation_requested INTEGER NOT NULL DEFAULT 0 CHECK (cancellation_requested IN (0, 1)),
    created_at INTEGER NOT NULL,
    started_at INTEGER,
    finished_at INTEGER,
    error_code TEXT CHECK (error_code IS NULL OR length(trim(error_code)) > 0),
    error_message TEXT CHECK (error_message IS NULL OR length(trim(error_message)) > 0),
    CHECK ((error_code IS NULL) = (error_message IS NULL)),
    CHECK (started_at IS NULL OR started_at >= created_at),
    CHECK (finished_at IS NULL OR finished_at >= COALESCE(started_at, created_at)),
    CHECK (
        (status = 'queued' AND started_at IS NULL AND finished_at IS NULL)
        OR (status = 'running' AND started_at IS NOT NULL AND finished_at IS NULL)
        OR (status IN ('completed', 'partial', 'failed') AND started_at IS NOT NULL AND finished_at IS NOT NULL)
        OR (status IN ('cancelled', 'interrupted') AND finished_at IS NOT NULL)
    )
) STRICT;

INSERT INTO scan_runs_next (
    id,
    source_instance_id,
    status,
    scope,
    completeness,
    committed_observations,
    committed_batches,
    cancellation_requested,
    created_at,
    started_at,
    finished_at,
    error_code,
    error_message
)
SELECT
    id,
    source_instance_id,
    CASE status WHEN 'succeeded' THEN 'completed' ELSE status END,
    'library',
    CASE status
        WHEN 'succeeded' THEN 'complete'
        WHEN 'partial' THEN 'partial'
        WHEN 'cancelled' THEN 'cancelled'
        ELSE 'unavailable'
    END,
    0,
    0,
    0,
    created_at,
    started_at,
    finished_at,
    CASE WHEN error_message IS NOT NULL THEN 'LEGACY_SCAN_ERROR' ELSE NULL END,
    error_message
FROM scan_runs;

DROP TABLE scan_runs;
ALTER TABLE scan_runs_next RENAME TO scan_runs;

CREATE INDEX ix_scan_runs_source_started ON scan_runs(source_instance_id, started_at);
CREATE UNIQUE INDEX ux_scan_runs_active_source
    ON scan_runs(source_instance_id)
    WHERE status IN ('queued', 'running');

-- Browser reconnects only read this journal. Never replay a billable submission.
CREATE TABLE IF NOT EXISTS ai_canvas_jobs (
    job_key VARBINARY(160) NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'running',
    calls JSON NOT NULL,
    gateway_jobs JSON NOT NULL,
    last_event INT UNSIGNED NOT NULL DEFAULT 0,
    created_at DATETIME(6) NOT NULL,
    heartbeat_at DATETIME(6) NOT NULL,
    stop_requested_at DATETIME(6) NULL,
    finished_at DATETIME(6) NULL,
    PRIMARY KEY (job_key),
    KEY idx_canvas_heartbeat (status, heartbeat_at),
    KEY idx_canvas_finished (finished_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_canvas_job_events (
    job_key VARBINARY(160) NOT NULL,
    seq INT UNSIGNED NOT NULL,
    event_data MEDIUMTEXT NOT NULL,
    PRIMARY KEY (job_key, seq),
    CONSTRAINT fk_canvas_job_events FOREIGN KEY (job_key) REFERENCES ai_canvas_jobs (job_key) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

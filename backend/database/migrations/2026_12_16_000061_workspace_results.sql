-- Explicit snapshots only. Source jobs, owners, task history and billing stay intact.
CREATE TABLE IF NOT EXISTS ai_work_run_imports (
  run_id BIGINT UNSIGNED PRIMARY KEY,
  team_id BIGINT UNSIGNED NOT NULL,
  work_id BIGINT UNSIGNED NOT NULL UNIQUE,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY team_imports (team_id,run_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

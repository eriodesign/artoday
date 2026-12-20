-- Per-provider-call telemetry: every dispatch from the worker writes a row.
-- Powers latency P50/P95 dashboards, failure-rate alerts, cost aggregation.
-- Re-runnable: IF NOT EXISTS guards the table create.
CREATE TABLE IF NOT EXISTS `ai_provider_calls` (
  `id`           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id`      BIGINT UNSIGNED NULL,
  `run_id`       BIGINT UNSIGNED NULL,
  `node_run_id`  BIGINT UNSIGNED NULL,
  `provider`     VARCHAR(64)  NOT NULL,
  `model`        VARCHAR(128) NOT NULL DEFAULT '',
  `capability`   VARCHAR(48)  NOT NULL DEFAULT '',
  `status`       ENUM('success','failed') NOT NULL,
  `latency_ms`   INT UNSIGNED NOT NULL DEFAULT 0,
  `credits_used` DECIMAL(10,4) NULL,
  `error_text`   VARCHAR(512) NULL,
  `created_at`   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_provider_created` (`provider`, `created_at`),
  KEY `idx_user_created`     (`user_id`, `created_at`),
  KEY `idx_status_created`   (`status`, `created_at`),
  KEY `idx_run`              (`run_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

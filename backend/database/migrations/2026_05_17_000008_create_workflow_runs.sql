-- Workflow execution log. One ai_workflow_runs row per "Run" button click
-- (or single-node re-run); ai_workflow_node_runs row per node within that run.
--
-- Separating from ai_prompt_runs because:
--  * prompt_runs is per AI provider call (one HTTP roundtrip)
--  * workflow_node_runs is graph-level (which node, which inputs, dependencies)
-- One node_run can spawn zero or one prompt_run (linked via provider_run_id).

CREATE TABLE IF NOT EXISTS `ai_workflow_runs` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `workflow_id` BIGINT UNSIGNED NOT NULL,
  `project_id` BIGINT UNSIGNED NOT NULL,
  `triggered_by` BIGINT UNSIGNED NULL,
  `scope` ENUM('full','single') NOT NULL DEFAULT 'full',
  `status` ENUM('queued','running','success','partial_failed','failed','canceled') NOT NULL DEFAULT 'queued',
  `started_at` DATETIME NULL,
  `finished_at` DATETIME NULL,
  `error_text` TEXT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_wf` (`workflow_id`),
  KEY `idx_status` (`status`),
  KEY `idx_project` (`project_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `ai_workflow_node_runs` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `run_id` BIGINT UNSIGNED NOT NULL,
  `workflow_id` BIGINT UNSIGNED NOT NULL,
  `node_key` VARCHAR(64) NOT NULL,
  `node_type` VARCHAR(50) NOT NULL,
  `status` ENUM('pending','queued','running','success','failed','skipped') NOT NULL DEFAULT 'pending',
  `input_json` JSON NULL,
  `output_json` JSON NULL,
  `provider_run_id` BIGINT UNSIGNED NULL,
  `started_at` DATETIME NULL,
  `finished_at` DATETIME NULL,
  `duration_ms` INT NULL,
  `error_text` TEXT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_run_node` (`run_id`, `node_key`),
  KEY `idx_status` (`status`),
  KEY `idx_workflow_node` (`workflow_id`, `node_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

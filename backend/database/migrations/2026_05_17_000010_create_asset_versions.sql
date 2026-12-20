-- Asset versions. Every edit that produces a *new* file but conceptually still
-- the "same" asset (e.g. background removed, upscaled) writes a new version
-- pointing at the parent. Lets the asset library show "v1 v2 v3" without
-- duplicating the conceptual entry.
--
-- Why a separate table (not a self-join on ai_assets): keeps the assets table
-- lean for the common case (no versions), and a version row has fewer columns
-- (no metadata duplication, just the deltas + the file url).

CREATE TABLE IF NOT EXISTS `ai_asset_versions` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `asset_id` BIGINT UNSIGNED NOT NULL,
  `parent_version_id` BIGINT UNSIGNED NULL,
  `version_num` INT NOT NULL,                -- monotonic per asset
  `url` VARCHAR(1024) NOT NULL,
  `thumbnail_url` VARCHAR(1024) NULL,
  `width` INT NULL,
  `height` INT NULL,
  `file_size` BIGINT NULL,
  `produced_by_run_id` BIGINT UNSIGNED NULL, -- which workflow_run created this version
  `produced_by_node_key` VARCHAR(64) NULL,
  `change_note` VARCHAR(255) NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_asset_version` (`asset_id`, `version_num`),
  KEY `idx_parent` (`parent_version_id`),
  KEY `idx_run` (`produced_by_run_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Cache_key on node_runs lets the executor short-circuit identical re-runs.
-- Indexed because the lookup is per-run during dispatch.
ALTER TABLE `ai_workflow_node_runs`
  ADD COLUMN `cache_key` VARCHAR(64) NULL AFTER `error_text`,
  ADD COLUMN `retry_count` INT NOT NULL DEFAULT 0 AFTER `cache_key`,
  ADD COLUMN `credits_used` DECIMAL(10,4) NOT NULL DEFAULT 0 AFTER `retry_count`,
  ADD KEY `idx_cache_key` (`cache_key`);

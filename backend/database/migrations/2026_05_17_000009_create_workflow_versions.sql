-- Workflow version snapshots. Every "explicit save with label" or auto-version
-- before destructive edit writes a full graph snapshot here. Restore is just
-- "copy snapshot_json back into ai_workflow_nodes/edges". We keep the graph in
-- a single JSON blob (not normalized) because the only access patterns are
-- list-versions and restore-version — no per-node querying needed.

CREATE TABLE IF NOT EXISTS `ai_workflow_versions` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `workflow_id` BIGINT UNSIGNED NOT NULL,
  `version_num` INT NOT NULL,                -- monotonic per workflow
  `label` VARCHAR(120) NULL,                 -- user-supplied tag, optional
  `snapshot_json` JSON NOT NULL,             -- { nodes:[...], edges:[...], groups:[...] }
  `created_by` BIGINT UNSIGNED NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_wf_version` (`workflow_id`, `version_num`),
  KEY `idx_wf_created` (`workflow_id`, `created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Visual groups (cluster nodes inside the canvas). Pure presentational; the
-- executor doesn't care about group membership.
CREATE TABLE IF NOT EXISTS `ai_workflow_groups` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `workflow_id` BIGINT UNSIGNED NOT NULL,
  `label` VARCHAR(120) NULL,
  `color` VARCHAR(20) NULL,                  -- hex / token name
  `collapsed` TINYINT(1) NOT NULL DEFAULT 0,
  `bounds_json` JSON NULL,                   -- {x,y,w,h} cached for fast hit-test
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_wf` (`workflow_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Add group_id to existing ai_workflow_nodes so nodes can opt into a group
-- without forcing a join when they don't have one. The migration runner only
-- applies each file once (ai_migrations table) so the bare ADD COLUMN is safe.
ALTER TABLE `ai_workflow_nodes`
  ADD COLUMN `group_id` BIGINT UNSIGNED NULL AFTER `position_y`,
  ADD KEY `idx_group` (`group_id`);

-- Teams. v1.2 feature, but the tables exist now so foreign keys on
-- billing/subscriptions/projects compile cleanly and nothing has to change
-- schema-wise when team UI ships.

CREATE TABLE IF NOT EXISTS `ai_teams` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(120) NOT NULL,
  `slug` VARCHAR(80) NOT NULL,
  `owner_id` BIGINT UNSIGNED NOT NULL,
  `plan_id` BIGINT UNSIGNED NULL,
  `credits_balance` DECIMAL(12,4) NOT NULL DEFAULT 0,
  `avatar_url` VARCHAR(1024) NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_slug` (`slug`),
  KEY `idx_owner` (`owner_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `ai_team_members` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `team_id` BIGINT UNSIGNED NOT NULL,
  `user_id` BIGINT UNSIGNED NOT NULL,
  `role` VARCHAR(20) NOT NULL DEFAULT 'editor',  -- 'owner'|'admin'|'editor'|'viewer'
  `invited_by` BIGINT UNSIGNED NULL,
  `joined_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_member` (`team_id`, `user_id`),
  KEY `idx_user` (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Optional team scope on projects. Pre-existing rows have team_id=NULL =
-- "personal project". Column is added after `user_id` (the existing owner
-- column is named user_id in 000001_create_ai_projects.sql, not owner_id).
ALTER TABLE `ai_projects`
  ADD COLUMN `team_id` BIGINT UNSIGNED NULL AFTER `user_id`,
  ADD KEY `idx_team` (`team_id`);

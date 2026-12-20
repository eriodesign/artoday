-- Workflow templates. A template is just a serialized workflow graph plus
-- presentation metadata (cover, category, featured_order). "Instantiate" =
-- clone the workflow_json into a new workflow under the user's project.
--
-- Public templates are surfaced in the template gallery; private templates
-- are scoped to author_id. featured_order drives the homepage sort.

CREATE TABLE IF NOT EXISTS `ai_templates` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `category` VARCHAR(60) NOT NULL,                  -- 'ecommerce'|'ads'|'social'|'branding'|...
  `name` VARCHAR(160) NOT NULL,
  `description` TEXT NULL,
  `cover_url` VARCHAR(1024) NULL,
  `workflow_json` JSON NOT NULL,                    -- { nodes, edges, groups, default_inputs }
  `author_id` BIGINT UNSIGNED NULL,
  `is_public` TINYINT(1) NOT NULL DEFAULT 0,
  `featured_order` INT NOT NULL DEFAULT 0,
  `usage_count` INT NOT NULL DEFAULT 0,
  `tags_json` JSON NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_public_featured` (`is_public`, `featured_order`),
  KEY `idx_category` (`category`),
  KEY `idx_author` (`author_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

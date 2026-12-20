-- Brand kits: per-user (or per-project) bundles of palette + fonts + logo.
-- A workflow node `brand_kit` outputs the bundle so downstream generation
-- nodes (poster, product_hero) can apply the brand consistently.

CREATE TABLE IF NOT EXISTS `ai_brand_kits` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `owner_id` BIGINT UNSIGNED NOT NULL,
  `project_id` BIGINT UNSIGNED NULL,             -- nullable: global kit vs project kit
  `name` VARCHAR(120) NOT NULL,
  `primary_color` VARCHAR(16) NULL,              -- e.g. "#ff7759"
  `secondary_color` VARCHAR(16) NULL,
  `palette_json` JSON NULL,                      -- [{name,hex,role},...]
  `fonts_json` JSON NULL,                        -- [{role:"heading",family:"Inter",weights:[400,600]},...]
  `logo_asset_id` BIGINT UNSIGNED NULL,
  `voice_json` JSON NULL,                        -- tone-of-voice rules for copy LLM nodes
  `metadata_json` JSON NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_owner` (`owner_id`),
  KEY `idx_project` (`project_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

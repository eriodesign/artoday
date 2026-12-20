CREATE TABLE IF NOT EXISTS `ai_canvas_versions` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `canvas_id` BIGINT UNSIGNED NOT NULL,
  `label` VARCHAR(120) NULL,
  `doc_json` LONGTEXT NOT NULL,
  `created_by` BIGINT UNSIGNED NULL,
  `source` ENUM('manual','auto_save','restore') NOT NULL DEFAULT 'auto_save',
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_canvas_created` (`canvas_id`, `created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

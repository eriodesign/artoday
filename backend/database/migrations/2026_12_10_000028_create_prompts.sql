-- Store searchable personal prompts with titles, tags and use counts.
-- Filter every operation by user_id. The prompt handler limits each account to 500 entries.
-- Using a prompt increments use_count and leaves the last edit timestamp intact.
CREATE TABLE IF NOT EXISTS `ai_prompts` (
  `id`         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id`    BIGINT UNSIGNED NOT NULL,
  `title`      VARCHAR(120)    NOT NULL,
  `content`    TEXT            NOT NULL,
  `tags_json`  JSON            NULL,              -- Up to eight tags, each at most 20 characters
  `use_count`  INT             NOT NULL DEFAULT 0,
  `created_at` DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_prompts_user_updated` (`user_id`, `updated_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

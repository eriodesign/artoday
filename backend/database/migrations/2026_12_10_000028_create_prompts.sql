-- 提示词库：每个用户自己保存的提示词（标题 + 内容 + 标签），可搜索、按标签筛选、记录使用次数。
-- 只属于创建者（user_id），接口里所有读写都按 user_id 过滤；每人最多 500 条（handlers/prompts.go）。
-- 「使用」只加 use_count，不改 updated_at（updated_at 表示最后一次编辑）。
CREATE TABLE IF NOT EXISTS `ai_prompts` (
  `id`         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id`    BIGINT UNSIGNED NOT NULL,
  `title`      VARCHAR(120)    NOT NULL,
  `content`    TEXT            NOT NULL,
  `tags_json`  JSON            NULL,              -- ["主图","服装"]，最多 8 个，每个 ≤ 20 字
  `use_count`  INT             NOT NULL DEFAULT 0,
  `created_at` DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_prompts_user_updated` (`user_id`, `updated_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS ai_system_prompts (
  source_id CHAR(36) NOT NULL PRIMARY KEY,
  title VARCHAR(512) NOT NULL,
  zh_text MEDIUMTEXT NOT NULL,
  en_text MEDIUMTEXT NOT NULL,
  category VARCHAR(120) NOT NULL,
  tags JSON NOT NULL,
  media JSON NOT NULL,
  analysis MEDIUMTEXT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  KEY recent (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE ai_prompts ADD COLUMN details_json JSON NULL;

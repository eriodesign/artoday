CREATE TABLE IF NOT EXISTS ai_frame_reviews (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  project_id BIGINT UNSIGNED NOT NULL,
  frame_id VARBINARY(255) NOT NULL,
  version_ms BIGINT NOT NULL,
  token_hash BINARY(32) NOT NULL UNIQUE,
  image_hash BINARY(32) NOT NULL,
  image_url TEXT NOT NULL,
  snapshot_json MEDIUMTEXT NOT NULL,
  expires_at DATETIME NOT NULL,
  KEY owner_project (user_id,project_id,expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

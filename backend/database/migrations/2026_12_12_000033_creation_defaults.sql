CREATE TABLE IF NOT EXISTS ai_bm_account (
  singleton TINYINT UNSIGNED PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL UNIQUE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CHECK (singleton = 1)
);

-- Zero is the platform. All other keys come from the authenticated session.
CREATE TABLE IF NOT EXISTS ai_creation_defaults (
  scope_user_id BIGINT UNSIGNED PRIMARY KEY,
  config_json JSON NOT NULL,
  revision BIGINT UNSIGNED NOT NULL DEFAULT 1,
  changed_by BIGINT UNSIGNED NOT NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

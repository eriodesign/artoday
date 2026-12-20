-- Group and bookmark assets by product. Removing a library entry keeps files referenced by canvases and runs.
ALTER TABLE `ai_assets`
  ADD COLUMN `group_name` VARCHAR(120) NULL AFTER `original_filename`,
  ADD COLUMN `favorite`   TINYINT(1)   NOT NULL DEFAULT 0 AFTER `group_name`,
  ADD COLUMN `hidden`     TINYINT(1)   NOT NULL DEFAULT 0 AFTER `favorite`,
  ADD KEY `idx_assets_user_group` (`user_id`, `group_name`),
  ADD KEY `idx_assets_user_source` (`user_id`, `source`, `id`);

-- Record a restorable app revision on each save or publication.
CREATE TABLE IF NOT EXISTS `ai_template_versions` (
  `id`            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `template_id`   BIGINT UNSIGNED NOT NULL,
  `user_id`       BIGINT UNSIGNED NOT NULL,
  `version`       INT             NOT NULL,
  `name`          VARCHAR(160)    NOT NULL,
  `workflow_json` LONGTEXT        NOT NULL,
  `note`          VARCHAR(200)    NULL,
  `created_at`    DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_template_version` (`template_id`, `version`),
  KEY `idx_template_versions_user` (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Show personal API keys once at creation and store only their SHA-256 digests.
CREATE TABLE IF NOT EXISTS `ai_api_keys` (
  `id`           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id`      BIGINT UNSIGNED NOT NULL,
  `name`         VARCHAR(80)     NOT NULL,
  `prefix`       VARCHAR(16)     NOT NULL,              -- Display ck_ followed by the first six characters.
  `key_hash`     CHAR(64)        NOT NULL,
  `last_used_at` DATETIME        NULL,
  `revoked_at`   DATETIME        NULL,
  `created_at`   DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_api_key_hash` (`key_hash`),
  KEY `idx_api_keys_user` (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- When the API is enabled, save the graph compiled by the form client for later API runs.
CREATE TABLE IF NOT EXISTS `ai_app_specs` (
  `id`          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id`     BIGINT UNSIGNED NOT NULL,
  `app_id`      VARCHAR(120)    NOT NULL,              -- Same app_id as a run, e.g. tpl:<id> or set-model-swap
  `title`       VARCHAR(180)    NOT NULL,
  `graph_json`  LONGTEXT        NOT NULL,
  `fields_json` JSON            NULL,                  -- List the parameters API clients may override in settings as {name, ref, key, type, options?}.
  `slots_json`  JSON            NULL,                  -- [{key, label, kind, mode, required, max}]
  `updated_at`  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_app_spec` (`user_id`, `app_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Each user has a signing secret. Send X-Creator-Signature as sha256=HMAC(secret, body).
ALTER TABLE `users` ADD COLUMN `webhook_secret` VARCHAR(64) NULL;

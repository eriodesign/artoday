-- Each talent profile includes identity notes, multiple views and optional video.
-- Real people require consent_json and consent_expires_at. Expiration disables the profile and invalidates file links.
-- Re-runnable: IF NOT EXISTS guards the table creates.
CREATE TABLE IF NOT EXISTS `ai_talents` (
  `id`                 BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id`            BIGINT UNSIGNED NOT NULL,
  `name`               VARCHAR(100) NOT NULL,
  `source`             VARCHAR(10)  NOT NULL DEFAULT 'ai',
  `status`             VARCHAR(16)  NOT NULL DEFAULT 'draft',
  `attributes_json`    JSON         NULL,
  `identity_spec`      TEXT         NULL,
  `spec_version`       INT          NOT NULL DEFAULT 1,
  `base_hair`          VARCHAR(191) NOT NULL DEFAULT '',
  `cover_url`          VARCHAR(1024) NULL,
  `consent_json`       JSON         NULL,
  `consent_expires_at` DATETIME     NULL,
  `notes`              TEXT         NULL,
  `created_at`         DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`         DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_talents_user` (`user_id`, `status`),
  KEY `idx_talents_consent` (`consent_expires_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `ai_talent_assets` (
  `id`              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `talent_id`       BIGINT UNSIGNED NOT NULL,
  `user_id`         BIGINT UNSIGNED NOT NULL,
  `kind`            VARCHAR(10)  NOT NULL DEFAULT 'image',
  `view`            VARCHAR(32)  NOT NULL,
  `url`             VARCHAR(1024) NOT NULL,
  `poster_url`      VARCHAR(1024) NULL,
  `width`           INT          NOT NULL DEFAULT 0,
  `height`          INT          NOT NULL DEFAULT 0,
  `duration`        INT          NULL,
  `version`         INT          NOT NULL DEFAULT 1,
  `spec_version`    INT          NOT NULL DEFAULT 1,
  `is_canonical`    TINYINT(1)   NOT NULL DEFAULT 0,
  `status`          VARCHAR(16)  NOT NULL DEFAULT 'candidate',
  `qa_json`         JSON         NULL,
  `prompt`          TEXT         NULL,
  `model`           VARCHAR(128) NOT NULL DEFAULT '',
  `cost_usd`        DECIMAL(10,4) NOT NULL DEFAULT 0,
  `parent_asset_id` BIGINT UNSIGNED NULL,
  `run_id`          BIGINT UNSIGNED NULL,
  `created_at`      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_talent_assets_talent` (`talent_id`, `view`),
  KEY `idx_talent_assets_user` (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Record which item in which run used each talent profile under consent.
CREATE TABLE IF NOT EXISTS `ai_talent_usages` (
  `id`          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `talent_id`   BIGINT UNSIGNED NOT NULL,
  `user_id`     BIGINT UNSIGNED NOT NULL,
  `run_id`      BIGINT UNSIGNED NULL,
  `item_index`  INT          NULL,
  `purpose`     VARCHAR(32)  NOT NULL DEFAULT '',
  `created_at`  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_talent_usages_talent` (`talent_id`),
  KEY `idx_talent_usages_run` (`run_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

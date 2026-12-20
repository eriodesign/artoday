-- 素材库（N1）：素材按商品分组、收藏、从素材库移除（不删文件——画布 / 运行里可能还在用）
ALTER TABLE `ai_assets`
  ADD COLUMN `group_name` VARCHAR(120) NULL AFTER `original_filename`,
  ADD COLUMN `favorite`   TINYINT(1)   NOT NULL DEFAULT 0 AFTER `group_name`,
  ADD COLUMN `hidden`     TINYINT(1)   NOT NULL DEFAULT 0 AFTER `favorite`,
  ADD KEY `idx_assets_user_group` (`user_id`, `group_name`),
  ADD KEY `idx_assets_user_source` (`user_id`, `source`, `id`);

-- 我的应用的版本历史（T4）：每次发布 / 保存记一版，可以恢复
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

-- 开放 API（T3）：个人密钥只存 SHA-256，明文只在创建时显示一次
CREATE TABLE IF NOT EXISTS `ai_api_keys` (
  `id`           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id`      BIGINT UNSIGNED NOT NULL,
  `name`         VARCHAR(80)     NOT NULL,
  `prefix`       VARCHAR(16)     NOT NULL,              -- 显示用：ck_ + 前 6 位
  `key_hash`     CHAR(64)        NOT NULL,
  `last_used_at` DATETIME        NULL,
  `revoked_at`   DATETIME        NULL,
  `created_at`   DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_api_key_hash` (`key_hash`),
  KEY `idx_api_keys_user` (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 应用的 API 规格（T3）：流程图由前端编译（和表单同一份），在「启用 API」时存到服务端；API 调用按它跑
CREATE TABLE IF NOT EXISTS `ai_app_specs` (
  `id`          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id`     BIGINT UNSIGNED NOT NULL,
  `app_id`      VARCHAR(120)    NOT NULL,              -- 和运行的 app_id 一样：tpl:<id> / set-model-swap
  `title`       VARCHAR(180)    NOT NULL,
  `graph_json`  LONGTEXT        NOT NULL,
  `fields_json` JSON            NULL,                  -- [{name, ref, key, type, options?}]：API 的 settings 能改哪些参数
  `slots_json`  JSON            NULL,                  -- [{key, label, kind, mode, required, max}]
  `updated_at`  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_app_spec` (`user_id`, `app_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 回调签名密钥（T3）：每人一个，回调请求带 X-Creator-Signature: sha256=HMAC(secret, body)
ALTER TABLE `users` ADD COLUMN `webhook_secret` VARCHAR(64) NULL;

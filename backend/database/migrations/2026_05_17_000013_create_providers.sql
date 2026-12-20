-- AI providers (OpenAI, Flux, Replicate, ...) and the models they expose.
-- Separating metadata from credentials means an admin can list/disable a
-- provider in the UI without ever touching keys, and per-user/team keys can
-- live alongside the system default.

CREATE TABLE IF NOT EXISTS `ai_providers` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(60) NOT NULL,                -- machine name: 'openai','flux','replicate','fal','comfyui','runway','kling','luma','google_imagen','custom_http'
  `kind` VARCHAR(20) NOT NULL,                -- 'image'|'video'|'llm'|'multi'
  `display_name` VARCHAR(120) NOT NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'active',  -- 'active'|'disabled'|'experimental'
  `priority` INT NOT NULL DEFAULT 100,        -- router uses lower=higher priority
  `manifest_json` JSON NULL,                  -- custom_http config; null for built-ins
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_name` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `ai_models` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `provider_id` BIGINT UNSIGNED NOT NULL,
  `model_key` VARCHAR(120) NOT NULL,           -- 'gpt-image-1','flux-pro-1.1','sdxl-1.0',...
  `display_name` VARCHAR(160) NOT NULL,
  `modality` VARCHAR(20) NOT NULL,             -- 'image'|'video'|'llm'
  `capabilities_json` JSON NULL,               -- ['t2i','i2i','inpaint','outpaint','upscale','controlnet',...]
  `credits_per_call_min` DECIMAL(10,4) NOT NULL DEFAULT 0,
  `credits_per_call_max` DECIMAL(10,4) NULL,
  `default_params_json` JSON NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'active',
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_provider_model` (`provider_id`, `model_key`),
  KEY `idx_modality` (`modality`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Credentials. owner_id+team_id are both nullable; a row with both null is
-- a system-wide default (admin setting). Otherwise scoped to the user/team
-- that owns it. cred_json_encrypted is opaque to the DB layer; encryption
-- happens in app/support/Crypto.php.
CREATE TABLE IF NOT EXISTS `ai_provider_credentials` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `provider_id` BIGINT UNSIGNED NOT NULL,
  `owner_id` BIGINT UNSIGNED NULL,
  `team_id` BIGINT UNSIGNED NULL,
  `label` VARCHAR(120) NULL,                   -- e.g. "My Replicate", "Team prod key"
  `kind` VARCHAR(20) NOT NULL DEFAULT 'api_key', -- 'api_key'|'oauth'|'http'
  `cred_json_encrypted` MEDIUMTEXT NOT NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'active',
  `last_used_at` DATETIME NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_provider_owner` (`provider_id`, `owner_id`),
  KEY `idx_provider_team` (`provider_id`, `team_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Seed the 10 known providers so the catalog UI has something to show on
-- first boot. Admin can disable/reorder/edit.
INSERT INTO `ai_providers` (`name`, `kind`, `display_name`, `priority`, `status`) VALUES
  ('mock',          'multi', 'Mock (dev)',          900, 'active'),
  ('openai',        'multi', 'OpenAI',              100, 'active'),
  ('flux',          'image', 'Flux (BFL)',          110, 'active'),
  ('stability',     'image', 'Stability AI',        120, 'active'),
  ('replicate',     'multi', 'Replicate',           130, 'active'),
  ('fal',           'multi', 'Fal.ai',              140, 'active'),
  ('comfyui',       'image', 'ComfyUI (self-host)', 200, 'experimental'),
  ('runway',        'video', 'Runway',              150, 'active'),
  ('kling',         'video', 'Kling',               160, 'active'),
  ('luma',          'video', 'Luma',                170, 'active'),
  ('google_imagen', 'image', 'Google Imagen',       180, 'active'),
  ('custom_http',   'multi', 'Custom HTTP',         800, 'active');

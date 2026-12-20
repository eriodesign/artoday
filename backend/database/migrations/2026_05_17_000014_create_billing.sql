-- Credits-based billing. usage_records is the log; credit_transactions is the
-- ledger; subscriptions ties a user/team to a plan. Plans are seeded with
-- 3 tiers; everything else is derived.

CREATE TABLE IF NOT EXISTS `ai_billing_plans` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `code` VARCHAR(40) NOT NULL,                 -- 'free','starter','pro'
  `name` VARCHAR(120) NOT NULL,
  `monthly_price_cents` INT NOT NULL DEFAULT 0,
  `monthly_credits` INT NOT NULL DEFAULT 0,
  `features_json` JSON NULL,
  `stripe_price_id` VARCHAR(80) NULL,
  `active` TINYINT(1) NOT NULL DEFAULT 1,
  `sort_order` INT NOT NULL DEFAULT 0,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_code` (`code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `ai_subscriptions` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id` BIGINT UNSIGNED NULL,
  `team_id` BIGINT UNSIGNED NULL,
  `plan_id` BIGINT UNSIGNED NOT NULL,
  `stripe_subscription_id` VARCHAR(80) NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'active',  -- 'active'|'past_due'|'canceled'
  `current_period_start` DATETIME NULL,
  `current_period_end` DATETIME NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_user` (`user_id`),
  KEY `idx_team` (`team_id`),
  KEY `idx_stripe` (`stripe_subscription_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Usage log. One row per chargeable action — typically one node_run, but
-- could also be storage egress or a manual adjustment. Aggregations for the
-- billing page run on (user_id, recorded_at).
CREATE TABLE IF NOT EXISTS `ai_usage_records` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id` BIGINT UNSIGNED NOT NULL,
  `team_id` BIGINT UNSIGNED NULL,
  `run_id` BIGINT UNSIGNED NULL,
  `node_run_id` BIGINT UNSIGNED NULL,
  `provider_id` BIGINT UNSIGNED NULL,
  `model_id` BIGINT UNSIGNED NULL,
  `kind` VARCHAR(40) NOT NULL,                  -- 'image_gen'|'video_gen'|'llm'|'storage'|'adjust'
  `credits` DECIMAL(10,4) NOT NULL DEFAULT 0,
  `details_json` JSON NULL,                     -- per-kind detail (eg. n_images, duration_s)
  `recorded_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_user_time` (`user_id`, `recorded_at`),
  KEY `idx_run` (`run_id`),
  KEY `idx_kind` (`kind`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Ledger. Append-only. balance_after is denormalized for fast "current
-- balance" reads without scanning the whole history.
CREATE TABLE IF NOT EXISTS `ai_credit_transactions` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id` BIGINT UNSIGNED NOT NULL,
  `team_id` BIGINT UNSIGNED NULL,
  `delta` DECIMAL(10,4) NOT NULL,                -- positive = topup, negative = consumption
  `balance_after` DECIMAL(12,4) NOT NULL,
  `reason` VARCHAR(40) NOT NULL,                 -- 'topup'|'usage'|'refund'|'adjust'|'monthly_grant'
  `ref_type` VARCHAR(40) NULL,                   -- 'usage_record'|'subscription'|'stripe_invoice'
  `ref_id` BIGINT UNSIGNED NULL,
  `note` VARCHAR(255) NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_user_time` (`user_id`, `created_at`),
  KEY `idx_team_time` (`team_id`, `created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Denormalized current balance on users — populated by app code on the write
-- path. Saves a big sum() on every nav.
-- Table is `users` (not `ai_users`); see 000007_create_users.sql.
ALTER TABLE `users`
  ADD COLUMN `credits_balance` DECIMAL(12,4) NOT NULL DEFAULT 0 AFTER `email`,
  ADD COLUMN `current_plan_id` BIGINT UNSIGNED NULL AFTER `credits_balance`;

-- Seed three plans.
INSERT INTO `ai_billing_plans` (`code`, `name`, `monthly_price_cents`, `monthly_credits`, `features_json`, `sort_order`) VALUES
  ('free',    'Free',     0,    20,
    JSON_OBJECT('templates', true, 'export_watermark', true, 'support', 'community'), 1),
  ('starter', 'Starter',  990,  500,
    JSON_OBJECT('templates', true, 'export_watermark', false, 'support', 'email'), 2),
  ('pro',     'Pro',      2900, 2000,
    JSON_OBJECT('templates', true, 'export_watermark', false, 'support', 'priority', 'brand_kits', true, 'team', true), 3);

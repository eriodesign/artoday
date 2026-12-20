-- Reserve on confirmation, settle actual usage and release unused credits. Refund the full hold on failure.
-- CREDITS_PER_USD sets the exchange rate. Only settlement and grants change users.credits_balance.
-- Available credits exclude the uncharged portion of open reservations.
-- Reserve per tool call or once per server workflow using the run ID as the flow_run key.
-- On startup and every ten minutes, billing.SweepStale releases reservations idle for two hours.
CREATE TABLE IF NOT EXISTS `ai_credit_holds` (
  `id`         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id`    BIGINT UNSIGNED NOT NULL,
  `ref_type`   VARCHAR(40)   NOT NULL,              -- tool_call | flow_run
  `ref_key`    VARCHAR(64)   NOT NULL DEFAULT '',   -- Tool call ID or workflow run ID
  `label`      VARCHAR(191)  NOT NULL DEFAULT '',   -- Purpose in Chinese, such as image generation or a batch model swap
  `reserved`   DECIMAL(12,4) NOT NULL DEFAULT 0,
  `charged`    DECIMAL(12,4) NOT NULL DEFAULT 0,
  `refunded`   DECIMAL(12,4) NOT NULL DEFAULT 0,
  `status`     VARCHAR(16)   NOT NULL DEFAULT 'open', -- open | closed
  `created_at` DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `closed_at`  DATETIME      NULL,
  PRIMARY KEY (`id`),
  KEY `idx_holds_user_status` (`user_id`, `status`),
  KEY `idx_holds_status_updated` (`status`, `updated_at`),
  KEY `idx_holds_ref` (`ref_type`, `ref_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Older ledger rows fall back to delta, balance_after and reason for missing fields.
-- reason holds grant, reserve, settle, refund or adjust. Older rows also use usage, monthly_grant or topup.
-- delta measures the balance change and stays zero for holds and refunds. credits records signed activity.
ALTER TABLE `ai_credit_transactions` ADD COLUMN `credits` DECIMAL(12,4) NULL AFTER `delta`;
ALTER TABLE `ai_credit_transactions` ADD COLUMN `available_after` DECIMAL(12,4) NULL AFTER `balance_after`;
ALTER TABLE `ai_credit_transactions` ADD COLUMN `label` VARCHAR(191) NULL AFTER `reason`;
ALTER TABLE `ai_credit_transactions` ADD COLUMN `ref_key` VARCHAR(64) NULL AFTER `ref_id`;
ALTER TABLE `ai_credit_transactions` ADD COLUMN `hold_id` BIGINT UNSIGNED NULL AFTER `ref_key`;
ALTER TABLE `ai_credit_transactions` ADD KEY `idx_credit_tx_user_id` (`user_id`, `id`);

-- 积分账本：确认时预留 → 完成后按实际用量结算 → 多余的退回；失败全额退回。
-- 1 积分 = $0.01 引擎费用（CREDITS_PER_USD）。users.credits_balance 只在结算 / 发放时变化；
-- 预留是冻结：可用 = 余额 − 进行中的预留（status='open' 的 reserved − charged）。
-- 每次工具调用一条预留（ref_type='tool_call'），服务端流程运行按运行合并（ref_type='flow_run'，ref_key = 运行 id）。
-- 进程崩溃留下的预留：启动时和每 10 分钟把 2 小时没有动静的预留退回（billing.SweepStale）。
CREATE TABLE IF NOT EXISTS `ai_credit_holds` (
  `id`         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id`    BIGINT UNSIGNED NOT NULL,
  `ref_type`   VARCHAR(40)   NOT NULL,              -- tool_call | flow_run
  `ref_key`    VARCHAR(64)   NOT NULL DEFAULT '',   -- 工具调用 id / 运行 id
  `label`      VARCHAR(191)  NOT NULL DEFAULT '',   -- 中文用途，例如「生成图像」「组图换模特」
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

-- 账本行补充字段（旧行这些列为 NULL，读取时回落到 delta / balance_after / reason）。
-- reason 列沿用为类型：grant | reserve | settle | refund | adjust（旧行还有 usage / monthly_grant / topup）。
-- delta = 余额变化（预留 / 退回是冻结与解冻，delta 为 0）；credits = 这一行的带符号积分（预留 −N、结算 −N、退回 +N、发放 +N）。
ALTER TABLE `ai_credit_transactions` ADD COLUMN `credits` DECIMAL(12,4) NULL AFTER `delta`;
ALTER TABLE `ai_credit_transactions` ADD COLUMN `available_after` DECIMAL(12,4) NULL AFTER `balance_after`;
ALTER TABLE `ai_credit_transactions` ADD COLUMN `label` VARCHAR(191) NULL AFTER `reason`;
ALTER TABLE `ai_credit_transactions` ADD COLUMN `ref_key` VARCHAR(64) NULL AFTER `ref_id`;
ALTER TABLE `ai_credit_transactions` ADD COLUMN `hold_id` BIGINT UNSIGNED NULL AFTER `ref_key`;
ALTER TABLE `ai_credit_transactions` ADD KEY `idx_credit_tx_user_id` (`user_id`, `id`);

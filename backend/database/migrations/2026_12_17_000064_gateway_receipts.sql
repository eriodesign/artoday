-- One row per submitted attempt. References are opaque and contain no API key or content.
CREATE TABLE IF NOT EXISTS ai_gateway_receipts (
  request_ref CHAR(32) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  hold_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  gateway_job_id VARCHAR(32) CHARACTER SET ascii NULL,
  state VARCHAR(16) NOT NULL DEFAULT 'pending',
  amount_micro BIGINT UNSIGNED NULL,
  http_status SMALLINT UNSIGNED NULL,
  checks INT UNSIGNED NOT NULL DEFAULT 0,
  next_check DATETIME NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_gateway_job(gateway_job_id),
  KEY ix_gateway_pending(state,next_check),
  KEY ix_gateway_hold(hold_id,user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_gateway_usage (
  usage_id BIGINT UNSIGNED PRIMARY KEY,
  hold_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  procurement_micro BIGINT UNSIGNED NOT NULL,
  credits BIGINT UNSIGNED NOT NULL,
  waived_credits BIGINT UNSIGNED NOT NULL DEFAULT 0,
  KEY ix_gateway_usage_hold(hold_id,user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_credit_step_settlements (
  user_id BIGINT UNSIGNED NOT NULL,
  step_digest CHAR(64) CHARACTER SET ascii PRIMARY KEY,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Aggregate both sides before joining. A workflow hold can cover many calls and steps.
CREATE OR REPLACE SQL SECURITY INVOKER VIEW ai_gateway_reconciliation AS
SELECT h.id hold_id,h.user_id,h.ref_type,h.ref_key,h.created_at,h.closed_at,h.charged,
  COALESCE(g.attempts,0) attempts,COALESCE(g.unresolved,0) unresolved,
  COALESCE(g.billed,0) billed_micro,COALESCE(u.estimated,0) procurement_micro,
  CAST(COALESCE(g.billed,0) AS SIGNED)-CAST(COALESCE(u.estimated,0) AS SIGNED) difference_micro,
  COALESCE(u.waived,0) waived_credits,
  CASE WHEN h.status='open' THEN 'open'
       WHEN g.reviews>0 THEN 'review'
       WHEN g.unresolved>0 THEN 'pending'
       WHEN h.charged<>COALESCE(t.charged,0) OR h.charged<>COALESCE(u.credits,0) THEN 'ledger_mismatch'
       WHEN u.waived>0 THEN 'credit_shortfall'
       WHEN g.attempts IS NULL THEN 'missing_receipt'
       WHEN g.billed>0 AND h.charged=0 THEN 'platform_cost'
       WHEN g.billed<>COALESCE(u.estimated,0) THEN 'cost_mismatch'
       ELSE 'matched' END AS result
FROM ai_credit_holds h
LEFT JOIN (SELECT hold_id,user_id,COUNT(*) attempts,
  SUM(state NOT IN ('settled','refunded','rejected')) unresolved,SUM(state='review') reviews,
  SUM(IF(state='settled',amount_micro,0)) billed FROM ai_gateway_receipts GROUP BY hold_id,user_id) g ON g.hold_id=h.id AND g.user_id=h.user_id
LEFT JOIN (SELECT hold_id,user_id,SUM(procurement_micro) estimated,SUM(credits) credits,SUM(waived_credits) waived
  FROM ai_gateway_usage GROUP BY hold_id,user_id) u ON u.hold_id=h.id AND u.user_id=h.user_id
LEFT JOIN (SELECT hold_id,user_id,SUM(-delta) charged FROM ai_credit_transactions WHERE reason='settle' GROUP BY hold_id,user_id) t ON t.hold_id=h.id AND t.user_id=h.user_id
WHERE g.attempts IS NOT NULL OR u.credits IS NOT NULL;

CREATE TABLE IF NOT EXISTS ai_topups (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT UNSIGNED NOT NULL,
    plan_id BIGINT UNSIGNED NOT NULL,
    plan_name VARCHAR(191) NOT NULL,
    price_cents INT UNSIGNED NOT NULL,
    credits INT UNSIGNED NOT NULL,
    status ENUM('pending','credited','cancelled','rejected') NOT NULL DEFAULT 'pending',
    pending_user BIGINT UNSIGNED GENERATED ALWAYS AS (IF(status='pending', user_id, NULL)) STORED,
    receipt VARCHAR(80) NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    resolved_at TIMESTAMP NULL,
    UNIQUE KEY uq_pending_user (pending_user),
    KEY idx_topups_user (user_id,id),
    KEY idx_topups_status (status,id)
);

-- Dedicated platform key counters include every accepted attempt, even free and refunded ones.
CREATE TABLE IF NOT EXISTS ai_gateway_checks (
  id BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  key_id VARCHAR(32) CHARACTER SET ascii NOT NULL,
  gateway_count BIGINT NOT NULL,
  recorded_count BIGINT NOT NULL,
  gateway_micro BIGINT NOT NULL,
  recorded_micro BIGINT NOT NULL,
  unresolved BIGINT NOT NULL,
  result VARCHAR(16) NOT NULL,
  checked_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

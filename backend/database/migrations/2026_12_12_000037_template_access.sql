CREATE TABLE IF NOT EXISTS ai_template_access (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  template_id BIGINT UNSIGNED NOT NULL,
  version INT NOT NULL,
  recipient_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY version_recipient (template_id, version, recipient_id),
  KEY recipient (recipient_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- A mailbox keeps its welcome-credit history after address changes or deletion.
-- Match signupMailbox in Go. Never rewrite an existing balance or login address.
CREATE TABLE IF NOT EXISTS ai_signup_claims (
  mailbox_hash BINARY(32) PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  credits INT UNSIGNED NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

INSERT IGNORE INTO ai_signup_claims (mailbox_hash,user_id,credits)
SELECT UNHEX(SHA2(IF(domain IN ('gmail.com','googlemail.com'),
  CONCAT(REPLACE(local_part,'.',''),'@gmail.com'), CONCAT(local_part,'@',domain)),256)),id,0
FROM (SELECT id, SUBSTRING_INDEX(SUBSTRING_INDEX(LOWER(TRIM(email)),'@',1),'+',1) AS local_part,
  SUBSTRING_INDEX(LOWER(TRIM(email)),'@',-1) AS domain FROM users WHERE email LIKE '%@%') AS existing
ORDER BY id;

ALTER TABLE ai_enterprises ADD UNIQUE KEY enterprise_name (name);

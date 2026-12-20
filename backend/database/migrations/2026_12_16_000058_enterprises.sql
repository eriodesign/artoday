-- A login belongs to at most one enterprise. The BM singleton stays separate.
CREATE TABLE IF NOT EXISTS ai_enterprises (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(80) NOT NULL,
  shared_team_id BIGINT UNSIGNED NULL UNIQUE,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS ai_enterprise_accounts (
  user_id BIGINT UNSIGNED PRIMARY KEY,
  enterprise_id BIGINT UNSIGNED NULL,
  role ENUM('manager','supervisor','employee') NOT NULL,
  home_team_id BIGINT UNSIGNED NULL UNIQUE,
  removed_at DATETIME NULL,
  KEY idx_enterprise_role (enterprise_id,removed_at,role)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE ai_teams ADD COLUMN enterprise_id BIGINT UNSIGNED NULL, ADD KEY idx_enterprise_owner (enterprise_id,owner_id);
ALTER TABLE ai_team_members ADD COLUMN enterprise_managed BOOLEAN NOT NULL DEFAULT FALSE;

-- Keep accepted pre-upgrade teams operating at their original scope. Do not
-- infer common employers from invitations or give anyone new visibility.
INSERT IGNORE INTO ai_enterprise_accounts(user_id,role)
SELECT participants.uid,'employee' FROM (
  SELECT t.owner_id uid FROM ai_teams t JOIN ai_team_members m ON m.team_id=t.id WHERE m.role IN ('editor','viewer')
  UNION SELECT user_id FROM ai_team_members WHERE role IN ('editor','viewer')
  UNION SELECT t.owner_id FROM ai_teams t JOIN ai_work_items w ON w.team_id=t.id
) participants WHERE NOT EXISTS (SELECT 1 FROM ai_bm_account WHERE user_id=participants.uid);

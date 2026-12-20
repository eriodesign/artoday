-- Managers can serve more than one company with the same login and ledger.
ALTER TABLE ai_enterprise_accounts DROP PRIMARY KEY,
  ADD COLUMN id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY FIRST,
  ADD UNIQUE KEY membership (user_id,enterprise_id),
  ADD COLUMN linked_account BOOLEAN NOT NULL DEFAULT FALSE;

-- Record the scope when submitting unlinked jobs. Never assign pre-existing
-- personal history to an employer, even when a login is linked later.
CREATE TABLE ai_enterprise_runs (
  run_id BIGINT UNSIGNED PRIMARY KEY,
  enterprise_id BIGINT UNSIGNED NOT NULL,
  KEY enterprise_runs (enterprise_id,run_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

ALTER TABLE ai_team_groups ADD COLUMN workspace_id BIGINT UNSIGNED NULL UNIQUE;

CREATE TABLE ai_enterprise_invitations (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  enterprise_id BIGINT UNSIGNED NOT NULL,
  supervisor_id BIGINT UNSIGNED NOT NULL,
  group_id BIGINT UNSIGNED NOT NULL,
  email VARCHAR(190) NOT NULL,
  token_hash BINARY(32) NOT NULL UNIQUE,
  expires_at DATETIME NOT NULL,
  accepted_at DATETIME NULL,
  revoked_at DATETIME NULL,
  KEY supervisor_invites (supervisor_id,enterprise_id,expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

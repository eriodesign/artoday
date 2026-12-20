-- Reporting lines and invitation rights are explicit workspace decisions.
-- Existing invited_by values describe provenance only. Leave managers unset.
ALTER TABLE ai_team_members ADD COLUMN manager_id BIGINT UNSIGNED NULL;
ALTER TABLE ai_team_members ADD COLUMN can_invite TINYINT(1) NOT NULL DEFAULT 0;
ALTER TABLE ai_team_members ADD KEY idx_team_manager (team_id, manager_id, role);
ALTER TABLE ai_team_members ADD KEY idx_team_inviter (team_id, invited_by, role);

-- Explicitly selected reviewers survive reporting changes, including legacy assignments.
ALTER TABLE ai_work_items ADD COLUMN reviewer_auto TINYINT(1) NOT NULL DEFAULT 0;

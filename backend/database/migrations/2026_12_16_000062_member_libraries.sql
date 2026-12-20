-- Rows are scoped to one membership, never to an email or a workspace name.
-- New links start after existing resources. A historical grant is explicit
-- and bounded, and does not modify the original jobs, canvases or credits.
CREATE TABLE IF NOT EXISTS ai_member_libraries (
  home_team_id BIGINT UNSIGNED PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  enterprise_id BIGINT UNSIGNED NOT NULL,
  manager_private BOOLEAN NOT NULL DEFAULT FALSE,
  asset_after BIGINT UNSIGNED NOT NULL,
  talent_after BIGINT UNSIGNED NOT NULL,
  prompt_after BIGINT UNSIGNED NOT NULL,
  run_through BIGINT UNSIGNED NOT NULL DEFAULT 0,
  project_through BIGINT UNSIGNED NOT NULL DEFAULT 0,
  KEY member_enterprise (user_id,enterprise_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO ai_member_libraries(home_team_id,user_id,enterprise_id,manager_private,asset_after,talent_after,prompt_after)
SELECT a.home_team_id,a.user_id,a.enterprise_id,a.role='manager',
 COALESCE((SELECT MAX(id) FROM ai_assets WHERE user_id=a.user_id),0),
 COALESCE((SELECT MAX(id) FROM ai_talents WHERE user_id=a.user_id),0),
 COALESCE((SELECT MAX(id) FROM ai_prompts WHERE user_id=a.user_id),0)
FROM ai_enterprise_accounts a WHERE a.removed_at IS NULL AND a.home_team_id IS NOT NULL AND a.enterprise_id IS NOT NULL;

-- The team and its members refer to the same project, not one clone per person.
CREATE TABLE IF NOT EXISTS ai_team_default_campaigns (
  team_id BIGINT UNSIGNED PRIMARY KEY,
  campaign_id BIGINT UNSIGNED NOT NULL UNIQUE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO ai_campaigns(team_id,name,created_by)
SELECT t.id,CONCAT(g.name,' · 日常工作'),t.owner_id
FROM ai_team_groups g JOIN ai_teams t ON t.id=g.workspace_id
JOIN ai_enterprises e ON e.shared_team_id=g.team_id AND e.id=t.enterprise_id
WHERE NOT EXISTS(SELECT 1 FROM ai_campaigns c WHERE c.team_id=t.id);

INSERT IGNORE INTO ai_team_default_campaigns(team_id,campaign_id)
SELECT c.team_id,c.id FROM ai_campaigns c JOIN ai_team_groups g ON g.workspace_id=c.team_id
JOIN ai_enterprises e ON e.shared_team_id=g.team_id JOIN ai_teams t ON t.id=g.workspace_id AND t.enterprise_id=e.id
WHERE c.name=CONCAT(g.name,' · 日常工作');

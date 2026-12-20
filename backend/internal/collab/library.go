package collab

import (
	"database/sql"
	"net/http"
	"strings"

	"creator-backend/internal/pubid"
)

// t is the selected team. A manager's automatic editor membership must
// never open a peer's home. Shared and group workspaces have their own IDs.
const NotManagerHome = `NOT EXISTS (SELECT 1 FROM ai_member_libraries mh
    WHERE mh.home_team_id=t.id AND mh.manager_private=1)`

// A member's main team supplies the list of campaign names. Being invited
// only to the member's home does not grant access to their parent team.
func (s *session) campaignSpace() int64 {
	var team int64
	err := s.row(`SELECT t.id FROM ai_enterprise_accounts a JOIN ai_enterprises e ON e.id=a.enterprise_id
        JOIN ai_team_group_members gm ON gm.team_id=e.shared_team_id AND gm.user_id=a.user_id AND gm.is_primary=1
        JOIN ai_team_groups g ON g.team_id=gm.team_id AND g.id=gm.group_id
        JOIN ai_teams t ON t.id=g.workspace_id AND t.enterprise_id=a.enterprise_id
        WHERE a.home_team_id=? AND a.removed_at IS NULL AND a.role<>'manager' AND
        (t.owner_id=? OR EXISTS(SELECT 1 FROM ai_team_members m WHERE m.team_id=t.id AND m.user_id=? AND m.role IN ('editor','viewer'))) LIMIT 1`, s.team, s.uid, s.uid).Scan(&team)
	if err != nil || !Enabled(s.Config, team) {
		return s.team
	}
	return team
}

func (s *session) defaultCampaign() (*pubid.ID, error) {
	var id int64
	err := s.row(`SELECT d.campaign_id FROM ai_team_default_campaigns d JOIN ai_campaigns c ON c.id=d.campaign_id AND c.team_id=d.team_id WHERE d.team_id=?`, s.campaignSpace()).Scan(&id)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	v := pubid.ID(id)
	return &v, nil
}

// Only allow the owner and the company's managers to browse the active
// member's collection. Never accept an operator ID from the browser.
func (s *session) library(r *http.Request) (any, error) {
	if s.uid != s.owner && !s.enterpriseManager() {
		return nil, denied
	}
	var assets, talents, prompts, projects int64
	if err := s.row(`SELECT l.asset_after,l.talent_after,l.prompt_after,l.project_through
        FROM ai_member_libraries l JOIN ai_enterprise_accounts a ON a.home_team_id=l.home_team_id AND a.user_id=l.user_id AND a.enterprise_id=l.enterprise_id
        WHERE l.home_team_id=? AND a.user_id=? AND a.removed_at IS NULL AND a.role<>'manager'`, s.team, s.owner).Scan(&assets, &talents, &prompts, &projects); err != nil {
		return nil, err
	}
	var cols, from string
	args := []any{s.owner}
	switch r.URL.Query().Get("kind") {
	case "assets":
		cols = `v.id,COALESCE(NULLIF(v.original_filename,''),NULLIF(v.group_name,''),v.filename) name,v.type kind,v.source,v.group_name,v.url,v.width,v.height,v.created_at`
		from = ` FROM ai_assets v WHERE v.user_id=? AND v.id>? AND v.hidden=0
            AND (v.project_id IS NULL OR EXISTS (SELECT 1 FROM ai_projects p JOIN ai_teams t ON t.id=?
                WHERE p.id=v.project_id AND p.deleted_at IS NULL AND (p.team_id=t.id OR (p.team_id IS NULL AND p.user_id=v.user_id AND p.id<=?)
                OR EXISTS (SELECT 1 FROM ai_teams other WHERE other.id=p.team_id AND other.enterprise_id=t.enterprise_id
                AND NOT EXISTS (SELECT 1 FROM ai_member_libraries peer WHERE peer.home_team_id=other.id AND peer.manager_private=1 AND peer.user_id<>?)
                AND (other.owner_id=? OR EXISTS(SELECT 1 FROM ai_team_members am WHERE am.team_id=other.id AND am.user_id=? AND am.role IN ('editor','viewer')))))))`
		args = append(args, assets, s.team, projects, s.uid, s.uid, s.uid)
		switch r.URL.Query().Get("source") {
		case "upload", "ai_generated":
			from += " AND v.source=?"
			args = append(args, r.URL.Query().Get("source"))
		}
	case "talents":
		// Never disclose a real person's reference photos or consent evidence.
		cols = `v.id,v.name,'talent' kind,v.source,v.status,v.created_at`
		from = ` FROM ai_talents v WHERE v.user_id=? AND v.id>? AND v.status<>'deleted'`
		args = append(args, talents)
	case "prompts":
		cols = `v.id,v.title name,'prompt' kind,v.content,v.tags_json,v.created_at`
		from = ` FROM ai_prompts v WHERE v.user_id=? AND v.id>?`
		args = append(args, prompts)
	case "canvas":
		cols = `v.id,v.name,'canvas' kind,v.cover_url url,v.created_at,v.updated_at`
		from = ` FROM ai_projects v WHERE v.user_id=? AND v.team_id IS NULL AND v.deleted_at IS NULL AND v.id<=?`
		args = append(args, projects)
	default:
		return nil, invalid("请选择资源库")
	}
	if q := strings.TrimSpace(r.URL.Query().Get("q")); q != "" {
		key := map[string]string{"assets": "CONCAT_WS(' ',v.original_filename,v.group_name,v.filename)", "prompts": "CONCAT_WS(' ',v.title,v.content)"}[r.URL.Query().Get("kind")]
		if key == "" {
			key = "v.name"
		}
		from += " AND " + key + " LIKE ?"
		args = append(args, "%"+shorten(q, 120)+"%")
	}
	result, err := s.deskPage(r, cols, from, "v.id DESC", args)
	if err != nil {
		return nil, err
	}
	for _, row := range result["items"].([]object) {
		if row["kind"] == "talent" && s.TalentPreviews != nil {
			previews := s.TalentPreviews(s.ctx, s.owner, pubid.FromAny(row["id"]))
			if len(previews) > 0 {
				row["url"] = previews[0]
				row["views"] = previews
			}
		}
		if raw, ok := row["url"].(string); ok && !safeRef(raw) {
			delete(row, "url")
		}
	}
	return result, nil
}

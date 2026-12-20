package collab

import (
	"net/http"
	"strings"

	"creator-backend/internal/pubid"
)

const roster = `SELECT t.owner_id AS user_id,'owner' AS role,NULL AS manager_id FROM ai_teams t
 JOIN ai_enterprise_accounts e ON e.user_id=t.owner_id AND e.removed_at IS NULL WHERE t.id=?
 UNION ALL SELECT user_id,role,manager_id FROM ai_team_members WHERE team_id=? AND role IN ('viewer','editor')`

func (s *session) groups(r *http.Request) (any, error) {
	members, err := s.list(`SELECT m.user_id,m.role,m.manager_id,COALESCE(NULLIF(u.name,''),'成员') AS name,u.avatar_url
 FROM (`+roster+`) m JOIN users u ON u.id=m.user_id ORDER BY m.role='owner' DESC,m.user_id`, s.team, s.team)
	if err != nil {
		return nil, err
	}
	groups, err := s.list("SELECT id,name FROM ai_team_groups WHERE team_id=? ORDER BY id", s.team)
	if err != nil {
		return nil, err
	}
	links, err := s.list(`SELECT g.group_id,g.user_id,g.is_primary,IF(m.role='viewer',0,g.is_lead) is_lead
 FROM ai_team_group_members g JOIN (`+roster+`) m ON m.user_id=g.user_id WHERE g.team_id=? ORDER BY g.group_id,g.user_id`, s.team, s.team, s.team)
	if err != nil {
		return nil, err
	}
	return object{"members": members, "groups": groups, "links": links, "owner_id": pubid.Of(s.owner), "role": s.role}, nil
}

type groupMember struct {
	User    pubid.ID `json:"user_id"`
	Lead    bool     `json:"lead"`
	Primary bool     `json:"primary"`
}

func (s *session) saveGroup(r *http.Request) (any, error) {
	if s.role != "owner" {
		return nil, denied
	}
	var in struct {
		Name    string
		Members []groupMember
	}
	if err := body(r, &in); err != nil {
		return nil, err
	}
	in.Name = strings.TrimSpace(in.Name)
	if !validText(in.Name, 80) || len(in.Members) > 1000 {
		return nil, invalid("请检查小组名称和人数")
	}
	id := pathID(r)
	if r.Method == "POST" {
		var err error
		id, err = s.insert("INSERT INTO ai_team_groups(team_id,name) VALUES (?,?)", s.team, in.Name)
		if err != nil {
			return nil, err
		}
	} else {
		if !s.inTeamGroup(id) {
			return nil, missing
		}
		if err := s.exec("UPDATE ai_team_groups SET name=? WHERE id=? AND team_id=?", in.Name, id, s.team); err != nil {
			return nil, err
		}
		if err := s.exec("DELETE FROM ai_team_group_members WHERE group_id=? AND team_id=?", id, s.team); err != nil {
			return nil, err
		}
	}
	for _, m := range in.Members {
		uid := m.User.Int64()
		if !s.member(uid) || m.Lead && !s.isEditor(uid) {
			return nil, invalid("主管须为本空间编辑成员")
		}
		if m.Primary {
			if err := s.exec("UPDATE ai_team_group_members SET is_primary=0 WHERE team_id=? AND user_id=?", s.team, uid); err != nil {
				return nil, err
			}
		}
		if err := s.exec("INSERT INTO ai_team_group_members(group_id,team_id,user_id,is_lead,is_primary) VALUES(?,?,?,?,?)", id, s.team, uid, m.Lead, m.Primary); err != nil {
			return nil, err
		}
	}
	return object{"id": pubid.Of(id)}, s.event(0, "group.saved", in.Name, id)
}
func (s *session) inTeamGroup(id int64) bool {
	var one int
	return id > 0 && s.row("SELECT 1 FROM ai_team_groups WHERE id=? AND team_id=?"+s.lock(), id, s.team).Scan(&one) == nil
}
func (s *session) deleteGroup(r *http.Request) (any, error) {
	if s.role != "owner" {
		return nil, denied
	}
	id := pathID(r)
	if !s.inTeamGroup(id) {
		return nil, missing
	}
	var count int
	if err := s.row("SELECT COUNT(*) FROM ai_work_items WHERE team_id=? AND group_id=?", s.team, id).Scan(&count); err != nil {
		return nil, err
	}
	if count > 0 {
		return nil, invalid("仍有工作属于此组，请先调整归属")
	}
	if err := s.exec("DELETE FROM ai_team_group_members WHERE team_id=? AND group_id=?", s.team, id); err != nil {
		return nil, err
	}
	if err := s.exec("DELETE FROM ai_team_groups WHERE team_id=? AND id=?", s.team, id); err != nil {
		return nil, err
	}
	return true, s.event(0, "group.deleted", "", id)
}
func (s *session) campaigns(r *http.Request) (any, error) {
	space := s.campaignSpace()
	items, err := s.list(`SELECT c.id,c.name,c.created_by AS creator_id,COUNT(w.id) total,COUNT(IF(w.status IN ('done','archived'),1,NULL)) completed,
    EXISTS(SELECT 1 FROM ai_team_default_campaigns root WHERE root.campaign_id=c.id) is_default,
    (c.team_id=?) AS team_project
    FROM ai_campaigns c LEFT JOIN ai_work_items w ON w.campaign_id=c.id AND w.team_id=?
    WHERE c.team_id IN (?,?) GROUP BY c.id ORDER BY is_default DESC,c.name`, space, s.team, s.team, space)
	if err != nil || len(items) == 0 {
		return items, err
	}
	from, args := s.historyScope()
	totals, err := s.list("SELECT "+historyCampaign+" AS campaign_id,COUNT(*) AS tasks"+from+" GROUP BY "+historyCampaign, args...)
	if err != nil {
		return nil, err
	}
	counts := map[any]any{}
	for _, v := range totals {
		counts[v["campaign_id"]] = v["tasks"]
	}
	for _, v := range items {
		v["tasks"] = counts[v["id"]]
	}
	return items, nil
}
func (s *session) createCampaign(r *http.Request) (any, error) {
	if s.role == "viewer" {
		return nil, denied
	}
	var in struct {
		Name   string
		Parent pubid.ID `json:"parent_id"`
	}
	if err := body(r, &in); err != nil {
		return nil, err
	}
	name := strings.TrimSpace(in.Name)
	space := s.campaignSpace()
	if space != s.team {
		var editor int
		if s.row(`SELECT 1 FROM ai_teams t WHERE t.id=? AND (t.owner_id=? OR EXISTS(SELECT 1 FROM ai_team_members WHERE team_id=t.id AND user_id=? AND role='editor'))`, space, s.uid, s.uid).Scan(&editor) != nil {
			space = s.team
		}
	}
	if in.Parent > 0 {
		var parent string
		if err := s.row("SELECT name,team_id FROM ai_campaigns WHERE id=? AND team_id IN (?,?)", in.Parent, space, s.team).Scan(&parent, &space); err != nil {
			return nil, err
		}
		if name == "" {
			return nil, invalid("请填写子项目名称")
		}
		name = parent + " / " + name
	}
	if !validText(name, 120) {
		return nil, invalid("请填写业务项目名称")
	}
	id, err := s.insert("INSERT INTO ai_campaigns(team_id,name,created_by) VALUES (?,?,?)", space, name, s.uid)
	if err != nil {
		return nil, err
	}
	return object{"id": pubid.Of(id)}, s.event(0, "campaign.created", name, id)
}

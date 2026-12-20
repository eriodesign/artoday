package handlers

import (
	"database/sql"
	"net/http"
	"strings"

	"creator-backend/internal/collab"
	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
)

// Only accepted roles in the selected workspace qualify.
func (a *App) workspaceScope(w http.ResponseWriter, r *http.Request) (*int64, int64, bool) {
	uid := httpx.UserID(r)
	raw := r.Header.Get("X-Workspace-ID")
	if raw == "" {
		team, ok := a.homeWorkspace(w, r)
		return team, uid, ok
	}
	id, ok := pubid.Parse(raw)
	var owner int64
	if !ok || a.DB.QueryRowContext(r.Context(), `SELECT t.owner_id FROM ai_teams t LEFT JOIN ai_team_members m ON m.team_id=t.id AND m.user_id=?
 LEFT JOIN ai_enterprise_accounts e ON e.user_id=m.user_id AND e.enterprise_id <=> t.enterprise_id AND e.removed_at IS NULL
 WHERE t.id=? AND (t.owner_id=? OR (e.user_id IS NOT NULL AND m.role IN ('editor','viewer') AND (e.role<>'manager' OR `+collab.NotManagerHome+`)))`, uid, id, uid).Scan(&owner) != nil {
		httpx.Error(w, "工作空间不存在或无权访问", 404)
		return nil, 0, false
	}
	return &id, owner, true
}

const membership = ` FROM ai_projects p JOIN ai_teams t ON t.id=p.team_id AND t.owner_id=p.user_id
 JOIN ai_team_members m ON m.team_id=t.id JOIN ai_enterprise_accounts e ON e.user_id=m.user_id AND e.enterprise_id <=> t.enterprise_id AND e.removed_at IS NULL WHERE p.id=? AND p.deleted_at IS NULL AND m.user_id=? AND m.role IN ('editor','viewer') AND (e.role<>'manager' OR ` + collab.NotManagerHome + `)`

func (a *App) projectMember(r *http.Request, pid, uid int64) (int64, string) {
	var owner int64
	var role string
	if a.DB.QueryRowContext(r.Context(), "SELECT t.owner_id,m.role"+membership, pid, uid).Scan(&owner, &role) == nil {
		return owner, role
	}
	// Bound historical company canvases stay in their author's original
	// project list. A manager receives read access, never edit/delete rights.
	if a.DB.QueryRowContext(r.Context(), `SELECT p.user_id FROM ai_projects p
        JOIN ai_member_libraries l ON l.user_id=p.user_id AND p.id<=l.project_through
        JOIN ai_enterprise_accounts a ON a.home_team_id=l.home_team_id AND a.user_id=l.user_id AND a.enterprise_id=l.enterprise_id
        JOIN ai_enterprise_accounts m ON m.enterprise_id=l.enterprise_id AND m.user_id=? AND m.role='manager' AND m.removed_at IS NULL
        WHERE p.id=? AND p.team_id IS NULL AND p.deleted_at IS NULL AND a.role<>'manager' AND a.removed_at IS NULL`, uid, pid).Scan(&owner) == nil {
		return owner, "viewer"
	}
	return 0, ""
}

func (a *App) teamAccount(w http.ResponseWriter, r *http.Request) (bool, bool) {
	var role string
	if a.DB.QueryRowContext(r.Context(), "SELECT role FROM ai_enterprise_accounts WHERE user_id=? AND removed_at IS NULL ORDER BY enterprise_id LIMIT 1", httpx.UserID(r)).Scan(&role) != nil {
		httpx.Error(w, "仅企业账号可使用团队功能", 403)
		return false, false
	}
	return role == "manager", true
}
func (a *App) Team(w http.ResponseWriter, r *http.Request) {
	manager, allowed := a.teamAccount(w, r)
	if !allowed {
		return
	}
	uid := httpx.UserID(r)
	team, owner, ok := a.workspaceScope(w, r)
	if !ok {
		return
	}
	rows, err := a.DB.QueryContext(r.Context(), `SELECT m.id,t.name,m.role,COALESCE(u.name,''),IF(u.id=t.owner_id,u.email,'')
 FROM ai_team_members m JOIN ai_teams t ON t.id=m.team_id JOIN users u ON u.id=COALESCE(m.invited_by,t.owner_id) WHERE m.user_id=? AND m.role IN ('pending_viewer','pending_editor') ORDER BY m.id DESC`, uid)
	if err != nil {
		httpx.Error(w, "无法读取邀请", 500)
		return
	}
	defer rows.Close()
	inbox := []map[string]any{}
	for rows.Next() {
		var id int64
		var teamName, role, name, email string
		if rows.Scan(&id, &teamName, &role, &name, &email) != nil {
			httpx.Error(w, "无法读取邀请", 500)
			return
		}
		inbox = append(inbox, map[string]any{"id": pubid.Of(id), "space": teamName, "role": strings.TrimPrefix(role, "pending_"), "name": name, "email": email})
	}
	if rows.Err() != nil {
		httpx.Error(w, "无法读取邀请", 500)
		return
	}
	members := []map[string]any{}
	admin := uid == owner || manager
	canInvite := team != nil && admin
	rows, err = a.DB.QueryContext(r.Context(), `SELECT roster.id,u.id,COALESCE(u.name,''),u.email,roster.role,roster.manager_id,roster.can_invite,roster.invited_by,roster.managed FROM
 (SELECT 0 AS id,? AS user_id,'owner' AS role,NULL AS manager_id,1 AS can_invite,NULL AS invited_by,0 AS managed
 UNION ALL SELECT m.id,m.user_id,m.role,m.manager_id,m.can_invite,m.invited_by,m.enterprise_managed FROM ai_team_members m
 WHERE m.team_id=? AND m.user_id<>? AND (m.role IN ('viewer','editor') OR ? OR m.invited_by=?)) roster
 JOIN users u ON u.id=roster.user_id ORDER BY roster.id`, owner, team, owner, admin, uid)
	if err != nil {
		httpx.Error(w, "无法读取成员", 500)
		return
	}
	defer rows.Close()
	for rows.Next() {
		var id, user int64
		var name, email, role string
		var manager, inviter sql.NullInt64
		var grant, managed bool
		if rows.Scan(&id, &user, &name, &email, &role, &manager, &grant, &inviter, &managed) != nil {
			httpx.Error(w, "无法读取成员", 500)
			return
		}
		pending := strings.HasPrefix(role, "pending_")
		if !admin && uid != user && !pending {
			email = ""
		}
		if team != nil && uid == user && !admin {
			canInvite = grant
		}
		member := map[string]any{"id": pubid.Of(id), "user_id": pubid.Of(user), "name": name, "email": email, "managed": managed, "self": user == uid, "pending": pending,
			"role": strings.TrimPrefix(role, "pending_"), "manager_id": pubid.OfNull(manager), "invited_by": pubid.OfNull(inviter)}
		if admin || uid == user {
			member["can_invite"] = grant
		}
		members = append(members, member)
	}
	if rows.Err() != nil {
		httpx.Error(w, "无法读取成员", 500)
		return
	}
	httpx.OK(w, map[string]any{"members": members, "inbox": inbox, "owner": admin, "can_invite": canInvite})
}

func (a *App) ChangeTeam(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.teamAccount(w, r); !ok {
		return
	}
	var in struct {
		Action, ID, Email, Role string
		Manager                 *pubid.ID `json:"manager_id"`
		Invite                  *bool     `json:"can_invite"`
	}
	if httpx.ReadJSON(r, &in) != nil {
		httpx.Error(w, "invalid_json", 400)
		return
	}
	id, valid := pubid.Parse(in.ID)
	if (!valid && in.Action != "invite") || ((in.Action == "invite" || in.Action == "role") && in.Role != "viewer" && in.Role != "editor") {
		httpx.Error(w, "无效的成员或角色", 400)
		return
	}
	var res sql.Result
	var err error
	service := a.WorkService()
	switch in.Action {
	case "accept", "decline", "invite", "revoke":
		res, err = service.Invitation(r, in.Action, id, in.Email, in.Role)
	case "leave", "role", "remove":
		res, err = service.ChangeMember(r, id, in.Action, in.Role)
	case "organization":
		if err = service.SetOrganization(r, id, in.Manager, in.Invite); err != nil {
			collab.WriteError(w, err)
			return
		}
		httpx.OK(w, map[string]bool{"ok": true})
		return
	default:
		httpx.Error(w, "无效操作", 400)
		return
	}
	if err != nil {
		httpx.Error(w, "操作失败，请检查是否已邀请该账号", 409)
		return
	}
	if n, _ := res.RowsAffected(); n != 1 {
		httpx.Error(w, "请检查注册邮箱、操作权限或邀请状态", 409)
		return
	}
	httpx.OK(w, map[string]bool{"ok": true})
}

package handlers

import (
	"database/sql"
	"net/http"
	"strings"
	"unicode/utf8"

	"creator-backend/internal/collab"
	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
)

type workspaceInput struct {
	Name        string `json:"name"`
	Description string `json:"description"`
}

func readWorkspace(w http.ResponseWriter, r *http.Request) (workspaceInput, bool) {
	var input workspaceInput
	if httpx.ReadJSON(r, &input) != nil {
		httpx.Error(w, "invalid_json", http.StatusBadRequest)
		return input, false
	}
	input.Name = strings.TrimSpace(input.Name)
	input.Description = strings.TrimSpace(input.Description)
	if input.Name == "" || utf8.RuneCountInString(input.Name) > 40 || utf8.RuneCountInString(input.Description) > 300 {
		httpx.Error(w, "空间名称须为 1 至 40 字，简介最多 300 字", http.StatusUnprocessableEntity)
		return input, false
	}
	return input, true
}

// A named personal workspace from an older installation remains usable by
// its owner. Only enterprise accounts can enter the collaboration service.
func (a *App) ListWorkspaces(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	// Pre-resolve candidate team IDs via indexed owner/member lookups instead of
	// a cross-table OR full scan, and short-circuit immediately for solo accounts.
	scopeRows, err := a.DB.QueryContext(r.Context(), `
		SELECT id FROM ai_teams WHERE owner_id=?
		UNION
		SELECT team_id FROM ai_team_members WHERE user_id=? AND role IN ('editor','viewer')`, uid, uid)
	if err != nil {
		bmFail(w)
		return
	}
	var candidateIDs []any
	var ph []string
	for scopeRows.Next() {
		var tid int64
		if scopeRows.Scan(&tid) == nil {
			candidateIDs = append(candidateIDs, tid)
			ph = append(ph, "?")
		}
	}
	scopeRows.Close()
	if scopeRows.Err() != nil {
		bmFail(w)
		return
	}
	if len(candidateIDs) == 0 {
		httpx.OK(w, []map[string]any{})
		return
	}
	qArgs := make([]any, 0, len(candidateIDs)+4)
	qArgs = append(qArgs, uid, uid)
	qArgs = append(qArgs, candidateIDs...)
	qArgs = append(qArgs, uid, uid)
	rows, err := a.DB.QueryContext(r.Context(), `SELECT t.id,t.name,t.description,t.enterprise_id,COALESCE(c.name,''),COALESCE(c.shared_team_id=t.id,0),IF(t.owner_id=?,'owner',MAX(m.role)),t.owner_id,COALESCE(MAX(e.role='manager'),0),
        e.user_id IS NOT NULL AND (t.enterprise_id IS NOT NULL OR COUNT(CASE WHEN m.role IN ('editor','viewer') THEN 1 END)>0),
        COUNT(CASE WHEN m.role IN ('pending_editor','pending_viewer') THEN 1 END)>0,
        EXISTS (SELECT 1 FROM ai_team_groups g WHERE g.team_id=c.shared_team_id AND g.workspace_id=t.id)
        FROM ai_teams t
        LEFT JOIN ai_enterprises c ON c.id=t.enterprise_id
        LEFT JOIN ai_enterprise_accounts e ON e.user_id=? AND e.removed_at IS NULL AND e.enterprise_id <=> t.enterprise_id
        LEFT JOIN ai_team_members m ON m.team_id=t.id
        WHERE t.id IN (`+strings.Join(ph, ",")+`) AND (t.owner_id=? OR (e.user_id IS NOT NULL AND m.user_id=? AND m.role IN ('editor','viewer')))
        GROUP BY t.id,t.name,t.description,t.owner_id,t.enterprise_id,c.name,c.shared_team_id,e.user_id ORDER BY t.id`, qArgs...)
	if err != nil {
		bmFail(w)
		return
	}
	defer rows.Close()
	list := []map[string]any{}
	visible := map[int64]map[string]any{}
	viewerManager := map[int64]bool{}
	ids := []any{}
	for rows.Next() {
		var role, name, description string
		var id, owner int64
		var shared, pending, common, group, manager bool
		var company sql.NullInt64
		var enterprise string
		if rows.Scan(&id, &name, &description, &company, &enterprise, &common, &role, &owner, &manager, &shared, &pending, &group) != nil {
			bmFail(w)
			return
		}
		list = append(list, map[string]any{"group_space": group, "member_home": false, "role": role, "id": pubid.Of(id), "name": name, "description": description, "owner_id": pubid.Of(owner), "enterprise_id": pubid.OfNull(company), "enterprise_name": enterprise, "common": common,
			"collaboration": shared && collab.Enabled(a.Cfg, id), "pending_invites": pending && owner == uid})
		if company.Valid && shared {
			visible[id] = list[len(list)-1]
			viewerManager[id] = manager
			ids = append(ids, id)
		}
	}
	if rows.Err() != nil {
		bmFail(w)
		return
	}
	if len(ids) > 0 {
		// Use the active home assignment, never an inferred name or the owner
		// of a space that was handed off when somebody left.
		homes, err := a.DB.QueryContext(r.Context(), `SELECT a.home_team_id, g.workspace_id, a.role, a.user_id
            FROM ai_enterprise_accounts a JOIN ai_enterprises c ON c.id=a.enterprise_id
            LEFT JOIN ai_team_group_members gm ON gm.team_id=c.shared_team_id AND gm.user_id=a.user_id AND gm.is_primary=1
            LEFT JOIN ai_team_groups g ON g.team_id=gm.team_id AND g.id=gm.group_id
            WHERE a.removed_at IS NULL AND a.home_team_id IN (`+strings.TrimSuffix(strings.Repeat("?,", len(ids)), ",")+")", ids...)
		if err != nil {
			bmFail(w)
			return
		}
		defer homes.Close()
		for homes.Next() {
			var id int64
			var parent sql.NullInt64
			var kind string
			var owner int64
			if homes.Scan(&id, &parent, &kind, &owner) != nil {
				bmFail(w)
				return
			}
			home := visible[id]
			home["member_home"] = true
			if viewerManager[id] && kind == "manager" && owner != uid {
				home["excluded"] = true
				continue
			}
			home["member_library"] = kind != "manager" && (owner == uid || viewerManager[id])
			// A child invitation alone must not disclose the parent space.
			if group := visible[parent.Int64]; parent.Valid && group != nil && group["group_space"] == true && group["enterprise_id"] == home["enterprise_id"] {
				home["parent_space_id"] = pubid.Of(parent.Int64)
			}
		}
		if homes.Err() != nil {
			bmFail(w)
			return
		}
	}
	shown := list[:0]
	for _, item := range list {
		if item["excluded"] != true {
			shown = append(shown, item)
		}
	}
	httpx.OK(w, shown)
}

func (a *App) CreateWorkspace(w http.ResponseWriter, r *http.Request) {
	input, ok := readWorkspace(w, r)
	if !ok {
		return
	}
	ctx, uid := r.Context(), httpx.UserID(r)
	tx, err := a.DB.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelReadCommitted})
	if err != nil {
		bmFail(w)
		return
	}
	defer tx.Rollback()
	var company int64
	var companyName string
	space := pubid.FromAny(r.Header.Get("X-Workspace-ID"))
	if tx.QueryRowContext(ctx, `SELECT e.id,e.name FROM ai_enterprises e JOIN ai_enterprise_accounts m ON m.enterprise_id=e.id
        WHERE m.user_id=? AND m.removed_at IS NULL AND (?=0 OR EXISTS(SELECT 1 FROM ai_teams WHERE id=? AND enterprise_id=e.id)) ORDER BY e.id LIMIT 1 FOR UPDATE`, uid, space, space).Scan(&company, &companyName) != nil {
		httpx.Error(w, "仅企业账号可新建协作空间", 403)
		return
	}
	id, err := newEnterpriseWorkspace(ctx, tx, company, uid, input)
	if err != nil || tx.Commit() != nil {
		bmFail(w)
		return
	}
	httpx.OK(w, map[string]any{"role": "owner", "id": pubid.Of(id), "enterprise_id": pubid.Of(company), "enterprise_name": companyName, "owner_id": pubid.Of(uid), "name": input.Name, "description": input.Description,
		"collaboration": collab.Enabled(a.Cfg, id)}, 201)
}

func (a *App) UpdateWorkspace(w http.ResponseWriter, r *http.Request) {
	id, owner, ok := a.managedWorkspace(w, r, r.PathValue("id"))
	if !ok || id == nil {
		return
	}
	input, ok := readWorkspace(w, r)
	if !ok {
		return
	}
	_, err := a.DB.ExecContext(r.Context(), "UPDATE ai_teams SET name = ?, description = ? WHERE id = ? AND owner_id = ?", input.Name, input.Description, id, owner)
	if err != nil {
		httpx.Error(w, "update_workspace_failed", http.StatusInternalServerError)
		return
	}
	var shared bool
	if err := a.DB.QueryRowContext(r.Context(), `SELECT t.enterprise_id IS NOT NULL OR EXISTS(SELECT 1 FROM ai_team_members WHERE team_id=t.id AND role IN ('editor','viewer')) FROM ai_teams t WHERE t.id=?`, *id).Scan(&shared); err != nil {
		httpx.Error(w, "query_failed", http.StatusInternalServerError)
		return
	}
	role := "owner"
	if owner != httpx.UserID(r) {
		role = "editor"
	}
	httpx.OK(w, map[string]any{"id": pubid.Of(*id), "role": role, "collaboration": shared && collab.Enabled(a.Cfg, *id), "name": input.Name, "description": input.Description})
}

// A missing header must never create an invisible project for a managed login.
func (a *App) homeWorkspace(w http.ResponseWriter, r *http.Request) (*int64, bool) {
	var home sql.NullInt64
	err := a.DB.QueryRowContext(r.Context(), "SELECT home_team_id FROM ai_enterprise_accounts WHERE user_id=? AND removed_at IS NULL ORDER BY enterprise_id LIMIT 1", httpx.UserID(r)).Scan(&home)
	if err != nil && err != sql.ErrNoRows {
		httpx.Error(w, "query_failed", 500)
		return nil, false
	}
	if home.Valid {
		return &home.Int64, true
	}
	return nil, true
}

// Management of project metadata is distinct from running jobs. The returned
// owner is only used for workspace-scoped rows, never billing or credentials.
func (a *App) managedWorkspace(w http.ResponseWriter, r *http.Request, raw string) (*int64, int64, bool) {
	uid := httpx.UserID(r)
	if raw == "" {
		id, ok := a.homeWorkspace(w, r)
		return id, uid, ok
	}
	id, ok := pubid.Parse(raw)
	var owner int64
	if !ok || a.DB.QueryRowContext(r.Context(), `SELECT t.owner_id FROM ai_teams t
        LEFT JOIN ai_enterprise_accounts m ON m.enterprise_id=t.enterprise_id AND m.user_id=? AND m.role='manager' AND m.removed_at IS NULL
        WHERE t.id=? AND (t.owner_id=? OR (m.user_id IS NOT NULL AND `+collab.NotManagerHome+`))`, uid, id, uid).Scan(&owner) != nil {
		httpx.Error(w, "工作空间不存在或无权访问", 404)
		return nil, 0, false
	}
	return &id, owner, true
}

func (a *App) projectAdministrator(r *http.Request, id int64) int64 {
	uid := httpx.UserID(r)
	var owner int64
	err := a.DB.QueryRowContext(r.Context(), `SELECT p.user_id FROM ai_projects p JOIN ai_teams t ON t.id=p.team_id AND t.owner_id=p.user_id
        JOIN ai_enterprise_accounts m ON m.enterprise_id=t.enterprise_id AND m.user_id=? AND m.role='manager' AND m.removed_at IS NULL
        WHERE p.id=? AND (t.owner_id=m.user_id OR `+collab.NotManagerHome+`)`, uid, id).Scan(&owner)
	if err == nil {
		return owner
	}
	return uid
}

func (a *App) managesEnterpriseSpace(r *http.Request, team int64) bool {
	var one int
	return a.DB.QueryRowContext(r.Context(), `SELECT 1 FROM ai_teams t JOIN ai_enterprise_accounts m ON m.enterprise_id=t.enterprise_id
        WHERE t.id=? AND m.user_id=? AND m.role='manager' AND m.removed_at IS NULL AND (t.owner_id=m.user_id OR `+collab.NotManagerHome+`)`, team, httpx.UserID(r)).Scan(&one) == nil
}

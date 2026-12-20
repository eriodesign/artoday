package handlers

import (
	"database/sql"
	"net/http"
	"strings"

	"creator-backend/internal/db"
	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
)

func (a *App) ListProjects(w http.ResponseWriter, r *http.Request) {
	var teamID *int64
	uid := httpx.UserID(r)
	if r.URL.Query().Get("personal") != "1" {
		var ok bool
		teamID, uid, ok = a.workspaceScope(w, r)
		if !ok {
			return
		}
	}
	state := "IS NULL"
	if r.URL.Query().Get("scope") == "trash" {
		if uid != httpx.UserID(r) && !a.managesEnterpriseSpace(r, *teamID) {
			httpx.OK(w, []any{})
			return
		}
		state = "IS NOT NULL"
	}
	rows, err := a.DB.QueryContext(r.Context(),
		`SELECT p.id, p.user_id, p.name, p.description, p.cover_asset_id, COALESCE(NULLIF(p.cover_url, ''), a.url), p.created_at, p.updated_at, p.folder_id
		 FROM ai_projects p
		 LEFT JOIN ai_assets a ON a.id = p.cover_asset_id
		 WHERE p.user_id = ? AND p.team_id <=> ? AND p.deleted_at `+state+`
		 ORDER BY p.updated_at DESC, p.id DESC`, uid, teamID)
	if err != nil {
		httpx.Error(w, "query_failed", http.StatusInternalServerError)
		return
	}
	defer rows.Close()

	list := []map[string]any{}
	for rows.Next() {
		var id, userID int64
		var name, createdAt, updatedAt string
		var desc, coverURL sql.NullString
		var coverID, folderID sql.NullInt64
		if err := rows.Scan(&id, &userID, &name, &desc, &coverID, &coverURL, &createdAt, &updatedAt, &folderID); err != nil {
			continue
		}
		list = append(list, map[string]any{
			"id":             pubid.Of(id),
			"user_id":        pubid.Of(userID),
			"name":           name,
			"description":    db.NullStr(desc),
			"cover_asset_id": pubid.OfNull(coverID),
			"folder_id":      pubid.OfNull(folderID),
			"cover_url":      db.NullStr(coverURL),
			"created_at":     createdAt,
			"updated_at":     updatedAt,
		})
	}
	httpx.OK(w, list)
}

func (a *App) CreateProject(w http.ResponseWriter, r *http.Request) {
	teamID, uid, ok := a.managedWorkspace(w, r, r.Header.Get("X-Workspace-ID"))
	if !ok {
		return
	}
	var body struct {
		Name        string    `json:"name"`
		Description string    `json:"description"`
		FolderID    *pubid.ID `json:"folder_id"`
		Width       int       `json:"width"`
		Height      int       `json:"height"`
	}
	if err := httpx.ReadJSON(r, &body); err != nil {
		httpx.Error(w, "invalid_json", http.StatusBadRequest)
		return
	}
	name := strings.TrimSpace(body.Name)
	if name == "" {
		name = "未命名项目"
	}
	width := body.Width
	if width <= 0 {
		width = 1080
	}
	height := body.Height
	if height <= 0 {
		height = 1080
	}

	var folder any
	if body.FolderID != nil {
		folder = body.FolderID.Int64()
	}
	res, err := a.DB.ExecContext(r.Context(),
		`INSERT INTO ai_projects (user_id, team_id, name, description, folder_id)
  SELECT ?,?,?,?,? FROM DUAL WHERE ? IS NULL OR EXISTS (
    SELECT 1 FROM ai_project_folders WHERE id=? AND user_id=? AND team_id <=> ?)`,
		uid, teamID, name, body.Description, folder, folder, folder, uid, teamID,
	)
	if err != nil {
		httpx.Error(w, "create_project_failed", http.StatusInternalServerError)
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		httpx.Error(w, "文件夹不存在", 404)
		return
	}
	pid, _ := res.LastInsertId()

	// Seed default canvas & workflow
	_, _ = a.DB.ExecContext(r.Context(),
		`INSERT INTO ai_canvases (project_id, name, width, height, canvas_json) VALUES (?, 'Main', ?, ?, '{}')`,
		pid, width, height,
	)
	_, _ = a.DB.ExecContext(r.Context(),
		`INSERT INTO ai_workflows (project_id, name) VALUES (?, ?)`,
		pid, name+" Workflow",
	)

	proj := a.loadProject(r, pid, uid)
	httpx.OK(w, proj, http.StatusCreated)
}

func (a *App) GetProject(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	id := httpx.PathInt64(r, "id")
	proj := a.loadProject(r, id, uid)
	if proj == nil {
		if owner, role := a.projectMember(r, id, uid); role != "" {
			proj = a.loadProject(r, id, owner)
			if proj != nil {
				proj["team_role"] = role
			}
		}
	}
	if proj == nil {
		httpx.Error(w, "project_not_found", http.StatusNotFound)
		return
	}
	httpx.OK(w, proj)
}

func (a *App) UpdateProject(w http.ResponseWriter, r *http.Request) {
	id := httpx.PathInt64(r, "id")
	uid := a.projectAdministrator(r, id)
	if a.loadProject(r, id, uid) == nil {
		httpx.Error(w, "project_not_found", http.StatusNotFound)
		return
	}
	body := httpx.ReadJSONMap(r)
	if name, ok := body["name"].(string); ok && strings.TrimSpace(name) != "" {
		_, _ = a.DB.ExecContext(r.Context(), "UPDATE ai_projects SET name = ? WHERE id = ? AND user_id = ?", strings.TrimSpace(name), id, uid)
	}
	if desc, ok := body["description"].(string); ok {
		_, _ = a.DB.ExecContext(r.Context(), "UPDATE ai_projects SET description = ? WHERE id = ? AND user_id = ?", desc, id, uid)
	}
	if raw, ok := body["cover_asset_id"]; ok && raw != nil {
		if cid := pubid.FromAny(raw); cid > 0 {
			_, _ = a.DB.ExecContext(r.Context(), "UPDATE ai_projects SET cover_asset_id = ? WHERE id = ? AND user_id = ?", cid, id, uid)
		}
	}
	if cover, ok := body["cover_url"].(string); ok {
		cover = strings.TrimSpace(cover)
		if len(cover) > 1024 || strings.HasPrefix(cover, "data:") {
			httpx.Error(w, "invalid_cover_url", http.StatusUnprocessableEntity)
			return
		}
		_, _ = a.DB.ExecContext(r.Context(), "UPDATE ai_projects SET cover_url = ? WHERE id = ? AND user_id = ?", nullEmpty(cover), id, uid)
	}
	httpx.OK(w, a.loadProject(r, id, uid))
}

func (a *App) DeleteProject(w http.ResponseWriter, r *http.Request) {
	id := httpx.PathInt64(r, "id")
	uid := a.projectAdministrator(r, id)
	res, err := a.DB.ExecContext(r.Context(),
		"UPDATE ai_projects SET deleted_at = ? WHERE id = ? AND user_id = ? AND deleted_at IS NULL",
		db.NowSQL(), id, uid,
	)
	if err != nil {
		httpx.Error(w, "delete_failed", http.StatusInternalServerError)
		return
	}
	aff, _ := res.RowsAffected()
	if aff == 0 {
		httpx.Error(w, "project_not_found", http.StatusNotFound)
		return
	}
	httpx.OK(w, map[string]any{"id": pubid.Of(id), "deleted": true})
}

func (a *App) DuplicateProject(w http.ResponseWriter, r *http.Request) {
	id := httpx.PathInt64(r, "id")
	uid := a.projectAdministrator(r, id)
	orig := a.loadProject(r, id, uid)
	if orig == nil {
		httpx.Error(w, "project_not_found", http.StatusNotFound)
		return
	}

	newName := orig["name"].(string) + " (副本)"
	desc, _ := orig["description"].(string)
	var coverAsset any
	if cid := pubid.FromAny(orig["cover_asset_id"]); cid > 0 {
		coverAsset = cid
	}
	res, err := a.DB.ExecContext(r.Context(),
		"INSERT INTO ai_projects (user_id, team_id, name, description, cover_asset_id, cover_url, folder_id) SELECT user_id, team_id, ?, ?, ?, cover_url, folder_id FROM ai_projects WHERE id = ? AND user_id = ?",
		newName, desc, coverAsset, id, uid,
	)
	if err != nil {
		httpx.Error(w, "duplicate_failed", http.StatusInternalServerError)
		return
	}
	newPID, _ := res.LastInsertId()

	// Copy canvases
	crows, err := a.DB.QueryContext(r.Context(), "SELECT name, canvas_json, width, height FROM ai_canvases WHERE project_id = ?", id)
	if err == nil {
		defer crows.Close()
		for crows.Next() {
			var cn string
			var cj sql.NullString
			var cw, ch int
			if crows.Scan(&cn, &cj, &cw, &ch) == nil {
				_, _ = a.DB.ExecContext(r.Context(),
					"INSERT INTO ai_canvases (project_id, name, canvas_json, width, height) VALUES (?, ?, ?, ?, ?)",
					newPID, cn, cj.String, cw, ch,
				)
			}
		}
	}

	// Copy workflow + nodes + edges
	var oldWFID int64
	var wfName string
	if err := a.DB.QueryRowContext(r.Context(), "SELECT id, name FROM ai_workflows WHERE project_id = ? ORDER BY id ASC LIMIT 1", id).Scan(&oldWFID, &wfName); err == nil {
		wres, err := a.DB.ExecContext(r.Context(), "INSERT INTO ai_workflows (project_id, name) VALUES (?, ?)", newPID, wfName)
		if err == nil {
			newWFID, _ := wres.LastInsertId()
			_, _ = a.DB.ExecContext(r.Context(),
				`INSERT INTO ai_workflow_nodes (workflow_id, node_key, type, position_x, position_y, config_json)
				 SELECT ?, node_key, type, position_x, position_y, config_json FROM ai_workflow_nodes WHERE workflow_id = ?`,
				newWFID, oldWFID,
			)
			_, _ = a.DB.ExecContext(r.Context(),
				`INSERT INTO ai_workflow_edges (workflow_id, source_node_key, target_node_key, source_handle, target_handle)
				 SELECT ?, source_node_key, target_node_key, source_handle, target_handle FROM ai_workflow_edges WHERE workflow_id = ?`,
				newWFID, oldWFID,
			)
		}
	}

	httpx.OK(w, a.loadProject(r, newPID, uid), http.StatusCreated)
}

func (a *App) loadProject(r *http.Request, id, uid int64) map[string]any {
	var pid, userID int64
	var name, createdAt, updatedAt string
	var desc, coverURL sql.NullString
	var coverID, folderID sql.NullInt64
	err := a.DB.QueryRowContext(r.Context(),
		`SELECT p.id, p.user_id, p.name, p.description, p.cover_asset_id, COALESCE(NULLIF(p.cover_url, ''), a.url), p.created_at, p.updated_at, p.folder_id
		 FROM ai_projects p
		 LEFT JOIN ai_assets a ON a.id = p.cover_asset_id
		 WHERE p.id = ? AND p.user_id = ? AND p.deleted_at IS NULL`, id, uid,
	).Scan(&pid, &userID, &name, &desc, &coverID, &coverURL, &createdAt, &updatedAt, &folderID)
	if err != nil {
		return nil
	}
	return map[string]any{
		"id":             pubid.Of(pid),
		"user_id":        pubid.Of(userID),
		"name":           name,
		"description":    db.NullStr(desc),
		"cover_asset_id": pubid.OfNull(coverID),
		"folder_id":      pubid.OfNull(folderID),
		"cover_url":      db.NullStr(coverURL),
		"created_at":     createdAt,
		"updated_at":     updatedAt,
	}
}

func (a *App) ownsProject(r *http.Request, projectID, uid int64) bool {
	var id int64
	err := a.DB.QueryRowContext(r.Context(),
		"SELECT id FROM ai_projects WHERE id = ? AND user_id = ? AND deleted_at IS NULL",
		projectID, uid,
	).Scan(&id)
	return err == nil && id > 0
}

func (a *App) RestoreProject(w http.ResponseWriter, r *http.Request) {
	id := httpx.PathInt64(r, "id")
	uid := a.projectAdministrator(r, id)
	result, err := a.DB.ExecContext(r.Context(),
		"UPDATE ai_projects SET deleted_at = NULL, updated_at = ? WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL",
		db.NowSQL(), id, uid)
	if err != nil {
		httpx.Error(w, "restore_failed", http.StatusInternalServerError)
		return
	}
	if n, _ := result.RowsAffected(); n == 0 {
		httpx.Error(w, "project_not_found", http.StatusNotFound)
		return
	}
	httpx.OK(w, map[string]any{"id": pubid.Of(id), "restored": true})
}

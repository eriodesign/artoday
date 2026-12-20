package handlers

import (
	"net/http"
	"strings"
	"unicode/utf8"

	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
)

func (a *App) ProjectFolders(w http.ResponseWriter, r *http.Request) {
	team, uid, ok := a.workspaceScope(w, r)
	if ok && uid != httpx.UserID(r) && r.Method != http.MethodGet && !a.managesEnterpriseSpace(r, *team) {
		httpx.Error(w, "仅空间所有者或企业经理可管理文件夹", 403)
		return
	}
	if !ok {
		return
	}
	ctx := r.Context()
	const scope = " user_id=? AND team_id <=> ?"
	if r.Method == http.MethodGet {
		rows, err := a.DB.QueryContext(ctx, "SELECT id,name,created_at,updated_at FROM ai_project_folders WHERE"+scope+" ORDER BY updated_at DESC,id DESC", uid, team)
		if err != nil {
			httpx.Error(w, "无法读取文件夹", 500)
			return
		}
		defer rows.Close()
		list := []map[string]any{}
		for rows.Next() {
			var id int64
			var name, created, updated string
			if rows.Scan(&id, &name, &created, &updated) != nil {
				httpx.Error(w, "无法读取文件夹", 500)
				return
			}
			list = append(list, map[string]any{"id": pubid.Of(id), "name": name, "created_at": created, "updated_at": updated})
		}
		if rows.Err() != nil {
			httpx.Error(w, "无法读取文件夹", 500)
			return
		}
		httpx.OK(w, list)
		return
	}
	id := httpx.PathInt64(r, "id")
	if r.Method == http.MethodDelete {
		// ON DELETE SET NULL keeps projects (including trashed projects) in their workspace.
		res, err := a.DB.ExecContext(ctx, "DELETE FROM ai_project_folders WHERE id=? AND"+scope, id, uid, team)
		if err != nil {
			httpx.Error(w, "删除文件夹失败", 500)
			return
		}
		if n, _ := res.RowsAffected(); n == 0 {
			httpx.Error(w, "文件夹不存在", 404)
			return
		}
		httpx.OK(w, map[string]any{"id": pubid.Of(id), "deleted": true})
		return
	}
	var body struct {
		Name string `json:"name"`
	}
	if httpx.ReadJSON(r, &body) != nil {
		httpx.Error(w, "参数无效", 400)
		return
	}
	name := strings.TrimSpace(body.Name)
	if name == "" || utf8.RuneCountInString(name) > 80 {
		httpx.Error(w, "文件夹名称应为 1 至 80 个字符", 422)
		return
	}
	if r.Method == http.MethodPost {
		res, err := a.DB.ExecContext(ctx, "INSERT INTO ai_project_folders (user_id,team_id,name) VALUES (?,?,?)", uid, team, name)
		if err != nil {
			httpx.Error(w, "新建文件夹失败", 500)
			return
		}
		id, _ = res.LastInsertId()
	} else {
		if _, err := a.DB.ExecContext(ctx, "UPDATE ai_project_folders SET name=? WHERE id=? AND"+scope, name, id, uid, team); err != nil {
			httpx.Error(w, "重命名失败", 500)
			return
		}
	}
	var created, updated string
	if a.DB.QueryRowContext(ctx, "SELECT created_at,updated_at FROM ai_project_folders WHERE id=? AND"+scope, id, uid, team).Scan(&created, &updated) != nil {
		httpx.Error(w, "文件夹不存在", 404)
		return
	}
	status := http.StatusOK
	if r.Method == http.MethodPost {
		status = http.StatusCreated
	}
	httpx.OK(w, map[string]any{"id": pubid.Of(id), "name": name, "created_at": created, "updated_at": updated}, status)
}

func (a *App) MoveProject(w http.ResponseWriter, r *http.Request) {
	id := httpx.PathInt64(r, "id")
	team, uid, ok := a.managedWorkspace(w, r, r.Header.Get("X-Workspace-ID"))
	if !ok {
		return
	}
	raw, provided := httpx.ReadJSONMap(r)["folder_id"]
	if !provided || raw != nil && pubid.FromAny(raw) == 0 {
		httpx.Error(w, "请选择目标文件夹", 422)
		return
	}
	var folder any
	if raw != nil {
		folder = pubid.FromAny(raw)
	}
	// Require both sides to belong to this workspace in the update itself.
	res, err := a.DB.ExecContext(r.Context(), `UPDATE ai_projects p
 LEFT JOIN ai_project_folders f ON f.id=? AND f.user_id=p.user_id AND f.team_id <=> p.team_id
 SET p.folder_id=f.id WHERE p.id=? AND p.user_id=? AND p.team_id <=> ? AND p.deleted_at IS NULL
 AND (? IS NULL OR f.id IS NOT NULL)`, folder, id, uid, team, folder)
	if err != nil {
		httpx.Error(w, "移动项目失败", 500)
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		var found int
		if a.DB.QueryRowContext(r.Context(), `SELECT 1 FROM ai_projects WHERE id=? AND user_id=? AND team_id <=> ? AND folder_id <=> ? AND deleted_at IS NULL`, id, uid, team, folder).Scan(&found) != nil {
			httpx.Error(w, "项目或文件夹不存在", 404)
			return
		}
	}
	httpx.OK(w, a.loadProject(r, id, uid))
}

package handlers

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"

	"creator-backend/internal/db"
	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
	"creator-backend/internal/workflow"
)

func (a *App) ListTemplates(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	cat := strings.TrimSpace(r.URL.Query().Get("category"))

	list := []map[string]any{}
	for _, tpl := range workflow.BuiltinTemplates() {
		if cat != "" && tpl["category"] != cat {
			continue
		}
		list = append(list, publicBuiltinTemplate(tpl))
	}

	q := `SELECT id, category, name, description, cover_url, workflow_json, author_id, is_public, usage_count, tags_json, created_at
	      FROM ai_templates WHERE (is_public = 1 OR author_id = ?)`
	args := []any{uid}
	if cat != "" {
		q += " AND category = ?"
		args = append(args, cat)
	}
	q += " ORDER BY featured_order DESC, id DESC LIMIT 100"

	rows, err := a.DB.QueryContext(r.Context(), q, args...)
	if err != nil {
		httpx.Error(w, "加载模板列表失败，请稍后重试", http.StatusInternalServerError)
		return
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		var c, name, wj, ca string
		var desc, cover, tags sql.NullString
		var author sql.NullInt64
		var isPub, usage int
		if rows.Scan(&id, &c, &name, &desc, &cover, &wj, &author, &isPub, &usage, &tags, &ca) == nil {
			var wfObj any
			_ = json.Unmarshal([]byte(wj), &wfObj)
			list = append(list, map[string]any{
				"id": pubid.Of(id), "category": c, "name": name, "description": db.NullStr(desc),
				"cover_url": db.NullStr(cover), "workflow_json": wfObj, "author_id": pubid.OfNull(author),
				"is_public": isPub == 1, "usage_count": usage, "tags": parseNullJSON(tags), "created_at": ca,
			})
		}
	}
	httpx.OK(w, list)
}

func safeCoverURL(raw string) string {
	u := strings.TrimSpace(raw)
	if u == "" || len(u) > 1024 {
		return ""
	}
	low := strings.ToLower(u)
	if strings.HasPrefix(low, "http://") || strings.HasPrefix(low, "https://") || strings.HasPrefix(u, "/") {
		return u
	}
	return ""
}

func (a *App) CreateTemplate(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	var body map[string]any
	if err := httpx.ReadJSON(r, &body); err != nil || body == nil {
		httpx.Error(w, "请求参数格式无效", http.StatusBadRequest)
		return
	}
	name := truncateRunes(strings.TrimSpace(strAny(body["name"])), 160)
	if name == "" {
		name = "自定义模板"
	}
	cat := truncateRunes(strings.TrimSpace(strAny(body["category"])), 60)
	if cat == "" {
		cat = "general"
	}
	wjBytes, _ := json.Marshal(body["workflow_json"])
	if len(wjBytes) == 0 || string(wjBytes) == "null" {
		wjBytes = []byte(`{"nodes":[],"edges":[]}`)
	}
	// Only admins can publish site-wide templates so a user cannot inject a public board_recipe into everyone's apps.
	isPub := 0
	if b, ok := body["is_public"].(bool); ok && b && a.isNodeAdmin(r) {
		isPub = 1
	}
	tx, err := a.DB.BeginTx(r.Context(), nil)
	if err != nil {
		httpx.Error(w, "创建模板失败，请稍后重试", http.StatusInternalServerError)
		return
	}
	defer tx.Rollback()
	res, err := tx.ExecContext(r.Context(),
		`INSERT INTO ai_templates (category, name, description, cover_url, workflow_json, author_id, is_public, tags_json)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		cat, name, nullEmpty(strAny(body["description"])), nullEmpty(safeCoverURL(strAny(body["cover_url"]))),
		string(wjBytes), uid, isPub, jsonOrNil(body["tags"]),
	)
	if err != nil {
		httpx.Error(w, "创建模板失败，请稍后重试", http.StatusInternalServerError)
		return
	}
	id, _ := res.LastInsertId()
	// Start the version history here.
	if _, err := a.recordTemplateVersion(r.Context(), tx, id, uid, name, string(wjBytes), firstNonEmptyStr(strAny(body["note"]), "第一次保存")); err != nil {
		httpx.Error(w, "保存模板版本失败，请稍后重试", http.StatusInternalServerError)
		return
	}
	if err := tx.Commit(); err != nil {
		httpx.Error(w, "创建模板失败，请稍后重试", http.StatusInternalServerError)
		return
	}
	httpx.OK(w, map[string]any{"id": pubid.Of(id), "name": name, "category": cat, "version": 1}, http.StatusCreated)
}

// DeleteTemplate allows only the author to delete a stored template and removes its versions, grants and API spec. Built-ins have negative IDs and no rows.
func (a *App) DeleteTemplate(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	id := httpx.PathInt64(r, "id")
	tx, err := a.DB.BeginTx(r.Context(), nil)
	if err != nil {
		httpx.Error(w, "删除模板失败，请稍后重试", http.StatusInternalServerError)
		return
	}
	defer tx.Rollback()
	res, err := tx.ExecContext(r.Context(), "DELETE FROM ai_templates WHERE id = ? AND author_id = ?", id, uid)
	if err != nil {
		httpx.Error(w, "删除模板失败，请稍后重试", http.StatusInternalServerError)
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		httpx.Error(w, "模板不存在或无权删除", http.StatusNotFound)
		return
	}
	_, _ = tx.ExecContext(r.Context(), "DELETE FROM ai_template_versions WHERE template_id = ?", id)
	_, _ = tx.ExecContext(r.Context(), "DELETE FROM ai_template_access WHERE template_id = ?", id)
	pub := pubid.Encode(id)
	_, _ = tx.ExecContext(r.Context(), "DELETE FROM ai_app_specs WHERE user_id = ? AND app_id IN (?, ?)", uid, "tpl:"+pub, "tpl_"+pub)
	if err := tx.Commit(); err != nil {
		httpx.Error(w, "删除模板失败，请稍后重试", http.StatusInternalServerError)
		return
	}
	httpx.OK(w, map[string]any{"id": pubid.Of(id)})
}

func (a *App) GetTemplate(w http.ResponseWriter, r *http.Request) {
	if tpl := builtinTemplateByPath(r); tpl != nil {
		httpx.OK(w, publicBuiltinTemplate(tpl))
		return
	}
	id := httpx.PathInt64(r, "id")
	var c, name, wj, ca string
	var desc, cover, tags sql.NullString
	var author sql.NullInt64
	var isPub, usage int
	if err := a.DB.QueryRowContext(r.Context(),
		"SELECT category, name, description, cover_url, workflow_json, author_id, is_public, usage_count, tags_json, created_at FROM ai_templates WHERE id = ? AND (is_public = 1 OR author_id = ?)",
		id, httpx.UserID(r),
	).Scan(&c, &name, &desc, &cover, &wj, &author, &isPub, &usage, &tags, &ca); err != nil {
		httpx.Error(w, "template_not_found", http.StatusNotFound)
		return
	}
	var wfObj any
	_ = json.Unmarshal([]byte(wj), &wfObj)
	httpx.OK(w, map[string]any{
		"id": pubid.Of(id), "category": c, "name": name, "description": db.NullStr(desc),
		"cover_url": db.NullStr(cover), "workflow_json": wfObj, "author_id": pubid.OfNull(author),
		"is_public": isPub == 1, "usage_count": usage, "tags": parseNullJSON(tags), "created_at": ca,
	})
}

func (a *App) InstantiateTemplate(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	id := httpx.PathInt64(r, "id")
	body := httpx.ReadJSONMap(r)

	var tplName, tplCat string
	var wfJSON map[string]any
	found := false
	isDBTemplate := false

	if tpl := builtinTemplateByPath(r); tpl != nil {
		tplName, _ = tpl["name"].(string)
		tplCat, _ = tpl["category"].(string)
		wfJSON, _ = tpl["workflow_json"].(map[string]any)
		found = true
	}
	if !found && id > 0 {
		var wj string
		if err := a.DB.QueryRowContext(r.Context(), "SELECT category, name, workflow_json FROM ai_templates WHERE id = ? AND (is_public = 1 OR author_id = ?)", id, uid).Scan(&tplCat, &tplName, &wj); err == nil {
			_ = json.Unmarshal([]byte(wj), &wfJSON)
			found = true
			isDBTemplate = true
		}
	}
	if !found {
		httpx.Error(w, "模板不存在", http.StatusNotFound)
		return
	}
	if tplCat == "board_recipe" {
		httpx.Error(w, "应用模板不支持以旧工作流方式实例化，请直接打开应用", http.StatusUnprocessableEntity)
		return
	}

	projectID := pubid.FromAny(body["project_id"])
	if projectID <= 0 {
		teamID, owner, ok := a.managedWorkspace(w, r, r.Header.Get("X-Workspace-ID"))
		if !ok {
			return
		}
		projName := strAny(body["name"])
		if projName == "" {
			projName = tplName
		}
		res, err := a.DB.ExecContext(r.Context(), "INSERT INTO ai_projects (user_id, team_id, name, description) VALUES (?, ?, ?, ?)", owner, teamID, projName, "由模板创建")
		if err != nil {
			httpx.Error(w, "创建项目失败，请稍后重试", http.StatusInternalServerError)
			return
		}
		projectID, _ = res.LastInsertId()
		_, _ = a.DB.ExecContext(r.Context(), "INSERT INTO ai_canvases (project_id, name, canvas_json, width, height) VALUES (?, 'Main', '{}', 1080, 1080)", projectID)
	} else if !a.ownsProject(r, projectID, uid) {
		httpx.Error(w, "项目不存在或无权访问", http.StatusNotFound)
		return
	}

	// Hydrate nodes & edges from template atomically
	rawB, _ := json.Marshal(wfJSON)
	var parsed struct {
		Nodes []map[string]any `json:"nodes"`
		Edges []map[string]any `json:"edges"`
	}
	_ = json.Unmarshal(rawB, &parsed)

	tx, err := a.DB.BeginTx(r.Context(), nil)
	if err != nil {
		httpx.Error(w, "实例化模板失败，请稍后重试", http.StatusInternalServerError)
		return
	}
	defer tx.Rollback()
	var wfID int64
	if err := tx.QueryRowContext(r.Context(), "SELECT id FROM ai_workflows WHERE project_id = ? ORDER BY id ASC LIMIT 1", projectID).Scan(&wfID); err != nil {
		res, err := tx.ExecContext(r.Context(), "INSERT INTO ai_workflows (project_id, name) VALUES (?, ?)", projectID, tplName)
		if err != nil {
			httpx.Error(w, "创建工作流失败，请稍后重试", http.StatusInternalServerError)
			return
		}
		wfID, _ = res.LastInsertId()
	}
	if _, err := tx.ExecContext(r.Context(), "DELETE FROM ai_workflow_edges WHERE workflow_id = ?", wfID); err != nil {
		httpx.Error(w, "实例化模板失败，请稍后重试", http.StatusInternalServerError)
		return
	}
	if _, err := tx.ExecContext(r.Context(), "DELETE FROM ai_workflow_nodes WHERE workflow_id = ?", wfID); err != nil {
		httpx.Error(w, "实例化模板失败，请稍后重试", http.StatusInternalServerError)
		return
	}
	for _, n := range parsed.Nodes {
		cfgB, _ := json.Marshal(n["config_json"])
		if _, err := tx.ExecContext(r.Context(),
			"INSERT INTO ai_workflow_nodes (workflow_id, node_key, type, position_x, position_y, config_json) VALUES (?, ?, ?, ?, ?, ?)",
			wfID, strAny(n["node_key"]), strAny(n["type"]), intAny(n["position_x"]), intAny(n["position_y"]), string(cfgB),
		); err != nil {
			httpx.Error(w, "写入模板节点失败，请稍后重试", http.StatusInternalServerError)
			return
		}
	}
	for _, e := range parsed.Edges {
		if _, err := tx.ExecContext(r.Context(),
			"INSERT INTO ai_workflow_edges (workflow_id, source_node_key, target_node_key, source_handle, target_handle) VALUES (?, ?, ?, ?, ?)",
			wfID, strAny(e["source_node_key"]), strAny(e["target_node_key"]), nullEmpty(strAny(e["source_handle"])), nullEmpty(strAny(e["target_handle"])),
		); err != nil {
			httpx.Error(w, "写入模板连线失败，请稍后重试", http.StatusInternalServerError)
			return
		}
	}
	if isDBTemplate {
		_, _ = tx.ExecContext(r.Context(), "UPDATE ai_templates SET usage_count = usage_count + 1 WHERE id = ?", id)
	}
	if err := tx.Commit(); err != nil {
		httpx.Error(w, "实例化模板失败，请稍后重试", http.StatusInternalServerError)
		return
	}

	httpx.OK(w, map[string]any{"project_id": pubid.Of(projectID), "workflow_id": pubid.Of(wfID)}, http.StatusCreated)
}

// Built-in workflow templates are not database rows: their ids are fixed
// negative constants, sent as strings ("-101") so every template id in the
// API is a string; database templates use public ids.
func publicBuiltinTemplate(tpl map[string]any) map[string]any {
	out := make(map[string]any, len(tpl))
	for k, v := range tpl {
		out[k] = v
	}
	if n, ok := tpl["id"].(int); ok {
		out["id"] = strconv.Itoa(n)
	}
	return out
}

func builtinTemplateByPath(r *http.Request) map[string]any {
	raw := strings.TrimSpace(r.PathValue("id"))
	if !strings.HasPrefix(raw, "-") {
		return nil
	}
	for _, tpl := range workflow.BuiltinTemplates() {
		if n, ok := tpl["id"].(int); ok && strconv.Itoa(n) == raw {
			return tpl
		}
	}
	return nil
}

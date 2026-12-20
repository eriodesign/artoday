package handlers

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strings"

	"creator-backend/internal/db"
	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
)

func canvasRevision(raw string) string {
	hash := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(hash[:])
}

func (a *App) GetCanvas(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	projectID := httpx.PathInt64(r, "projectId")
	shared := !a.ownsProject(r, projectID, uid)
	if shared {
		_, role := a.projectMember(r, projectID, uid)
		if role == "" {
			httpx.Error(w, "project_not_found", 404)
			return
		}
	}
	canvasID := httpx.QueryID(r, "canvas_id")
	var row *sql.Row
	if canvasID > 0 {
		row = a.DB.QueryRowContext(r.Context(),
			"SELECT id, project_id, name, canvas_json, width, height, created_at, updated_at FROM ai_canvases WHERE id = ? AND project_id = ?",
			canvasID, projectID)
	} else {
		row = a.DB.QueryRowContext(r.Context(),
			"SELECT id, project_id, name, canvas_json, width, height, created_at, updated_at FROM ai_canvases WHERE project_id = ? ORDER BY id ASC LIMIT 1",
			projectID)
	}

	var id, pid int64
	var name, createdAt, updatedAt string
	var cj sql.NullString
	var width, height int
	if err := row.Scan(&id, &pid, &name, &cj, &width, &height, &createdAt, &updatedAt); err != nil {
		if err != sql.ErrNoRows {
			httpx.Error(w, "canvas_load_failed", http.StatusInternalServerError)
			return
		}
		if shared || canvasID > 0 {
			httpx.Error(w, "canvas_not_found", http.StatusNotFound)
			return
		}
		// Auto-create canvas if missing
		res, err2 := a.DB.ExecContext(r.Context(),
			"INSERT INTO ai_canvases (project_id, name, canvas_json, width, height) VALUES (?, 'Main', '{}', 1080, 1080)",
			projectID)
		if err2 != nil {
			httpx.Error(w, "canvas_init_failed", http.StatusInternalServerError)
			return
		}
		id, _ = res.LastInsertId()
		cj = sql.NullString{String: "{}", Valid: true}
		pid = projectID
		name = "Main"
		width, height = 1080, 1080
		createdAt = db.NowSQL()
		updatedAt = createdAt
	}

	var parsed any = map[string]any{}
	if cj.Valid && strings.TrimSpace(cj.String) != "" {
		if json.Unmarshal([]byte(cj.String), &parsed) != nil {
			httpx.Error(w, "canvas_invalid_json", http.StatusInternalServerError)
			return
		}
	}
	httpx.OK(w, map[string]any{
		"id":          pubid.Of(id),
		"project_id":  pubid.Of(pid),
		"name":        name,
		"canvas_json": parsed,
		"revision":    canvasRevision(cj.String),
		"width":       width,
		"height":      height,
		"created_at":  createdAt,
		"updated_at":  updatedAt,
	})
}

func (a *App) SaveCanvas(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	projectID := httpx.PathInt64(r, "projectId")
	shared := !a.ownsProject(r, projectID, uid)
	if shared {
		_, role := a.projectMember(r, projectID, uid)
		if role != "editor" {
			httpx.Error(w, "project_not_found", 404)
			return
		}
	}
	var body map[string]any
	if err := httpx.ReadJSON(r, &body); err != nil || len(body) == 0 {
		httpx.Error(w, "invalid_canvas_request", http.StatusBadRequest)
		return
	}
	canvasID := pubid.FromAny(body["canvas_id"])
	base, guarded := body["base_revision"]
	revision, _ := base.(string)
	if shared && !guarded {
		httpx.Error(w, "canvas_revision_required", 409)
		return
	}
	if guarded {
		if _, err := hex.DecodeString(revision); err != nil || len(revision) != sha256.Size*2 || canvasID <= 0 {
			httpx.Error(w, "invalid_canvas_revision", http.StatusBadRequest)
			return
		}
	}
	if canvasID == 0 {
		err := a.DB.QueryRowContext(r.Context(), "SELECT id FROM ai_canvases WHERE project_id = ? ORDER BY id ASC LIMIT 1", projectID).Scan(&canvasID)
		if err != nil && err != sql.ErrNoRows {
			httpx.Error(w, "canvas_load_failed", http.StatusInternalServerError)
			return
		}
	}
	if canvasID == 0 {
		res, err := a.DB.ExecContext(r.Context(), "INSERT INTO ai_canvases (project_id, name, width, height) VALUES (?, 'Main', 1080, 1080)", projectID)
		if err != nil {
			httpx.Error(w, "canvas_create_failed", http.StatusInternalServerError)
			return
		}
		canvasID, _ = res.LastInsertId()
	}

	var jsonStr string
	if raw, ok := body["canvas_json"]; ok {
		if s, ok := raw.(string); ok {
			jsonStr = s
		} else {
			b, _ := json.Marshal(raw)
			jsonStr = string(b)
		}
	}
	fields := []string{}
	args := []any{}
	if _, ok := body["canvas_json"]; ok {
		if !json.Valid([]byte(jsonStr)) || body["canvas_json"] == nil {
			httpx.Error(w, "invalid_canvas_json", http.StatusBadRequest)
			return
		}
		fields = append(fields, "canvas_json = ?")
		args = append(args, jsonStr)
	}
	if name, ok := body["name"].(string); ok && strings.TrimSpace(name) != "" {
		fields = append(fields, "name = ?")
		args = append(args, strings.TrimSpace(name))
	}
	for _, dimension := range []string{"width", "height"} {
		if v, ok := body[dimension].(float64); ok && v > 0 {
			fields = append(fields, dimension+" = ?")
			args = append(args, int(v))
		}
	}
	if len(fields) == 0 {
		httpx.Error(w, "invalid_canvas_request", http.StatusBadRequest)
		return
	}
	// Check the version in the UPDATE so two tabs cannot both pass a separate preflight check.
	query := "UPDATE ai_canvases SET " + strings.Join(fields, ", ") + " WHERE id = ? AND project_id = ?"
	args = append(args, canvasID, projectID)
	if guarded {
		query += " AND SHA2(COALESCE(canvas_json, ''), 256) = ?"
		args = append(args, revision)
	}
	if shared {
		query += " AND EXISTS (SELECT 1" + membership + " AND m.role='editor')"
		args = append(args, projectID, uid)
	}
	result, err := a.DB.ExecContext(r.Context(), query, args...)
	if err != nil {
		httpx.Error(w, "canvas_save_failed", http.StatusInternalServerError)
		return
	}
	if count, _ := result.RowsAffected(); count == 0 {
		// MySQL reports zero changed rows for an identical retry. Accept it when a previous response was lost.
		var current string
		err := a.DB.QueryRowContext(r.Context(), "SELECT SHA2(COALESCE(canvas_json, ''), 256) FROM ai_canvases WHERE id = ? AND project_id = ?", canvasID, projectID).Scan(&current)
		if err == sql.ErrNoRows {
			httpx.Error(w, "canvas_not_found", http.StatusNotFound)
			return
		}
		if err != nil {
			httpx.Error(w, "canvas_load_failed", http.StatusInternalServerError)
			return
		}
		if guarded {
			sameDoc := jsonStr != "" && current == canvasRevision(jsonStr)
			if (jsonStr != "" && !sameDoc) || (current != revision && !(sameDoc && len(fields) == 1)) {
				httpx.Error(w, "canvas_conflict", http.StatusConflict)
				return
			}
		}
	}

	// Optional auto-save version snapshot
	if auto, ok := body["create_version"].(bool); ok && auto && jsonStr != "" {
		_, _ = a.DB.ExecContext(r.Context(),
			"INSERT INTO ai_canvas_versions (canvas_id, label, doc_json, created_by, source) VALUES (?, ?, ?, ?, 'auto_save')",
			canvasID, nil, jsonStr, uid,
		)
	}

	reply := map[string]any{"id": pubid.Of(canvasID), "saved": true}
	if jsonStr != "" {
		reply["revision"] = canvasRevision(jsonStr)
	}
	httpx.OK(w, reply)
}

func (a *App) ListCanvases(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	projectID := httpx.PathInt64(r, "projectId")
	shared := !a.ownsProject(r, projectID, uid)
	if shared {
		_, role := a.projectMember(r, projectID, uid)
		if role == "" {
			httpx.Error(w, "project_not_found", 404)
			return
		}
	}
	rows, err := a.DB.QueryContext(r.Context(),
		"SELECT id, project_id, name, width, height, created_at, updated_at FROM ai_canvases WHERE project_id = ? ORDER BY id ASC", projectID)
	if err != nil {
		httpx.Error(w, "query_failed", http.StatusInternalServerError)
		return
	}
	defer rows.Close()
	list := []map[string]any{}
	for rows.Next() {
		var id, pid int64
		var name, ca, ua string
		var cw, ch int
		if rows.Scan(&id, &pid, &name, &cw, &ch, &ca, &ua) == nil {
			list = append(list, map[string]any{
				"id": pubid.Of(id), "project_id": pubid.Of(pid), "name": name, "width": cw, "height": ch, "created_at": ca, "updated_at": ua,
			})
		}
	}
	httpx.OK(w, list)
}

func (a *App) CreateCanvas(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	projectID := httpx.PathInt64(r, "projectId")
	if !a.ownsProject(r, projectID, uid) {
		httpx.Error(w, "project_not_found", http.StatusNotFound)
		return
	}
	var body struct {
		Name   string `json:"name"`
		Width  int    `json:"width"`
		Height int    `json:"height"`
	}
	_ = httpx.ReadJSON(r, &body)
	if body.Name == "" {
		body.Name = "Canvas"
	}
	if body.Width <= 0 {
		body.Width = 1080
	}
	if body.Height <= 0 {
		body.Height = 1080
	}
	res, err := a.DB.ExecContext(r.Context(),
		"INSERT INTO ai_canvases (project_id, name, canvas_json, width, height) VALUES (?, ?, '{}', ?, ?)",
		projectID, body.Name, body.Width, body.Height,
	)
	if err != nil {
		httpx.Error(w, "create_failed", http.StatusInternalServerError)
		return
	}
	id, _ := res.LastInsertId()
	httpx.OK(w, map[string]any{"id": pubid.Of(id), "project_id": pubid.Of(projectID), "name": body.Name, "width": body.Width, "height": body.Height}, http.StatusCreated)
}

func (a *App) ExportCanvasPNG(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	canvasID := httpx.PathInt64(r, "id")
	var projectID int64
	if err := a.DB.QueryRowContext(r.Context(),
		"SELECT c.project_id FROM ai_canvases c JOIN ai_projects p ON p.id = c.project_id WHERE c.id = ? AND p.user_id = ?",
		canvasID, uid,
	).Scan(&projectID); err != nil {
		httpx.Error(w, "canvas_not_found", http.StatusNotFound)
		return
	}

	var body struct {
		DataURL string `json:"data_url"`
		Image   string `json:"image"`
	}
	_ = httpx.ReadJSON(r, &body)
	b64 := body.DataURL
	if b64 == "" {
		b64 = body.Image
	}
	if b64 == "" {
		httpx.Error(w, "missing_data_url", http.StatusBadRequest)
		return
	}
	sf, err := a.Storage.SaveBase64(b64, "png", "exports")
	if err != nil {
		httpx.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	res, _ := a.DB.ExecContext(r.Context(),
		`INSERT INTO ai_assets (user_id, project_id, type, source, filename, mime_type, file_size, width, height, url)
		 VALUES (?, ?, 'image', 'upload', ?, ?, ?, ?, ?, ?)`,
		uid, projectID, sf.Filename, sf.MimeType, sf.FileSize, sf.Width, sf.Height, sf.URL,
	)
	aid, _ := res.LastInsertId()
	httpx.OK(w, map[string]any{"asset_id": pubid.Of(aid), "url": sf.URL, "width": sf.Width, "height": sf.Height})
}

func (a *App) ListCanvasVersions(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	canvasID := httpx.PathInt64(r, "id")
	if !a.ownsCanvas(r, canvasID, uid) {
		httpx.Error(w, "canvas_not_found", http.StatusNotFound)
		return
	}
	rows, err := a.DB.QueryContext(r.Context(),
		"SELECT id, canvas_id, label, source, created_by, created_at FROM ai_canvas_versions WHERE canvas_id = ? ORDER BY id DESC LIMIT 50", canvasID)
	if err != nil {
		httpx.Error(w, "query_failed", http.StatusInternalServerError)
		return
	}
	defer rows.Close()
	list := []map[string]any{}
	for rows.Next() {
		var id, cid int64
		var label sql.NullString
		var src, ca string
		var by sql.NullInt64
		if rows.Scan(&id, &cid, &label, &src, &by, &ca) == nil {
			list = append(list, map[string]any{
				"id": pubid.Of(id), "canvas_id": pubid.Of(cid), "label": db.NullStr(label), "source": src, "created_by": pubid.OfNull(by), "created_at": ca,
			})
		}
	}
	httpx.OK(w, list)
}

func (a *App) CreateCanvasVersion(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	canvasID := httpx.PathInt64(r, "id")
	if !a.ownsCanvas(r, canvasID, uid) {
		httpx.Error(w, "canvas_not_found", http.StatusNotFound)
		return
	}
	var body struct {
		Label   string `json:"label"`
		DocJSON any    `json:"doc_json"`
	}
	_ = httpx.ReadJSON(r, &body)
	var docStr string
	if body.DocJSON != nil {
		if s, ok := body.DocJSON.(string); ok {
			docStr = s
		} else {
			b, _ := json.Marshal(body.DocJSON)
			docStr = string(b)
		}
	}
	if docStr == "" {
		_ = a.DB.QueryRowContext(r.Context(), "SELECT COALESCE(canvas_json, '{}') FROM ai_canvases WHERE id = ?", canvasID).Scan(&docStr)
	}
	res, err := a.DB.ExecContext(r.Context(),
		"INSERT INTO ai_canvas_versions (canvas_id, label, doc_json, created_by, source) VALUES (?, ?, ?, ?, 'manual')",
		canvasID, body.Label, docStr, uid,
	)
	if err != nil {
		httpx.Error(w, "create_version_failed", http.StatusInternalServerError)
		return
	}
	vid, _ := res.LastInsertId()
	httpx.OK(w, map[string]any{"id": pubid.Of(vid), "canvas_id": pubid.Of(canvasID), "label": body.Label}, http.StatusCreated)
}

func (a *App) RestoreCanvasVersion(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	canvasID := httpx.PathInt64(r, "id")
	versionID := httpx.PathInt64(r, "versionId")
	if !a.ownsCanvas(r, canvasID, uid) {
		httpx.Error(w, "canvas_not_found", http.StatusNotFound)
		return
	}
	var docJSON string
	if err := a.DB.QueryRowContext(r.Context(),
		"SELECT doc_json FROM ai_canvas_versions WHERE id = ? AND canvas_id = ?", versionID, canvasID,
	).Scan(&docJSON); err != nil {
		httpx.Error(w, "version_not_found", http.StatusNotFound)
		return
	}
	_, _ = a.DB.ExecContext(r.Context(), "UPDATE ai_canvases SET canvas_json = ? WHERE id = ?", docJSON, canvasID)
	_, _ = a.DB.ExecContext(r.Context(),
		"INSERT INTO ai_canvas_versions (canvas_id, label, doc_json, created_by, source) VALUES (?, 'Restore', ?, ?, 'restore')",
		canvasID, docJSON, uid,
	)
	httpx.OK(w, map[string]any{"restored": true, "canvas_id": pubid.Of(canvasID), "version_id": pubid.Of(versionID)})
}

func (a *App) ownsCanvas(r *http.Request, canvasID, uid int64) bool {
	var id int64
	err := a.DB.QueryRowContext(r.Context(),
		"SELECT c.id FROM ai_canvases c JOIN ai_projects p ON p.id = c.project_id WHERE c.id = ? AND p.user_id = ? AND p.deleted_at IS NULL",
		canvasID, uid,
	).Scan(&id)
	return err == nil && id > 0
}

// GetCanvasVersion returns a read-only snapshot. The client opens a copy in a new project.
func (a *App) GetCanvasVersion(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	var doc json.RawMessage
	err := a.DB.QueryRowContext(r.Context(), `SELECT v.doc_json FROM ai_canvas_versions v
        JOIN ai_canvases c ON c.id = v.canvas_id
        JOIN ai_projects p ON p.id = c.project_id
        WHERE v.id = ? AND v.canvas_id = ? AND p.user_id = ? AND p.deleted_at IS NULL`,
		httpx.PathInt64(r, "versionId"), httpx.PathInt64(r, "id"), uid).Scan(&doc)
	if err != nil || !json.Valid(doc) {
		httpx.Error(w, "version_not_found", http.StatusNotFound)
		return
	}
	httpx.OK(w, map[string]any{"canvas_json": doc})
}

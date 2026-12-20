package handlers

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"

	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
)

// Keep the current app in ai_templates. Snapshot its graph, form settings and summary in ai_template_versions on save.
// Only the author can view or edit revisions. A restore adds a new revision without deleting history.

// recordTemplateVersion appends a revision numbered one above the template's highest version.
func (a *App) recordTemplateVersion(ctx context.Context, tx *sql.Tx, templateID, uid int64, name, workflowJSON, note string) (int, error) {
	var v int
	if err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(version), 0) FROM ai_template_versions WHERE template_id = ? FOR UPDATE`, templateID).Scan(&v); err != nil {
		return 0, err
	}
	v++
	_, err := tx.ExecContext(ctx, `INSERT INTO ai_template_versions (template_id, user_id, version, name, workflow_json, note) VALUES (?,?,?,?,?,?)`,
		templateID, uid, v, truncateRunes(name, 160), workflowJSON, nullEmpty(truncateRunes(strings.TrimSpace(note), 200)))
	return v, err
}

func truncateRunes(s string, n int) string {
	r := []rune(s)
	if len(r) > n {
		return string(r[:n])
	}
	return s
}

// UpdateTemplate: PUT /api/templates/{id} {name?, description?, cover_url?, workflow_json?, note?}
func (a *App) UpdateTemplate(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	id := httpx.PathInt64(r, "id")
	body := httpx.ReadJSONMap(r)
	ctx := r.Context()
	tx, err := a.DB.BeginTx(ctx, nil)
	if err != nil {
		httpx.Error(w, "update_template_failed", http.StatusInternalServerError)
		return
	}
	defer tx.Rollback()
	var name, wj string
	var desc, cover sql.NullString
	if err := tx.QueryRowContext(ctx, `SELECT name, workflow_json, description, cover_url FROM ai_templates WHERE id = ? AND author_id = ? FOR UPDATE`, id, uid).Scan(&name, &wj, &desc, &cover); err != nil {
		httpx.Error(w, "template_not_found", http.StatusNotFound)
		return
	}
	// Snapshot an unversioned template before the first edit so the original can be restored.
	var n int
	_ = tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM ai_template_versions WHERE template_id = ?`, id).Scan(&n)
	if n == 0 {
		if _, err := a.recordTemplateVersion(ctx, tx, id, uid, name, wj, "修改前"); err != nil {
			httpx.Error(w, "update_template_failed", http.StatusInternalServerError)
			return
		}
	}
	if v, ok := body["name"]; ok && strings.TrimSpace(strAny(v)) != "" {
		name = truncateRunes(strings.TrimSpace(strAny(v)), 160)
	}
	if v, ok := body["workflow_json"]; ok && v != nil {
		b, _ := json.Marshal(v)
		wj = string(b)
	}
	if v, ok := body["description"]; ok {
		desc = sql.NullString{String: strAny(v), Valid: strAny(v) != ""}
	}
	if v, ok := body["cover_url"]; ok {
		cover = sql.NullString{String: strAny(v), Valid: strAny(v) != ""}
	}
	if _, err := tx.ExecContext(ctx, `UPDATE ai_templates SET name = ?, workflow_json = ?, description = ?, cover_url = ? WHERE id = ? AND author_id = ?`,
		name, wj, desc, cover, id, uid); err != nil {
		httpx.Error(w, "update_template_failed", http.StatusInternalServerError)
		return
	}
	ver, err := a.recordTemplateVersion(ctx, tx, id, uid, name, wj, strAny(body["note"]))
	if err != nil {
		httpx.Error(w, "update_template_failed", http.StatusInternalServerError)
		return
	}
	if err := tx.Commit(); err != nil {
		httpx.Error(w, "update_template_failed", http.StatusInternalServerError)
		return
	}
	httpx.OK(w, map[string]any{"id": pubid.Of(id), "name": name, "version": ver})
}

// ListTemplateVersions returns GET /api/templates/{id}/versions in descending order.
func (a *App) ListTemplateVersions(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	id := httpx.PathInt64(r, "id")
	var one int
	if err := a.DB.QueryRowContext(r.Context(), `SELECT 1 FROM ai_templates WHERE id = ? AND author_id = ?`, id, uid).Scan(&one); err != nil {
		httpx.Error(w, "template_not_found", http.StatusNotFound)
		return
	}
	rows, err := a.DB.QueryContext(r.Context(), `SELECT version, name, note, created_at, IF(JSON_VALID(workflow_json), COALESCE(JSON_UNQUOTE(JSON_EXTRACT(workflow_json, '$.publication')) = 'published', 0), 0) FROM ai_template_versions WHERE template_id = ? ORDER BY version DESC LIMIT 100`, id)
	if err != nil {
		httpx.Error(w, "query_failed", http.StatusInternalServerError)
		return
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var v int
		var name, ca string
		var note sql.NullString
		var published bool
		if rows.Scan(&v, &name, &note, &ca, &published) == nil {
			out = append(out, map[string]any{"version": v, "name": name, "note": note.String, "created_at": ca, "published": published})
		}
	}
	httpx.OK(w, out)
}

// RestoreTemplateVersion makes the selected content current and records it as a new revision.
func (a *App) RestoreTemplateVersion(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	id := httpx.PathInt64(r, "id")
	ver, _ := strconv.Atoi(r.PathValue("version"))
	ctx := r.Context()
	tx, err := a.DB.BeginTx(ctx, nil)
	if err != nil {
		httpx.Error(w, "restore_failed", http.StatusInternalServerError)
		return
	}
	defer tx.Rollback()
	var one int
	if err := tx.QueryRowContext(ctx, `SELECT 1 FROM ai_templates WHERE id = ? AND author_id = ? FOR UPDATE`, id, uid).Scan(&one); err != nil {
		httpx.Error(w, "template_not_found", http.StatusNotFound)
		return
	}
	var name, wj string
	if err := tx.QueryRowContext(ctx, `SELECT name, workflow_json FROM ai_template_versions WHERE template_id = ? AND version = ?`, id, ver).Scan(&name, &wj); err != nil {
		httpx.Error(w, "version_not_found", http.StatusNotFound)
		return
	}
	if _, err := tx.ExecContext(ctx, `UPDATE ai_templates SET name = ?, workflow_json = ? WHERE id = ? AND author_id = ?`, name, wj, id, uid); err != nil {
		httpx.Error(w, "restore_failed", http.StatusInternalServerError)
		return
	}
	nv, err := a.recordTemplateVersion(ctx, tx, id, uid, name, wj, "恢复到 v"+strconv.Itoa(ver))
	if err != nil {
		httpx.Error(w, "restore_failed", http.StatusInternalServerError)
		return
	}
	if err := tx.Commit(); err != nil {
		httpx.Error(w, "restore_failed", http.StatusInternalServerError)
		return
	}
	var wfObj any
	_ = json.Unmarshal([]byte(wj), &wfObj)
	httpx.OK(w, map[string]any{"id": pubid.Of(id), "name": name, "version": nv, "workflow_json": wfObj})
}

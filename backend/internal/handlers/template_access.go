package handlers

import (
	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
)

const accessJoin = ` FROM ai_template_access a JOIN ai_templates t ON t.id=a.template_id
 JOIN ai_template_versions v ON v.template_id=t.id AND v.version=a.version AND v.user_id=t.author_id
 JOIN ai_enterprise_accounts src ON src.user_id=t.author_id AND src.removed_at IS NULL
 JOIN ai_enterprise_accounts dst ON dst.user_id=a.recipient_id AND dst.enterprise_id=src.enterprise_id AND dst.removed_at IS NULL `

func (a *App) GrantTemplate(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.teamAccount(w, r); !ok {
		return
	}
	uid := httpx.UserID(r)
	id := httpx.PathInt64(r, "id")
	ver, _ := strconv.Atoi(r.PathValue("version"))
	var input struct{ Email string }
	if httpx.ReadJSON(r, &input) != nil || ver < 1 || strings.TrimSpace(input.Email) == "" {
		httpx.Error(w, "invalid_input", 400)
		return
	}
	var user int64
	var data []byte
	err := a.DB.QueryRowContext(r.Context(), "SELECT u.id,v.workflow_json FROM ai_templates t JOIN ai_template_versions v ON v.template_id=t.id AND v.user_id=t.author_id JOIN users u ON u.email=? JOIN ai_enterprise_accounts src ON src.user_id=t.author_id AND src.removed_at IS NULL JOIN ai_enterprise_accounts dst ON dst.user_id=u.id AND dst.enterprise_id=src.enterprise_id AND dst.removed_at IS NULL WHERE t.id=? AND t.author_id=? AND t.category='board_recipe' AND v.version=?", strings.TrimSpace(input.Email), id, uid, ver).Scan(&user, &data)
	var recipe struct{ Publication string }
	if err != nil || user == uid || json.Unmarshal(data, &recipe) != nil || recipe.Publication != "published" {
		httpx.Error(w, "请选择已发布版本，并填写本企业其他成员的邮箱", 422)
		return
	}
	_, err = a.DB.ExecContext(r.Context(), "INSERT INTO ai_template_access(template_id,version,recipient_id) VALUES(?,?,?) ON DUPLICATE KEY UPDATE version=VALUES(version)", id, ver, user)
	if err != nil {
		httpx.Error(w, "grant_failed", 500)
		return
	}
	httpx.OK(w, true)
}

func (a *App) TemplateAccess(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.teamAccount(w, r); !ok {
		return
	}
	uid := httpx.UserID(r)
	owner := r.PathValue("id") != ""
	q := "SELECT a.id,v.version,v.name,''" + accessJoin + "WHERE a.recipient_id=?"
	args := []any{uid}
	if owner {
		tplID := httpx.PathInt64(r, "id")
		var one int
		if a.DB.QueryRowContext(r.Context(), "SELECT 1 FROM ai_templates WHERE id=? AND author_id=?", tplID, uid).Scan(&one) != nil {
			httpx.Error(w, "模板不存在或无权查看", http.StatusNotFound)
			return
		}
		q = "SELECT a.id,v.version,v.name,u.email" + accessJoin + "JOIN users u ON a.recipient_id=u.id WHERE t.author_id=? AND t.id=?"
		args = append(args, tplID)
	}
	rows, err := a.DB.QueryContext(r.Context(), q+" ORDER BY a.id DESC LIMIT 200", args...)
	if err != nil {
		httpx.Error(w, "query_failed", 500)
		return
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id int64
		var ver int
		var name, email string
		if rows.Scan(&id, &ver, &name, &email) != nil {
			httpx.Error(w, "query_failed", 500)
			return
		}
		out = append(out, map[string]any{"id": pubid.Of(id), "version": ver, "name": name, "email": email})
	}
	if rows.Err() != nil {
		httpx.Error(w, "query_failed", 500)
		return
	}
	httpx.OK(w, out)
}

func (a *App) SharedRecipe(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.teamAccount(w, r); !ok {
		return
	}
	var raw []byte
	var version int
	var name string
	if a.DB.QueryRowContext(r.Context(), "SELECT v.workflow_json,v.version,v.name"+accessJoin+"WHERE a.recipient_id=? AND a.id=?", httpx.UserID(r), httpx.PathInt64(r, "grant")).Scan(&raw, &version, &name) != nil || !json.Valid(raw) {
		httpx.Error(w, "not_found", 404)
		return
	}
	httpx.OK(w, map[string]any{"recipe": json.RawMessage(raw), "version": version, "name": name})
}

func (a *App) RevokeTemplate(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.teamAccount(w, r); !ok {
		return
	}
	res, err := a.DB.ExecContext(r.Context(), "DELETE a FROM ai_template_access a JOIN ai_templates t ON t.id=a.template_id WHERE t.author_id=? AND t.id=? AND a.id=?", httpx.UserID(r), httpx.PathInt64(r, "id"), httpx.PathInt64(r, "grant"))
	if err != nil {
		httpx.Error(w, "撤销分享失败，请稍后重试", 500)
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		httpx.Error(w, "分享记录不存在或无权撤销", http.StatusNotFound)
		return
	}
	httpx.OK(w, true)
}

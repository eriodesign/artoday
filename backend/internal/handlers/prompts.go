package handlers

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"

	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
)

// Personal prompts support GET with filtering and sorting, POST to create, PUT to edit, DELETE to remove and POST /use to increment usage.
// Limit prompt access to the owner. Return the error code in message and the Chinese description in data.message.

const (
	promptTitleMax   = 120
	promptContentMax = 8000
	promptTagsMax    = 8
	promptTagMax     = 20
	promptsPerUser   = 500
)

type promptErr struct {
	code, msg string
	status    int
}

func (e *promptErr) Error() string { return e.msg }

func writePromptErr(w http.ResponseWriter, err error) {
	var pe *promptErr
	if errors.As(err, &pe) {
		httpx.Error(w, pe.code, pe.status, map[string]any{"message": pe.msg})
		return
	}
	httpx.Error(w, "prompt_save_failed", http.StatusInternalServerError, map[string]any{"message": "保存提示词失败，请稍后重试"})
}

func badPrompt(code, msg string) error {
	return &promptErr{code: code, msg: msg, status: http.StatusUnprocessableEntity}
}

// promptTitle validates a title; an empty one is taken from the content's first line.
func promptTitle(title, content string) (string, error) {
	title = strings.TrimSpace(title)
	if title == "" {
		line, _, _ := strings.Cut(strings.TrimSpace(content), "\n")
		r := []rune(strings.TrimSpace(line))
		if len(r) > 30 {
			r = append(r[:30], '…')
		}
		title = string(r)
	}
	if title == "" {
		return "", badPrompt("prompt_title_required", "请填写标题")
	}
	if utf8.RuneCountInString(title) > promptTitleMax {
		return "", badPrompt("prompt_title_too_long", "标题最多 120 字")
	}
	return title, nil
}

func promptContent(content string) (string, error) {
	content = strings.TrimSpace(content)
	if content == "" {
		return "", badPrompt("prompt_content_required", "提示词内容不能为空")
	}
	if utf8.RuneCountInString(content) > promptContentMax {
		return "", badPrompt("prompt_content_too_long", "提示词内容最多 8000 字")
	}
	return content, nil
}

// promptTags accepts a list (or a comma-separated string), trims, drops empties and duplicates.
func promptTags(v any) ([]string, error) {
	var raw []string
	switch x := v.(type) {
	case nil:
	case []any:
		for _, it := range x {
			s, ok := it.(string)
			if !ok {
				return nil, badPrompt("invalid_tags", "标签格式不正确")
			}
			raw = append(raw, s)
		}
	case string:
		raw = strings.FieldsFunc(x, func(r rune) bool { return r == ',' || r == '，' || r == '、' })
	default:
		return nil, badPrompt("invalid_tags", "标签格式不正确")
	}
	tags := []string{}
	seen := map[string]bool{}
	for _, t := range raw {
		t = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(t), "#"))
		if t == "" || seen[t] {
			continue
		}
		if utf8.RuneCountInString(t) > promptTagMax {
			return nil, badPrompt("prompt_tag_too_long", "每个标签最多 20 字")
		}
		seen[t] = true
		tags = append(tags, t)
	}
	if len(tags) > promptTagsMax {
		return nil, badPrompt("too_many_tags", "最多 8 个标签")
	}
	return tags, nil
}

const promptCols = `id, title, content, tags_json, use_count, created_at, updated_at, details_json`

func scanPrompt(sc interface{ Scan(...any) error }) (map[string]any, error) {
	var id int64
	var title, content, ca, ua string
	var tags, details sql.NullString
	var uses int
	if err := sc.Scan(&id, &title, &content, &tags, &uses, &ca, &ua, &details); err != nil {
		return nil, err
	}
	list := []string{}
	if tags.Valid && tags.String != "" {
		_ = json.Unmarshal([]byte(tags.String), &list)
		if list == nil {
			list = []string{}
		}
	}
	it := map[string]any{"id": pubid.Of(id), "title": title, "content": content, "tags": list, "use_count": uses, "created_at": ca, "updated_at": ua}
	if details.Valid {
		it["details"] = json.RawMessage(details.String)
	}
	return it, nil
}

func (a *App) loadPrompt(r *http.Request, id, uid int64) (map[string]any, error) {
	return scanPrompt(a.DB.QueryRowContext(r.Context(), `SELECT `+promptCols+` FROM ai_prompts WHERE id = ? AND user_id = ?`, id, uid))
}

func notFoundPrompt(w http.ResponseWriter) {
	httpx.Error(w, "prompt_not_found", http.StatusNotFound, map[string]any{"message": "提示词不存在或已删除"})
}

// likeEscape escapes LIKE wildcards so a search for "100%" matches literally.
func likeEscape(s string) string {
	return strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(s)
}

// ListPrompts: GET /api/prompts?q=&tag=&limit=&sort=recent|popular
// Search titles, bodies and tags with q. Match an exact tag with tag. Sort by latest edit unless sort=popular orders by usage.
func (a *App) ListPrompts(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	qs := r.URL.Query()
	where := []string{"user_id = ?"}
	args := []any{uid}
	if q := strings.TrimSpace(qs.Get("q")); q != "" {
		like := "%" + likeEscape(q) + "%"
		where = append(where, "(title LIKE ? OR content LIKE ? OR CAST(tags_json AS CHAR) LIKE ? OR CAST(details_json AS CHAR) LIKE ?)")
		args = append(args, like, like, like, like)
	}
	if tag := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(qs.Get("tag")), "#")); tag != "" {
		where = append(where, "JSON_CONTAINS(tags_json, JSON_QUOTE(?))")
		args = append(args, tag)
	}
	order := "updated_at DESC, id DESC"
	if qs.Get("sort") == "popular" {
		order = "use_count DESC, updated_at DESC, id DESC"
	}
	limit := httpx.QueryInt(r, "limit", 100)
	limit = min(promptsPerUser, max(1, limit))
	rows, err := a.DB.QueryContext(r.Context(),
		`SELECT `+promptCols+` FROM ai_prompts WHERE `+strings.Join(where, " AND ")+` ORDER BY `+order+` LIMIT ?`, append(args, limit)...)
	if err != nil {
		httpx.Error(w, "query_failed", http.StatusInternalServerError, map[string]any{"message": "读取提示词失败，请稍后重试"})
		return
	}
	defer rows.Close()
	list := []map[string]any{}
	for rows.Next() {
		if it, err := scanPrompt(rows); err == nil {
			list = append(list, it)
		}
	}
	httpx.OK(w, list)
}

// CreatePrompt: POST /api/prompts {title, content, tags[]}
func (a *App) CreatePrompt(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	var body map[string]any
	if err := httpx.ReadJSON(r, &body); err != nil {
		httpx.Error(w, "invalid_json", http.StatusBadRequest, map[string]any{"message": "请求格式不正确"})
		return
	}
	var content string
	var details *promptDetails
	var detailsJSON any
	var err error
	if body["zh_text"] != nil || body["en_text"] != nil || body["translations"] != nil {
		details, err = a.promptDetails(r, uid, body)
		if err == nil {
			content = details.Translations.First(details.Zh, details.En)
			raw, _ := json.Marshal(details)
			detailsJSON = string(raw)
		}
	} else {
		content, err = promptContent(strAny(body["content"]))
	}
	if err != nil {
		writePromptErr(w, err)
		return
	}
	title, err := promptTitle(strAny(body["title"]), content)
	if err != nil {
		writePromptErr(w, err)
		return
	}
	tags, err := promptTags(body["tags"])
	if err != nil {
		writePromptErr(w, err)
		return
	}
	var n int
	if err := a.DB.QueryRowContext(r.Context(), `SELECT COUNT(*) FROM ai_prompts WHERE user_id = ?`, uid).Scan(&n); err != nil {
		writePromptErr(w, err)
		return
	}
	if n >= promptsPerUser {
		writePromptErr(w, &promptErr{code: "prompt_limit_reached", msg: "提示词库最多保存 500 条，先删掉一些不用的", status: http.StatusConflict})
		return
	}
	tagsJSON, _ := json.Marshal(tags)
	res, err := a.DB.ExecContext(r.Context(), `INSERT INTO ai_prompts (user_id, title, content, tags_json,details_json) VALUES (?, ?, ?, ?,?)`, uid, title, content, string(tagsJSON), detailsJSON)
	if err != nil {
		writePromptErr(w, err)
		return
	}
	id, _ := res.LastInsertId()
	it, err := a.loadPrompt(r, id, uid)
	if err != nil {
		writePromptErr(w, err)
		return
	}
	if details != nil && details.Status == "pending" {
		a.jobs.Add(1)
		go func() {
			defer a.jobs.Done()
			a.enrichPrompt(uid, id, strAny(body["title"]), content, *details)
		}()
	}
	httpx.OK(w, it, http.StatusCreated)
}

// UpdatePrompt: PUT /api/prompts/{id} — only the fields present are changed.
func (a *App) UpdatePrompt(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	id := httpx.PathInt64(r, "id")
	cur, err := a.loadPrompt(r, id, uid)
	if err != nil {
		notFoundPrompt(w)
		return
	}
	var body map[string]any
	if err := httpx.ReadJSON(r, &body); err != nil {
		httpx.Error(w, "invalid_json", http.StatusBadRequest, map[string]any{"message": "请求格式不正确"})
		return
	}
	content := cur["content"].(string)
	if _, ok := body["content"]; ok {
		if content, err = promptContent(strAny(body["content"])); err != nil {
			writePromptErr(w, err)
			return
		}
	}
	var replacement any
	if _, hasVersions := body["translations"]; hasVersions || body["zh_text"] != nil || body["en_text"] != nil {
		// Localized edits are patches. Keep attachments and other languages intact.
		var d promptDetails
		if raw, ok := cur["details"].(json.RawMessage); ok {
			if json.Unmarshal(raw, &d) != nil {
				httpx.Error(w, "invalid_details", 500)
				return
			}
		} else {
			d.Zh = content
			d.Category = "未分类"
		}
		if body["zh_text"] != nil {
			d.Zh = strAny(body["zh_text"])
		}
		if body["en_text"] != nil {
			d.En = strAny(body["en_text"])
		}
		if versions, ok := body["translations"]; ok && !d.Translations.Patch(versions) {
			writePromptErr(w, badPrompt("invalid_translations", "提示词译文格式不正确"))
			return
		}
		if err := d.validate(); err != nil {
			writePromptErr(w, err)
			return
		}
		content = d.Translations.First(d.Zh, d.En)
		d.Status = ""
		raw, _ := json.Marshal(d)
		replacement = string(raw)
	}
	title := cur["title"].(string)
	if _, ok := body["title"]; ok {
		if title, err = promptTitle(strAny(body["title"]), content); err != nil {
			writePromptErr(w, err)
			return
		}
	}
	tags := cur["tags"].([]string)
	if _, ok := body["tags"]; ok {
		if tags, err = promptTags(body["tags"]); err != nil {
			writePromptErr(w, err)
			return
		}
	}
	tagsJSON, _ := json.Marshal(tags)
	if _, err := a.DB.ExecContext(r.Context(), `UPDATE ai_prompts SET title = ?, content = ?, tags_json = ?, details_json=COALESCE(?,details_json) WHERE id = ? AND user_id = ?`,
		title, content, string(tagsJSON), replacement, id, uid); err != nil {
		writePromptErr(w, err)
		return
	}
	it, err := a.loadPrompt(r, id, uid)
	if err != nil {
		notFoundPrompt(w)
		return
	}
	httpx.OK(w, it)
}

// DeletePrompt: DELETE /api/prompts/{id}
func (a *App) DeletePrompt(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	id := httpx.PathInt64(r, "id")
	res, err := a.DB.ExecContext(r.Context(), `DELETE FROM ai_prompts WHERE id = ? AND user_id = ?`, id, uid)
	if err != nil {
		httpx.Error(w, "prompt_delete_failed", http.StatusInternalServerError, map[string]any{"message": "删除失败，请稍后重试"})
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		notFoundPrompt(w)
		return
	}
	httpx.OK(w, map[string]any{"id": pubid.Of(id)})
}

// UsePrompt: POST /api/prompts/{id}/use — counts one use (updated_at stays the last edit) and returns the prompt.
func (a *App) UsePrompt(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	id := httpx.PathInt64(r, "id")
	res, err := a.DB.ExecContext(r.Context(), `UPDATE ai_prompts SET use_count = use_count + 1, updated_at = updated_at WHERE id = ? AND user_id = ?`, id, uid)
	if err != nil {
		httpx.Error(w, "prompt_save_failed", http.StatusInternalServerError, map[string]any{"message": "保存提示词失败，请稍后重试"})
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		notFoundPrompt(w)
		return
	}
	it, err := a.loadPrompt(r, id, uid)
	if err != nil {
		notFoundPrompt(w)
		return
	}
	httpx.OK(w, it)
}

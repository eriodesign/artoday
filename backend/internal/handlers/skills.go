package handlers

import (
	"fmt"
	"net/http"
	"strings"

	"creator-backend/internal/httpx"
	"creator-backend/internal/skills"
)

// Skill management endpoints.
//   - Admins maintain system skills at /api/admin/skills. All users can see and use them.
// Use /api/skills/{id}/preference to enable, disable or pin a skill, or /fork to make a private copy.
//   - Users manage private skills at /api/skills, including creation, editing, import, export and deletion.

func writeSkillErr(w http.ResponseWriter, err error) {
	if ve, ok := skills.AsValidationError(err); ok {
		httpx.Error(w, ve.Code, ve.Status, map[string]any{"message": ve.Msg})
		return
	}
	httpx.Error(w, "skill_error", http.StatusInternalServerError, map[string]any{"message": "Skill 操作失败，请稍后重试"})
}

func parseSkillUpsertBody(body map[string]any) skills.UpsertInput {
	in := skills.UpsertInput{
		Slug:         strAny(body["slug"]),
		Name:         strAny(body["name"]),
		Description:  strAny(body["description"]),
		Category:     strAny(body["category"]),
		Instructions: strAny(body["instructions"]),
		TriggerMode:  strAny(body["trigger_mode"]),
		Triggers:     skills.ParseStringSliceField(body["triggers"], true),
		Examples:     skills.ParseStringSliceField(body["examples"], false),
		Config:       skills.ParseConfigMap(body["config"]),
	}
	if en, ok := body["enabled"].(bool); ok {
		in.Enabled = &en
	}
	if _, hasSort := body["sort_order"]; hasSort {
		so := intAny(body["sort_order"])
		in.SortOrder = &so
	}
	return in
}

// ListSkills returns system skills (merged with current user's preferences) and
// the user's own account-level skills.
func (a *App) ListSkills(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	isAdmin := a.isNodeAdmin(r)
	q := r.URL.Query()
	list, err := skills.ListForUser(r.Context(), a.DB, uid, skills.ListFilter{
		Scope:           strings.TrimSpace(q.Get("scope")),
		Category:        strings.TrimSpace(q.Get("category")),
		Query:           strings.TrimSpace(q.Get("q")),
		OnlyEnabled:     q.Get("enabled") == "1" || q.Get("enabled") == "true",
		IncludeDisabled: isAdmin && (q.Get("include_disabled") == "1" || q.Get("include_disabled") == "true"),
		IsAdmin:         isAdmin,
	})
	if err != nil {
		httpx.Error(w, "skill_list_failed", http.StatusInternalServerError, map[string]any{"message": "加载 Skill 列表失败"})
		return
	}
	httpx.OK(w, map[string]any{
		"items":      list,
		"is_admin":   isAdmin,
		"categories": skills.Categories,
	})
}

func (a *App) GetSkill(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	id := httpx.PathInt64(r, "id")
	if id <= 0 {
		httpx.Error(w, "skill_not_found", http.StatusNotFound, map[string]any{"message": "未找到对应的 Skill"})
		return
	}
	sk, err := skills.GetByID(r.Context(), a.DB, id, uid, a.isNodeAdmin(r))
	if err != nil {
		writeSkillErr(w, err)
		return
	}
	httpx.OK(w, sk)
}

// CreateSkill creates an account-level (user) skill owned by the current user.
func (a *App) CreateSkill(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	body := httpx.ReadJSONMap(r)
	sk, err := skills.Create(r.Context(), a.DB, skills.ScopeUser, uid, uid, parseSkillUpsertBody(body), a.isNodeAdmin(r))
	if err != nil {
		writeSkillErr(w, err)
		return
	}
	httpx.OK(w, sk, http.StatusCreated)
}

// UpdateSkill updates an account-level (user) skill owned by the current user.
func (a *App) UpdateSkill(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	id := httpx.PathInt64(r, "id")
	if id <= 0 {
		httpx.Error(w, "skill_not_found", http.StatusNotFound, map[string]any{"message": "未找到对应的 Skill"})
		return
	}
	body := httpx.ReadJSONMap(r)
	sk, err := skills.Update(r.Context(), a.DB, id, skills.ScopeUser, uid, uid, parseSkillUpsertBody(body), a.isNodeAdmin(r))
	if err != nil {
		writeSkillErr(w, err)
		return
	}
	httpx.OK(w, sk)
}

// DeleteSkill removes an account-level (user) skill owned by the current user.
func (a *App) DeleteSkill(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	id := httpx.PathInt64(r, "id")
	if id <= 0 {
		httpx.Error(w, "skill_not_found", http.StatusNotFound, map[string]any{"message": "未找到对应的 Skill"})
		return
	}
	if err := skills.Delete(r.Context(), a.DB, id, skills.ScopeUser, uid); err != nil {
		writeSkillErr(w, err)
		return
	}
	httpx.OK(w, map[string]any{"deleted": true})
}

// ForkSkill clones a visible system (or own user) skill into an editable
// account-level copy owned by the current user.
func (a *App) ForkSkill(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	id := httpx.PathInt64(r, "id")
	if id <= 0 {
		httpx.Error(w, "skill_not_found", http.StatusNotFound, map[string]any{"message": "未找到对应的 Skill"})
		return
	}
	sk, err := skills.Fork(r.Context(), a.DB, id, uid, a.isNodeAdmin(r))
	if err != nil {
		writeSkillErr(w, err)
		return
	}
	httpx.OK(w, sk, http.StatusCreated)
}

// UpdateSkillPreference toggles per-user enabled / pinned on a system or user skill.
func (a *App) UpdateSkillPreference(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	id := httpx.PathInt64(r, "id")
	if id <= 0 {
		httpx.Error(w, "skill_not_found", http.StatusNotFound, map[string]any{"message": "未找到对应的 Skill"})
		return
	}
	body := httpx.ReadJSONMap(r)
	var enabledPtr, pinnedPtr *bool
	if v, ok := body["enabled"].(bool); ok {
		enabledPtr = &v
	}
	if v, ok := body["pinned"].(bool); ok {
		pinnedPtr = &v
	}
	if enabledPtr == nil && pinnedPtr == nil {
		httpx.Error(w, "invalid_preference", http.StatusUnprocessableEntity, map[string]any{"message": "请提供 enabled 或 pinned 字段"})
		return
	}
	sk, err := skills.SetPreference(r.Context(), a.DB, id, uid, enabledPtr, pinnedPtr, a.isNodeAdmin(r))
	if err != nil {
		writeSkillErr(w, err)
		return
	}
	httpx.OK(w, sk)
}

// ImportSkill imports a SKILL.md document (or JSON fields) as a user skill,
// or as a platform system skill when scope == "system" and caller is admin.
func (a *App) ImportSkill(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	isAdmin := a.isNodeAdmin(r)
	body := httpx.ReadJSONMap(r)

	scope := strings.ToLower(strings.TrimSpace(strAny(body["scope"])))
	if scope == "" {
		scope = skills.ScopeUser
	}
	if scope == skills.ScopeSystem && !isAdmin {
		httpx.Error(w, "forbidden", http.StatusForbidden, map[string]any{"message": "仅平台管理员可导入系统级 Skill"})
		return
	}
	if scope != skills.ScopeUser && scope != skills.ScopeSystem {
		httpx.Error(w, "invalid_scope", http.StatusUnprocessableEntity, map[string]any{"message": "无效的作用域"})
		return
	}

	var in skills.UpsertInput
	if md := strAny(body["markdown"]); md != "" {
		parsed, err := skills.ParseSkillMarkdown(md)
		if err != nil {
			writeSkillErr(w, err)
			return
		}
		in = parsed
		// Allow explicit request overrides over frontmatter
		if v := strAny(body["slug"]); v != "" {
			in.Slug = v
		}
		if v := strAny(body["name"]); v != "" {
			in.Name = v
		}
		if v := strAny(body["category"]); v != "" {
			in.Category = v
		}
		if v := strAny(body["trigger_mode"]); v != "" {
			in.TriggerMode = v
		}
	} else {
		in = parseSkillUpsertBody(body)
	}

	ownerID := uid
	if scope == skills.ScopeSystem {
		ownerID = 0
	}
	sk, err := skills.Create(r.Context(), a.DB, scope, ownerID, uid, in, isAdmin)
	if err != nil {
		writeSkillErr(w, err)
		return
	}
	httpx.OK(w, sk, http.StatusCreated)
}

// ExportSkill exports a visible skill in portable SKILL.md format.
func (a *App) ExportSkill(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	id := httpx.PathInt64(r, "id")
	if id <= 0 {
		httpx.Error(w, "skill_not_found", http.StatusNotFound, map[string]any{"message": "未找到对应的 Skill"})
		return
	}
	sk, err := skills.GetByID(r.Context(), a.DB, id, uid, a.isNodeAdmin(r))
	if err != nil {
		writeSkillErr(w, err)
		return
	}
	httpx.OK(w, map[string]any{
		"filename": fmt.Sprintf("%s.SKILL.md", sk.Slug),
		"markdown": skills.FormatSkillMarkdown(sk),
	})
}

// ─── Platform Admin System Skill Management ───

func (a *App) ListAdminSkills(w http.ResponseWriter, r *http.Request) {
	if !a.isNodeAdmin(r) {
		httpx.Error(w, "forbidden", http.StatusForbidden, map[string]any{"message": "需要平台管理员权限"})
		return
	}
	uid := httpx.UserID(r)
	q := r.URL.Query()
	list, err := skills.ListForUser(r.Context(), a.DB, uid, skills.ListFilter{
		Scope:           skills.ScopeSystem,
		Category:        strings.TrimSpace(q.Get("category")),
		Query:           strings.TrimSpace(q.Get("q")),
		IncludeDisabled: true,
		IsAdmin:         true,
	})
	if err != nil {
		httpx.Error(w, "skill_list_failed", http.StatusInternalServerError, map[string]any{"message": "加载系统 Skill 失败"})
		return
	}
	httpx.OK(w, map[string]any{
		"items":      list,
		"categories": skills.Categories,
	})
}

func (a *App) CreateAdminSkill(w http.ResponseWriter, r *http.Request) {
	if !a.isNodeAdmin(r) {
		httpx.Error(w, "forbidden", http.StatusForbidden, map[string]any{"message": "需要平台管理员权限"})
		return
	}
	uid := httpx.UserID(r)
	body := httpx.ReadJSONMap(r)
	sk, err := skills.Create(r.Context(), a.DB, skills.ScopeSystem, 0, uid, parseSkillUpsertBody(body), true)
	if err != nil {
		writeSkillErr(w, err)
		return
	}
	httpx.OK(w, sk, http.StatusCreated)
}

func (a *App) UpdateAdminSkill(w http.ResponseWriter, r *http.Request) {
	if !a.isNodeAdmin(r) {
		httpx.Error(w, "forbidden", http.StatusForbidden, map[string]any{"message": "需要平台管理员权限"})
		return
	}
	uid := httpx.UserID(r)
	id := httpx.PathInt64(r, "id")
	if id <= 0 {
		httpx.Error(w, "skill_not_found", http.StatusNotFound, map[string]any{"message": "未找到对应的系统 Skill"})
		return
	}
	body := httpx.ReadJSONMap(r)
	sk, err := skills.Update(r.Context(), a.DB, id, skills.ScopeSystem, 0, uid, parseSkillUpsertBody(body), true)
	if err != nil {
		writeSkillErr(w, err)
		return
	}
	httpx.OK(w, sk)
}

func (a *App) DeleteAdminSkill(w http.ResponseWriter, r *http.Request) {
	if !a.isNodeAdmin(r) {
		httpx.Error(w, "forbidden", http.StatusForbidden, map[string]any{"message": "需要平台管理员权限"})
		return
	}
	id := httpx.PathInt64(r, "id")
	if id <= 0 {
		httpx.Error(w, "skill_not_found", http.StatusNotFound, map[string]any{"message": "未找到对应的系统 Skill"})
		return
	}
	if err := skills.Delete(r.Context(), a.DB, id, skills.ScopeSystem, 0); err != nil {
		writeSkillErr(w, err)
		return
	}
	httpx.OK(w, map[string]any{"deleted": true})
}

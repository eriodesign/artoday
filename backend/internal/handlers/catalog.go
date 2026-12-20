package handlers

import (
	"encoding/json"
	"net/http"
	"strings"

	"creator-backend/internal/httpx"
	"creator-backend/internal/workflow"
)

var defaultCategories = []map[string]string{
	{"key": "rust_ai", "label": "AI 引擎", "color": "#0284c7"},
	{"key": "input", "label": "输入与素材", "color": "#10b981"},
	{"key": "prompt", "label": "提示词工程", "color": "#06b6d4"},
	{"key": "llm", "label": "大语言模型", "color": "#0d9488"},
	{"key": "image", "label": "图像生成", "color": "#d97706"},
	{"key": "video", "label": "视频生成", "color": "#f59e0b"},
	{"key": "edit", "label": "图像处理", "color": "#3b82f6"},
	{"key": "utility", "label": "流程控制", "color": "#64748b"},
	{"key": "output", "label": "预览与导出", "color": "#22c55e"},
}

func (a *App) GetNodeCatalog(w http.ResponseWriter, r *http.Request) {
	nodes := workflow.MergedCatalog(r.Context(), a.DB)
	cats := make([]map[string]string, 0, len(defaultCategories))
	for _, c := range defaultCategories {
		cp := map[string]string{"key": c["key"], "label": c["label"], "color": c["color"]}
		if cp["key"] == "rust_ai" && a.Cfg.EngineDisplayName != "" {
			cp["label"] = a.Cfg.EngineDisplayName
		}
		cats = append(cats, cp)
	}
	httpx.OK(w, map[string]any{
		"categories": cats,
		"nodes":      nodes,
	})
}

func (a *App) ListAdminNodeDefinitions(w http.ResponseWriter, r *http.Request) {
	if !a.isNodeAdmin(r) {
		httpx.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	rows, err := a.DB.QueryContext(r.Context(),
		"SELECT type, label, category, spec_json, enabled, sort_order, version FROM ai_node_definitions ORDER BY sort_order ASC, id ASC")
	if err != nil {
		httpx.Error(w, "query_failed", http.StatusInternalServerError)
		return
	}
	defer rows.Close()
	list := []map[string]any{}
	for rows.Next() {
		var typ, label, cat, sj string
		var en, so, ver int
		if rows.Scan(&typ, &label, &cat, &sj, &en, &so, &ver) == nil {
			var spec map[string]any
			_ = json.Unmarshal([]byte(sj), &spec)
			if spec == nil {
				spec = map[string]any{}
			}
			spec["type"] = typ
			spec["label"] = label
			spec["category"] = cat
			spec["enabled"] = en == 1
			spec["sort_order"] = so
			spec["version"] = ver
			list = append(list, spec)
		}
	}
	httpx.OK(w, map[string]any{"nodes": list})
}

func (a *App) SaveAdminNodeDefinition(w http.ResponseWriter, r *http.Request) {
	if !a.isNodeAdmin(r) {
		httpx.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	uid := httpx.UserID(r)
	nodeType := strings.TrimSpace(r.PathValue("type"))
	if nodeType == "" {
		httpx.Error(w, "invalid_type", http.StatusBadRequest)
		return
	}
	body := httpx.ReadJSONMap(r)
	spec, _ := body["spec"].(map[string]any)
	if spec == nil {
		spec = body
	}
	label := strAny(spec["label"])
	if label == "" {
		label = nodeType
	}
	cat := strAny(spec["category"])
	if cat == "" {
		cat = "utility"
	}
	enabled := 1
	if en, ok := spec["enabled"].(bool); ok && !en {
		enabled = 0
	}
	sortOrder := intAny(spec["sort_order"])
	specBytes, _ := json.Marshal(spec)

	_, err := a.DB.ExecContext(r.Context(),
		`INSERT INTO ai_node_definitions (type, label, category, spec_json, enabled, sort_order, version, created_by, updated_by)
		 VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
		 ON DUPLICATE KEY UPDATE
		   label = VALUES(label), category = VALUES(category), spec_json = VALUES(spec_json),
		   enabled = VALUES(enabled), sort_order = VALUES(sort_order), version = version + 1, updated_by = VALUES(updated_by)`,
		nodeType, label, cat, string(specBytes), enabled, sortOrder, uid, uid,
	)
	if err != nil {
		httpx.Error(w, "save_failed", http.StatusInternalServerError)
		return
	}
	spec["type"] = nodeType
	httpx.OK(w, spec)
}

func (a *App) DeleteAdminNodeDefinition(w http.ResponseWriter, r *http.Request) {
	if !a.isNodeAdmin(r) {
		httpx.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	nodeType := strings.TrimSpace(r.PathValue("type"))
	_, _ = a.DB.ExecContext(r.Context(), "DELETE FROM ai_node_definitions WHERE type = ?", nodeType)
	httpx.OK(w, map[string]any{"deleted": true})
}

func (a *App) isListedAdmin(uid int64) bool {
	return uid > 0 && a.Cfg != nil && a.Cfg.NodeAdminUserIDs[uid]
}

func (a *App) isNodeAdmin(r *http.Request) bool {
	uid, ok := httpx.AuthedUserID(r)
	return ok && (a.isListedAdmin(uid) || a.isSuperAdmin(r.Context(), uid))
}

package collab

import (
	"encoding/json"
	"net/http"
	"strings"

	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
)

// Only the author can offer a published app to a team. A grant to run
// someone else's app is not a right to republish it.
func (s *session) templates(_ *http.Request) (any, error) {
	if s.role == "viewer" {
		return []object{}, nil
	}
	return s.list(`SELECT t.id,v.version,v.name FROM ai_templates t JOIN ai_template_versions v
 ON v.template_id=t.id AND v.user_id=t.author_id
 AND v.version=(SELECT MAX(h.version) FROM ai_template_versions h WHERE h.template_id=t.id)
 WHERE t.author_id=? AND t.category='board_recipe' AND JSON_UNQUOTE(JSON_EXTRACT(v.workflow_json,'$.publication'))='published'
 ORDER BY t.id DESC`, s.uid)
}

func (s *session) captureTemplate(wid int64, in instanceInput) (object, error) {
	recipeID := strings.TrimPrefix(in.AppID, "tpl:")
	template, ok := pubid.Parse(strings.TrimPrefix(recipeID, "tpl_"))
	if !ok || in.Path != "/apps/t/"+recipeID || in.TemplateVersion <= 0 {
		return nil, invalid("请确认要共享的已发布应用版本")
	}
	var raw []byte
	var name string
	if err := s.row(`SELECT v.workflow_json,v.name FROM ai_templates t JOIN ai_template_versions v
 ON v.template_id=t.id AND v.user_id=t.author_id WHERE t.id=? AND t.author_id=? AND t.category='board_recipe' AND v.version=?
 AND v.version=(SELECT MAX(h.version) FROM ai_template_versions h WHERE h.template_id=t.id) FOR SHARE`, template, s.uid, in.TemplateVersion).Scan(&raw, &name); err != nil {
		return nil, err
	}
	var src object
	if len(raw) > 2<<20 || json.Unmarshal(raw, &src) != nil || src["publication"] != "published" {
		return nil, denied
	}
	nodes, ok := src["nodes"].([]any)
	_, inputs := src["inputs"].([]any)
	if !ok || len(nodes) == 0 || !inputs || src["canvasOnly"] != nil && src["canvasOnly"] != "" {
		return nil, invalid("请在画布中使用此应用")
	}
	// Keep only the app definition. Library identifiers, personal defaults
	// and unrelated metadata stay with the author.
	copy := object{"name": name, "publication": "published"}
	for _, key := range []string{"inputs", "nodes", "form", "desc", "hint", "category"} {
		if v, exists := src[key]; exists {
			copy[key] = v
		}
	}
	if err := s.capture(wid, copy); err != nil {
		return nil, err
	}
	return copy, nil
}

func (s *session) template(r *http.Request) (any, error) {
	w, err := s.work(pathID(r))
	if err != nil {
		return nil, err
	}
	m, err := s.one(`SELECT app_id,template_version AS version,template_json AS recipe_json FROM ai_work_instances
 WHERE work_id=? AND id=? AND template_json IS NOT NULL`, w.id, httpx.PathInt64(r, "instance"))
	if err != nil {
		return nil, err
	}
	s.signRecord(m)
	return m, nil
}

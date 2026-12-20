package handlers

import (
	"context"
	"database/sql"
	_ "embed"
	"encoding/json"
	"io"
	"math"
	"net/http"
	"regexp"

	"creator-backend/internal/httpx"
	"github.com/go-sql-driver/mysql"
)

//go:embed node_defaults.json
var nodeRulesJSON []byte
var nodeRules map[string]map[string]any
var modelCode = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_./:@+-]{0,190}$`)

func init() {
	if err := json.Unmarshal(nodeRulesJSON, &nodeRules); err != nil {
		panic(err)
	}
}

type viralModeConfig struct {
	DefaultModel  string   `json:"default_model,omitempty"`
	AllowedModels []string `json:"allowed_models,omitempty"`
}

type creationDefaults struct {
	Models     map[string]string          `json:"models"`
	Nodes      map[string]map[string]any  `json:"nodes"`
	ViralModes map[string]viralModeConfig `json:"viral_modes,omitempty"`
	Revision   int64                      `json:"revision"`
}

func validNodeParam(rule, value any) bool {
	switch r := rule.(type) {
	case string:
		switch r {
		case "model":
			s, ok := value.(string)
			return ok && modelCode.MatchString(s)
		case "toggle":
			_, ok := value.(bool)
			return ok
		}
	case []any:
		for _, v := range r {
			if v == value {
				return true
			}
		}
	case map[string]any:
		n, ok := value.(float64)
		min := r["min"].(float64)
		if !ok || n < min || n > r["max"].(float64) {
			return false
		}
		steps := (n - min) / r["step"].(float64)
		return math.Abs(steps-math.Round(steps)) < 1e-7
	}
	return false
}
func (d creationDefaults) valid() bool {
	return d.validFor(true)
}

func (d creationDefaults) validFor(platform bool) bool {
	if d.Nodes == nil || d.Models == nil || d.Revision < 0 {
		return false
	}
	for k, v := range d.Models {
		switch k {
		case "image", "video", "text", "vision", "agent", "speech", "lipsync", "voice_clone", "voice_design", "dubbing":
		default:
			return false
		}
		if !modelCode.MatchString(v) {
			return false
		}
	}
	for tool, params := range d.Nodes {
		rules, ok := nodeRules[tool]
		if !ok || params == nil {
			return false
		}
		for k, v := range params {
			if !validNodeParam(rules[k], v) {
				return false
			}
		}
	}
	if len(d.ViralModes) > 0 {
		if !platform {
			return false
		}
		for mode, cfg := range d.ViralModes {
			if mode != "direct_edit" && mode != "remake" {
				return false
			}
			if cfg.DefaultModel != "" && !modelCode.MatchString(cfg.DefaultModel) {
				return false
			}
			if len(cfg.AllowedModels) > 64 {
				return false
			}
			seen := make(map[string]bool, len(cfg.AllowedModels))
			for _, m := range cfg.AllowedModels {
				if !modelCode.MatchString(m) || seen[m] {
					return false
				}
				seen[m] = true
			}
			if cfg.DefaultModel != "" && len(cfg.AllowedModels) > 0 && !seen[cfg.DefaultModel] {
				return false
			}
		}
	}
	return true
}

func (a *App) isSuperAdmin(ctx context.Context, uid int64) bool {
	if a.Cfg == nil || a.Cfg.AuthMode != "jwt" || uid <= 0 || a.DB == nil {
		return false
	}
	var found bool
	return a.DB.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM ai_bm_account WHERE singleton=1 AND user_id=?)", uid).Scan(&found) == nil && found
}

func (a *App) creationSettings(ctx context.Context, uid int64) map[string]creationDefaults {
	rows, err := a.DB.QueryContext(ctx, "SELECT scope_user_id,config_json,revision FROM ai_creation_defaults WHERE scope_user_id IN (0,?)", uid)
	if err != nil {
		return nil
	}
	defer rows.Close()
	empty := creationDefaults{Models: map[string]string{}, Nodes: map[string]map[string]any{}}
	result := map[string]creationDefaults{"personal": empty, "platform": empty}
	for rows.Next() {
		var raw []byte
		var id, revision int64
		var d creationDefaults
		if rows.Scan(&id, &raw, &revision) != nil || json.Unmarshal(raw, &d) != nil {
			return nil
		}
		d.Revision = revision
		scope := "personal"
		if id == 0 {
			scope = "platform"
		}
		result[scope] = d
	}
	if rows.Err() != nil {
		return nil
	}
	return result
}
func (a *App) saveCreationDefaults(platform bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		uid, ok := httpx.AuthedUserID(r)
		if !ok || (platform && !a.isSuperAdmin(ctx, uid)) {
			httpx.Error(w, "forbidden", 403)
			return
		}
		scope := uid
		if platform {
			scope = 0
		}
		var d creationDefaults
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32768))
		decoder.DisallowUnknownFields()
		if decoder.Decode(&d) != nil || decoder.Decode(new(any)) != io.EOF || !d.validFor(platform) {
			httpx.Error(w, "invalid_defaults", 422)
			return
		}
		raw, _ := json.Marshal(d)
		var res sql.Result
		var err error
		if d.Revision == 0 {
			res, err = a.DB.ExecContext(ctx, "INSERT INTO ai_creation_defaults(scope_user_id,config_json,changed_by) VALUES(?,?,?)", scope, raw, uid)
		} else {
			res, err = a.DB.ExecContext(ctx, "UPDATE ai_creation_defaults SET config_json=?,changed_by=?,revision=revision+1 WHERE scope_user_id=? AND revision=?", raw, uid, scope, d.Revision)
		}
		if e, ok := err.(*mysql.MySQLError); ok && e.Number == 1062 {
			httpx.Error(w, "defaults_changed", 409)
			return
		}
		if err != nil {
			httpx.Error(w, "save_failed", 500)
			return
		}
		if n, _ := res.RowsAffected(); n != 1 {
			httpx.Error(w, "defaults_changed", 409)
			return
		}
		d.Revision++
		httpx.OK(w, d)
	}
}

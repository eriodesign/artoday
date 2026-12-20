package skills

import (
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"creator-backend/internal/pubid"
)

const (
	ScopeSystem = "system"
	ScopeUser   = "user"

	TriggerAuto   = "auto"
	TriggerAlways = "always"
	TriggerManual = "manual"

	NameMax         = 120
	SlugMax         = 80
	DescMax         = 500
	InstructionsMax = 32000
	TriggersMax     = 16
	TriggerItemMax  = 32
	ExamplesMax     = 6
	ExampleItemMax  = 300
	UserSkillsMax   = 100
)

type CategoryOption struct {
	Key   string `json:"key"`
	Label string `json:"label"`
}

var Categories = []CategoryOption{
	{Key: "ecommerce", Label: "电商视觉"},
	{Key: "fashion", Label: "服装棚拍"},
	{Key: "video", Label: "短视频"},
	{Key: "film", Label: "影视制作"},
	{Key: "design", Label: "品牌设计"},
	{Key: "photography", Label: "摄影提示词"},
	{Key: "copywriting", Label: "文案策划"},
	{Key: "workflow", Label: "工作流"},
	{Key: "general", Label: "通用"},
}

var validCategorySet = func() map[string]bool {
	m := make(map[string]bool, len(Categories))
	for _, c := range Categories {
		m[c.Key] = true
	}
	return m
}()

// SkillConfig carries optional runtime defaults a skill recommends when active.
type SkillConfig struct {
	PreferredMode string `json:"preferred_mode,omitempty"` // agent | image | video | text
	AspectRatio   string `json:"aspect_ratio,omitempty"`
	Resolution    string `json:"resolution,omitempty"`
	Count         int    `json:"count,omitempty"`
	Duration      int    `json:"duration,omitempty"`
	ImageModel    string `json:"image_model,omitempty"`
	VideoModel    string `json:"video_model,omitempty"`
	TextStyle     string `json:"text_style,omitempty"`
}

// Skill represents either a platform system skill or an account-level user skill,
// enriched with the requesting user's effective enabled/pinned state.
type Skill struct {
	ID            pubid.ID    `json:"id"`
	Scope         string      `json:"scope"` // system | user
	OwnerID       int64       `json:"-"`
	Slug          string      `json:"slug"`
	Name          string      `json:"name"`
	Description   string      `json:"description"`
	Category      string      `json:"category"`
	Instructions  string      `json:"instructions"`
	TriggerMode   string      `json:"trigger_mode"` // auto | always | manual
	Triggers      []string    `json:"triggers"`
	Examples      []string    `json:"examples"`
	Config        SkillConfig `json:"config"`
	Enabled       bool        `json:"enabled"`        // effective enabled for current user
	GlobalEnabled bool        `json:"global_enabled"` // raw DB enabled flag (relevant for system skills)
	Pinned        bool        `json:"pinned"`
	SortOrder     int         `json:"sort_order"`
	UseCount      int         `json:"use_count"`
	Version       int         `json:"version"`
	Editable      bool        `json:"editable"` // true if current caller can edit/delete
	CreatedAt     string      `json:"created_at"`
	UpdatedAt     string      `json:"updated_at"`
}

// UpsertInput is the validated payload used when creating or updating a skill.
type UpsertInput struct {
	Slug         string
	Name         string
	Description  string
	Category     string
	Instructions string
	TriggerMode  string
	Triggers     []string
	Examples     []string
	Config       SkillConfig
	Enabled      *bool
	SortOrder    *int
}

type ValidationError struct {
	Code   string
	Msg    string
	Status int
}

func (e *ValidationError) Error() string { return e.Msg }

func BadInput(code, msg string) error {
	return &ValidationError{Code: code, Msg: msg, Status: http.StatusUnprocessableEntity}
}

func Conflict(code, msg string) error {
	return &ValidationError{Code: code, Msg: msg, Status: http.StatusConflict}
}

func NotFound(msg string) error {
	return &ValidationError{Code: "skill_not_found", Msg: msg, Status: http.StatusNotFound}
}

func Forbidden(msg string) error {
	return &ValidationError{Code: "forbidden", Msg: msg, Status: http.StatusForbidden}
}

func AsValidationError(err error) (*ValidationError, bool) {
	var ve *ValidationError
	if errors.As(err, &ve) {
		return ve, true
	}
	return nil, false
}

var slugValidRe = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{1,79}$`)

// NormalizeSlug cleans a candidate slug into lowercase kebab-case ASCII.
func NormalizeSlug(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	s = strings.TrimPrefix(s, "/")
	var b strings.Builder
	lastSep := false
	for _, r := range s {
		switch {
		case (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9'):
			b.WriteRune(r)
			lastSep = false
		case r == '-' || r == '_' || r == ' ' || r == '.' || r == '/':
			if b.Len() > 0 && !lastSep {
				if r == '_' {
					b.WriteByte('_')
				} else {
					b.WriteByte('-')
				}
				lastSep = true
			}
		default:
			if unicode.IsSpace(r) && b.Len() > 0 && !lastSep {
				b.WriteByte('-')
				lastSep = true
			}
		}
		if b.Len() >= SlugMax {
			break
		}
	}
	out := strings.Trim(b.String(), "-_")
	if len(out) > SlugMax {
		out = strings.TrimRight(out[:SlugMax], "-_")
	}
	return out
}

// ValidateAndNormalize checks and sanitizes UpsertInput. If Slug is empty, it
// derives one from Name or falls back to fallbackSlug.
func ValidateAndNormalize(in UpsertInput, fallbackSlug string) (UpsertInput, error) {
	out := in
	out.Name = strings.TrimSpace(out.Name)
	if out.Name == "" {
		return out, BadInput("skill_name_required", "请填写 Skill 名称")
	}
	if utf8.RuneCountInString(out.Name) > NameMax {
		return out, BadInput("skill_name_too_long", "Skill 名称最多 120 字")
	}

	out.Slug = NormalizeSlug(out.Slug)
	if out.Slug == "" {
		out.Slug = NormalizeSlug(out.Name)
	}
	if out.Slug == "" {
		out.Slug = NormalizeSlug(fallbackSlug)
	}
	if len(out.Slug) < 2 {
		if fallbackSlug != "" {
			out.Slug = NormalizeSlug(fallbackSlug)
		}
	}
	if !slugValidRe.MatchString(out.Slug) {
		return out, BadInput("invalid_skill_slug", "指令标识需为 2-80 位小写字母、数字、连字符或下划线（以字母或数字开头）")
	}

	out.Description = strings.TrimSpace(out.Description)
	if utf8.RuneCountInString(out.Description) > DescMax {
		return out, BadInput("skill_desc_too_long", "简介最多 500 字")
	}

	out.Instructions = strings.TrimSpace(out.Instructions)
	if out.Instructions == "" {
		return out, BadInput("skill_instructions_required", "Skill 规范内容不能为空")
	}
	if utf8.RuneCountInString(out.Instructions) > InstructionsMax {
		return out, BadInput("skill_instructions_too_long", "Skill 规范内容最多 32000 字")
	}
	if out.Description == "" {
		// Derive concise fallback description from first non-heading line
		out.Description = deriveDescription(out.Instructions)
	}

	cat := strings.ToLower(strings.TrimSpace(out.Category))
	if !validCategorySet[cat] {
		cat = "general"
	}
	out.Category = cat

	tm := strings.ToLower(strings.TrimSpace(out.TriggerMode))
	switch tm {
	case TriggerAuto, TriggerAlways, TriggerManual:
	default:
		tm = TriggerAuto
	}
	out.TriggerMode = tm

	out.Triggers = sanitizeList(out.Triggers, TriggersMax, TriggerItemMax, true)
	out.Examples = sanitizeList(out.Examples, ExamplesMax, ExampleItemMax, false)
	out.Config = sanitizeConfig(out.Config)

	return out, nil
}

func deriveDescription(instructions string) string {
	for _, line := range strings.Split(instructions, "\n") {
		s := strings.TrimSpace(strings.TrimLeft(strings.TrimSpace(line), "#>-*• "))
		if s == "" {
			continue
		}
		r := []rune(s)
		if len(r) > 120 {
			return string(r[:120]) + "…"
		}
		return s
	}
	return ""
}

func sanitizeList(raw []string, maxItems, maxRunes int, stripHash bool) []string {
	out := make([]string, 0, len(raw))
	seen := map[string]bool{}
	for _, it := range raw {
		s := strings.TrimSpace(it)
		if stripHash {
			s = strings.TrimSpace(strings.TrimPrefix(s, "#"))
		}
		if s == "" {
			continue
		}
		r := []rune(s)
		if len(r) > maxRunes {
			s = string(r[:maxRunes])
		}
		key := strings.ToLower(s)
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, s)
		if len(out) >= maxItems {
			break
		}
	}
	return out
}

func sanitizeConfig(c SkillConfig) SkillConfig {
	c.PreferredMode = strings.ToLower(strings.TrimSpace(c.PreferredMode))
	switch c.PreferredMode {
	case "", "agent", "image", "video", "text":
	default:
		c.PreferredMode = ""
	}
	c.AspectRatio = strings.TrimSpace(c.AspectRatio)
	c.Resolution = strings.TrimSpace(c.Resolution)
	c.ImageModel = strings.TrimSpace(c.ImageModel)
	c.VideoModel = strings.TrimSpace(c.VideoModel)
	c.TextStyle = strings.TrimSpace(c.TextStyle)
	if c.Count < 0 {
		c.Count = 0
	} else if c.Count > 4 {
		c.Count = 4
	}
	if c.Duration < 0 {
		c.Duration = 0
	} else if c.Duration > 15 {
		c.Duration = 15
	}
	return c
}

// ParseStringSliceField accepts JSON array, comma-separated string, or newline string.
func ParseStringSliceField(v any, splitCommas bool) []string {
	var raw []string
	switch x := v.(type) {
	case nil:
		return []string{}
	case []string:
		return x
	case []any:
		for _, it := range x {
			if s, ok := it.(string); ok {
				raw = append(raw, s)
			}
		}
	case string:
		if splitCommas {
			raw = strings.FieldsFunc(x, func(r rune) bool {
				return r == ',' || r == '，' || r == '、' || r == '\n' || r == '\r'
			})
		} else {
			raw = strings.Split(strings.ReplaceAll(x, "\r\n", "\n"), "\n")
		}
	}
	return raw
}

func ParseConfigMap(v any) SkillConfig {
	var c SkillConfig
	if v == nil {
		return c
	}
	b, err := json.Marshal(v)
	if err != nil {
		return c
	}
	_ = json.Unmarshal(b, &c)
	return sanitizeConfig(c)
}

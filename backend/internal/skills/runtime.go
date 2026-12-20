package skills

import (
	"context"
	"database/sql"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"sync"
)

const (
	maxActiveSkills     = 5
	maxAutoMatchSkills  = 2
	maxTotalInstrRunes  = 16000
	maxSingleInstrRunes = 6000
)

// ActiveSkill binds a Skill with why it was activated during this turn.
type ActiveSkill struct {
	Skill  Skill
	Reason string // selected | slash | always | auto_matched | dynamic
}

// TurnSkills holds the resolved runtime skill context for one agent turn.
type TurnSkills struct {
	mu          sync.Mutex
	Active      []ActiveSkill
	Catalog     []Skill          // remaining enabled auto skills (progressive disclosure)
	BySlug      map[string]Skill // all enabled skills by lowercase slug (user overrides system)
	CleanPrompt string           // user prompt with leading /slug command stripped if matched
	activeIDs   map[int64]bool
	usedIDs     map[int64]bool
}

var slashTokenRe = regexp.MustCompile(`(?:^|\s)/([a-zA-Z0-9][a-zA-Z0-9_-]{1,79})\b`)

// ResolveForTurn loads the user's effective enabled skills (system + user),
// matches explicit skill_ids, inline /slug commands, always-on skills, and
// auto trigger-keyword matches, and builds a progressive-disclosure catalog
// for the remaining auto skills.
func ResolveForTurn(ctx context.Context, db *sql.DB, userID int64, explicitIDs []int64, userText string) *TurnSkills {
	ts := &TurnSkills{
		BySlug:      map[string]Skill{},
		CleanPrompt: strings.TrimSpace(userText),
		activeIDs:   map[int64]bool{},
		usedIDs:     map[int64]bool{},
	}
	if db == nil || userID <= 0 {
		return ts
	}

	all, err := ListForUser(ctx, db, userID, ListFilter{
		Scope:       "all",
		OnlyEnabled: true,
	})
	if err != nil || len(all) == 0 {
		return ts
	}

	return ResolveFromList(all, explicitIDs, userText)
}

// ResolveFromList is the pure, DB-free resolver (also ideal for unit testing).
func ResolveFromList(all []Skill, explicitIDs []int64, userText string) *TurnSkills {
	ts := &TurnSkills{
		BySlug:      map[string]Skill{},
		CleanPrompt: strings.TrimSpace(userText),
		activeIDs:   map[int64]bool{},
		usedIDs:     map[int64]bool{},
	}
	if len(all) == 0 {
		return ts
	}

	byID := make(map[int64]Skill, len(all))
	// Populate BySlug: user-level skills override system-level skills on slug collision!
	for _, sk := range all {
		if !sk.Enabled {
			continue
		}
		byID[sk.ID.Int64()] = sk
		key := strings.ToLower(sk.Slug)
		prev, exists := ts.BySlug[key]
		if !exists || (prev.Scope == ScopeSystem && sk.Scope == ScopeUser) {
			ts.BySlug[key] = sk
		}
	}

	addActive := func(sk Skill, reason string) bool {
		id := sk.ID.Int64()
		if ts.activeIDs[id] || len(ts.Active) >= maxActiveSkills {
			return false
		}
		ts.activeIDs[id] = true
		ts.usedIDs[id] = true
		ts.Active = append(ts.Active, ActiveSkill{Skill: sk, Reason: reason})
		return true
	}

	// 1. Explicitly selected skills from UI chips / API payload
	for _, id := range explicitIDs {
		if sk, ok := byID[id]; ok {
			addActive(sk, "selected")
		}
	}

	// 2. Inline /slug command invocations in userText
	matchedSlashes := map[string]bool{}
	for _, m := range slashTokenRe.FindAllStringSubmatch(userText, -1) {
		slug := strings.ToLower(m[1])
		if sk, ok := ts.BySlug[slug]; ok {
			addActive(sk, "slash")
			matchedSlashes[slug] = true
		}
	}
	if len(matchedSlashes) > 0 {
		ts.CleanPrompt = stripMatchedSlashes(userText, matchedSlashes)
	}

	// 3. Always-on skills
	for _, sk := range all {
		if sk.Enabled && sk.TriggerMode == TriggerAlways {
			addActive(sk, "always")
		}
	}

	// 4. Keyword auto-matching for `auto` skills
	lowerPrompt := strings.ToLower(ts.CleanPrompt)
	if lowerPrompt != "" {
		type scored struct {
			sk    Skill
			score int
		}
		var hits []scored
		for _, sk := range all {
			if !sk.Enabled || sk.TriggerMode != TriggerAuto || ts.activeIDs[sk.ID.Int64()] {
				continue
			}
			score := matchTriggerScore(sk, lowerPrompt)
			if score > 0 {
				hits = append(hits, scored{sk: sk, score: score})
			}
		}
		sort.SliceStable(hits, func(i, j int) bool {
			if hits[i].score != hits[j].score {
				return hits[i].score > hits[j].score
			}
			// Prefer user-level skill over system skill when score ties
			if hits[i].sk.Scope != hits[j].sk.Scope {
				return hits[i].sk.Scope == ScopeUser
			}
			return hits[i].sk.SortOrder < hits[j].sk.SortOrder
		})
		added := 0
		for _, h := range hits {
			if added >= maxAutoMatchSkills {
				break
			}
			if addActive(h.sk, "auto_matched") {
				added++
			}
		}
	}

	// 5. Progressive-disclosure catalog: remaining enabled auto skills (deduped by slug, user wins)
	seenCatalogSlug := map[string]bool{}
	for _, sk := range all {
		if !sk.Enabled || sk.TriggerMode != TriggerAuto {
			continue
		}
		if ts.activeIDs[sk.ID.Int64()] {
			continue
		}
		key := strings.ToLower(sk.Slug)
		if seenCatalogSlug[key] {
			continue
		}
		// Only advertise the effective winning skill for this slug
		if winner, ok := ts.BySlug[key]; ok && winner.ID.Int64() != sk.ID.Int64() {
			continue
		}
		seenCatalogSlug[key] = true
		ts.Catalog = append(ts.Catalog, sk)
	}

	return ts
}

func matchTriggerScore(sk Skill, lowerPrompt string) int {
	score := 0
	for _, kw := range sk.Triggers {
		k := strings.ToLower(strings.TrimSpace(kw))
		if len([]rune(k)) < 2 {
			continue
		}
		if strings.Contains(lowerPrompt, k) {
			// Longer trigger phrases are more specific -> higher score
			score += 10 + len([]rune(k))
		}
	}
	// Also match explicit skill name mention
	name := strings.ToLower(strings.TrimSpace(sk.Name))
	if len([]rune(name)) >= 3 && strings.Contains(lowerPrompt, name) {
		score += 20
	}
	return score
}

func stripMatchedSlashes(text string, slugs map[string]bool) string {
	out := slashTokenRe.ReplaceAllStringFunc(text, func(tok string) string {
		trimmed := strings.TrimSpace(tok)
		slug := strings.ToLower(strings.TrimPrefix(trimmed, "/"))
		if slugs[slug] {
			if strings.HasPrefix(tok, " ") || strings.HasPrefix(tok, "\t") || strings.HasPrefix(tok, "\n") {
				return " "
			}
			return ""
		}
		return tok
	})
	return strings.TrimSpace(out)
}

// ActivateBySlug dynamically loads a skill mid-turn (called by the Agent's
// `activate_skill` tool) and returns the activated skill.
func (t *TurnSkills) ActivateBySlug(slug string) (Skill, bool) {
	if t == nil {
		return Skill{}, false
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	key := strings.ToLower(strings.TrimPrefix(strings.TrimSpace(slug), "/"))
	sk, ok := t.BySlug[key]
	if !ok {
		return Skill{}, false
	}
	id := sk.ID.Int64()
	if !t.activeIDs[id] {
		t.activeIDs[id] = true
		t.usedIDs[id] = true
		t.Active = append(t.Active, ActiveSkill{Skill: sk, Reason: "dynamic"})
		// Remove from catalog
		nextCat := t.Catalog[:0]
		for _, c := range t.Catalog {
			if c.ID.Int64() != id {
				nextCat = append(nextCat, c)
			}
		}
		t.Catalog = nextCat
	}
	return sk, true
}

// HasActive returns true if at least one skill is active.
func (t *TurnSkills) HasActive() bool {
	if t == nil {
		return false
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	return len(t.Active) > 0
}

// HasExplicit returns true if the user explicitly selected or /invoked a skill.
func (t *TurnSkills) HasExplicit() bool {
	if t == nil {
		return false
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	for _, a := range t.Active {
		if a.Reason == "selected" || a.Reason == "slash" {
			return true
		}
	}
	return false
}

// ActiveIDs returns raw int64 IDs of active skills (for async use_count bump).
func (t *TurnSkills) ActiveIDs() []int64 {
	if t == nil {
		return nil
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	out := make([]int64, 0, len(t.Active))
	for _, a := range t.Active {
		out = append(out, a.Skill.ID.Int64())
	}
	return out
}

// EventPayload returns the compact JSON-safe list emitted via AG-UI CUSTOM("skills").
func (t *TurnSkills) EventPayload() map[string]any {
	if t == nil {
		return map[string]any{"items": []any{}}
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	items := make([]map[string]any, 0, len(t.Active))
	for _, a := range t.Active {
		items = append(items, map[string]any{
			"id":     a.Skill.ID,
			"slug":   a.Skill.Slug,
			"name":   a.Skill.Name,
			"scope":  a.Skill.Scope,
			"reason": a.Reason,
		})
	}
	return map[string]any{"items": items}
}

// ActiveNamesSummary returns a short human-readable string like "电商主图全案专家、品牌海报总监".
func (t *TurnSkills) ActiveNamesSummary() string {
	if t == nil {
		return ""
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if len(t.Active) == 0 {
		return ""
	}
	names := make([]string, 0, len(t.Active))
	for _, a := range t.Active {
		names = append(names, a.Skill.Name)
	}
	return strings.Join(names, "、")
}

// An upstream system document carries its own front matter. Keep the normal
// limits for custom skills and reserve a separate bounded budget for the full
// film originals. The largest pinned document is 7,732 code points.
func (s Skill) isFilmSource() bool {
	return s.Scope == ScopeSystem && s.Category == "film" && strings.HasPrefix(s.Instructions, "---\nname: "+s.Slug+"\n") && len([]rune(s.Instructions)) <= 8000
}

// BuildPromptSection generates the system prompt section for Agent & Text modes:
//   - Full instructions of every active skill (respecting char budget)
//   - Compact 1-line index of remaining `auto` skills (callable via `activate_skill`)
func (t *TurnSkills) BuildPromptSection(includeCatalog bool) string {
	if t == nil {
		return ""
	}
	t.mu.Lock()
	defer t.mu.Unlock()

	if len(t.Active) == 0 && (!includeCatalog || len(t.Catalog) == 0) {
		return ""
	}

	var b strings.Builder
	if len(t.Active) > 0 {
		b.WriteString("\n\n## 已激活的 Skill 技能规范（请严格遵循以下专业流程与标准）\n")
		usedRunes := 0
		for _, a := range t.Active {
			scopeLabel := "平台系统"
			if a.Skill.Scope == ScopeUser {
				scopeLabel = "用户自定义"
			}
			if a.Skill.isFilmSource() {
				b.WriteString(fmt.Sprintf("\n### Skill：%s（/%s · %s）\n", a.Skill.Name, a.Skill.Slug, scopeLabel))
				b.WriteString(a.Skill.Instructions + "\n")
				continue
			}
			instr := trimRunes(a.Skill.Instructions, maxSingleInstrRunes)
			if usedRunes+len([]rune(instr)) > maxTotalInstrRunes {
				remain := maxTotalInstrRunes - usedRunes
				if remain < 300 {
					continue
				}
				instr = trimRunes(instr, remain)
			}
			usedRunes += len([]rune(instr))
			b.WriteString(fmt.Sprintf("\n### Skill：%s（/%s · %s）\n", a.Skill.Name, a.Skill.Slug, scopeLabel))
			if cfgHint := formatConfigHint(a.Skill.Config); cfgHint != "" {
				b.WriteString("推荐默认规格：" + cfgHint + "\n")
			}
			b.WriteString(instr + "\n")
		}
	}

	if includeCatalog && len(t.Catalog) > 0 {
		b.WriteString("\n\n## 可按需加载的 Skill 目录\n")
		b.WriteString("如果用户需求与以下某个 Skill 高度契合，请先调用 `activate_skill` 工具加载它的完整规范后再执行（零积分开销）：\n")
		for _, sk := range t.Catalog {
			scopeLabel := "系统"
			if sk.Scope == ScopeUser {
				scopeLabel = "个人"
			}
			b.WriteString(fmt.Sprintf("- `%s`（%s · %s）：%s\n", sk.Slug, sk.Name, scopeLabel, trimRunes(sk.Description, 140)))
		}
	}

	return b.String()
}

// BuildEnhanceGuidance produces concise visual prompt guidance from active
// skills for direct Image/Video prompt enhancement.
func (t *TurnSkills) BuildEnhanceGuidance() string {
	if t == nil {
		return ""
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if len(t.Active) == 0 {
		return ""
	}
	var b strings.Builder
	b.WriteString("\n\nFollow the active creative skill guidelines below closely when crafting the prompt:\n")
	for _, a := range t.Active {
		instructions := a.Skill.Instructions
		if !a.Skill.isFilmSource() {
			instructions = trimRunes(instructions, 2000)
		}
		b.WriteString(fmt.Sprintf("\n[Skill: %s]\n%s\n", a.Skill.Name, instructions))
	}
	return b.String()
}

// PreferredDefaults returns the highest-priority non-empty config defaults from
// active skills (explicitly selected skills take precedence).
func (t *TurnSkills) PreferredDefaults() SkillConfig {
	var out SkillConfig
	if t == nil {
		return out
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	for _, a := range t.Active {
		c := a.Skill.Config
		if out.PreferredMode == "" && c.PreferredMode != "" {
			out.PreferredMode = c.PreferredMode
		}
		if out.AspectRatio == "" && c.AspectRatio != "" {
			out.AspectRatio = c.AspectRatio
		}
		if out.Resolution == "" && c.Resolution != "" {
			out.Resolution = c.Resolution
		}
		if out.Count == 0 && c.Count > 0 {
			out.Count = c.Count
		}
		if out.Duration == 0 && c.Duration > 0 {
			out.Duration = c.Duration
		}
		if out.ImageModel == "" && c.ImageModel != "" {
			out.ImageModel = c.ImageModel
		}
		if out.VideoModel == "" && c.VideoModel != "" {
			out.VideoModel = c.VideoModel
		}
		if out.TextStyle == "" && c.TextStyle != "" {
			out.TextStyle = c.TextStyle
		}
	}
	return out
}

func formatConfigHint(c SkillConfig) string {
	var parts []string
	if c.AspectRatio != "" {
		parts = append(parts, "画幅 "+c.AspectRatio)
	}
	if c.Resolution != "" {
		parts = append(parts, "清晰度 "+c.Resolution)
	}
	if c.Count > 0 {
		parts = append(parts, fmt.Sprintf("张数 %d", c.Count))
	}
	if c.Duration > 0 {
		parts = append(parts, fmt.Sprintf("时长 %ds", c.Duration))
	}
	if c.TextStyle != "" {
		parts = append(parts, "字体风格 "+c.TextStyle)
	}
	return strings.Join(parts, " · ")
}

func trimRunes(s string, max int) string {
	r := []rune(strings.TrimSpace(s))
	if len(r) <= max {
		return string(r)
	}
	return string(r[:max]) + "…"
}

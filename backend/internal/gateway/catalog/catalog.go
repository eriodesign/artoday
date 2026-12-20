// Package catalog is the gateway's model registry: which models exist, which
// provider serves them, what they can do, what they cost, and which job
// (role) each one is preferred for.
package catalog

import (
	_ "embed"
	"fmt"
	"math"
	"os"
	"slices"
	"strings"

	"gopkg.in/yaml.v3"
)

//go:embed models.yaml
var defaultRegistry []byte

// Provider is one upstream service. A provider is enabled when its key
// variable is set (or it needs no key).
type Provider struct {
	KeyEnv     string `yaml:"key_env"`
	BaseURLEnv string `yaml:"base_url_env"`
	BaseURL    string `yaml:"base_url"`
	NoKey      bool   `yaml:"no_key"`
	// DisplayName is shown to users for a hosted gateway in remote mode.
	DisplayName string `yaml:"display_name"`
	// Default automatic image routes on that hosted gateway (remote mode).
	ImagePrimary  string `yaml:"image_primary"`
	ImageFallback string `yaml:"image_fallback"`
}

// Model is one catalog entry. Code is the unique id clients send as `model`.
type Model struct {
	Code         string         `yaml:"code"`
	Provider     string         `yaml:"provider"`
	Upstream     string         `yaml:"upstream"`
	Modality     string         `yaml:"modality"`
	Family       string         `yaml:"family"`
	Vendor       string         `yaml:"vendor"`
	DisplayName  string         `yaml:"display_name"`
	Capabilities []string       `yaml:"capabilities"`
	AspectRatios []string       `yaml:"aspect_ratios"`
	Resolutions  []string       `yaml:"resolutions"`
	Durations    []int          `yaml:"durations"`
	MaxRefs      int            `yaml:"max_refs"`
	MaxSeconds   int            `yaml:"max_seconds"`
	MediaTool    string         `yaml:"media_tool"`
	Pricing      Pricing        `yaml:"pricing"`
	Roles        []string       `yaml:"roles"`
	Input        map[string]any `yaml:"input"`
	Output       string         `yaml:"output"`
	Options      map[string]any `yaml:"options"`
	Disabled     bool           `yaml:"disabled"`
}

// Pricing is in USD. Every field is optional.
type Pricing struct {
	PerRequest         float64            `yaml:"per_request"`
	PerImageTiers      map[string]float64 `yaml:"per_image_tiers"`
	PerSecond          float64            `yaml:"per_second"`
	PerSecondTiers     map[string]float64 `yaml:"per_second_tiers"`
	PerRefImage        float64            `yaml:"per_ref_image"`
	Per1KChars         float64            `yaml:"per_1k_chars"`
	InputPer1MTokens   float64            `yaml:"input_per_1m_tokens"`
	OutputPer1MTokens  float64            `yaml:"output_per_1m_tokens"`
	DefaultChatRequest float64            `yaml:"default_chat_request"`
}

// File is the registry file format.
type File struct {
	Providers map[string]Provider `yaml:"providers"`
	Models    []Model             `yaml:"models"`
}

// Load reads the embedded registry and merges an optional override file:
// providers are replaced by name, models by code (an override with
// `disabled: true` removes a built-in model).
func Load(overridePath string) (*File, error) {
	var base File
	if err := yaml.Unmarshal(defaultRegistry, &base); err != nil {
		return nil, fmt.Errorf("built-in model registry: %w", err)
	}
	if overridePath == "" {
		expand(&base)
		return &base, nil
	}
	raw, err := os.ReadFile(overridePath)
	if err != nil {
		return nil, err
	}
	var extra File
	if err := yaml.Unmarshal(raw, &extra); err != nil {
		return nil, fmt.Errorf("%s: %w", overridePath, err)
	}
	out := Merge(&base, &extra)
	expand(out)
	return out, nil
}

// expand resolves ${VAR} and ${VAR:-default} in upstream ids and base URLs,
// so a self-hoster can pick e.g. an OpenRouter model id without editing YAML.
func expand(f *File) {
	for i := range f.Models {
		f.Models[i].Upstream = expandEnv(f.Models[i].Upstream)
		if strings.EqualFold(f.Models[i].Upstream, "off") {
			f.Models[i].Disabled = true // e.g. OPENAI_IMAGE_MODEL=off for servers without an image API
		}
	}
	for name, p := range f.Providers {
		p.BaseURL = expandEnv(p.BaseURL)
		f.Providers[name] = p
	}
}

func expandEnv(s string) string {
	if !strings.Contains(s, "${") {
		return s
	}
	return os.Expand(s, func(v string) string {
		name, def, _ := strings.Cut(v, ":-")
		if val := strings.TrimSpace(os.Getenv(name)); val != "" {
			return val
		}
		return def
	})
}

// Merge applies extra on top of base.
func Merge(base, extra *File) *File {
	out := &File{Providers: map[string]Provider{}}
	for k, v := range base.Providers {
		out.Providers[k] = v
	}
	for k, v := range extra.Providers {
		out.Providers[k] = v
	}
	index := map[string]int{}
	for _, m := range base.Models {
		index[m.Code] = len(out.Models)
		out.Models = append(out.Models, m)
	}
	for _, m := range extra.Models {
		if i, ok := index[m.Code]; ok {
			out.Models[i] = m
			continue
		}
		index[m.Code] = len(out.Models)
		out.Models = append(out.Models, m)
	}
	return out
}

// ProviderKey returns the configured key and base URL of a provider.
func (f *File) ProviderKey(name string) (key, baseURL string, enabled bool) {
	p, ok := f.Providers[name]
	if !ok {
		return "", "", false
	}
	if p.KeyEnv != "" {
		key = strings.TrimSpace(os.Getenv(p.KeyEnv))
	}
	baseURL = p.BaseURL
	if p.BaseURLEnv != "" {
		if v := strings.TrimSpace(os.Getenv(p.BaseURLEnv)); v != "" {
			baseURL = v
		}
	}
	return key, baseURL, key != "" || p.NoKey
}

// Registry is the set of models that are actually served.
type Registry struct {
	models []Model
	byCode map[string]int
	roles  map[string][]int
}

// NewRegistry keeps the models whose provider is enabled. roleOverrides maps
// a role to a model code and takes precedence over the file.
func NewRegistry(models []Model, enabled func(provider string) bool, roleOverrides map[string]string) *Registry {
	r := &Registry{byCode: map[string]int{}, roles: map[string][]int{}}
	for _, m := range models {
		if m.Disabled || m.Code == "" || (enabled != nil && !enabled(m.Provider)) {
			continue
		}
		if _, dup := r.byCode[m.Code]; dup {
			continue
		}
		m.Modality = normalizeModality(m.Modality)
		r.byCode[m.Code] = len(r.models)
		r.models = append(r.models, m)
	}
	for i, m := range r.models {
		for _, role := range m.Roles {
			r.roles[role] = append(r.roles[role], i)
		}
	}
	for role, code := range roleOverrides {
		if i, ok := r.byCode[code]; ok {
			r.roles[role] = append([]int{i}, slices.DeleteFunc(r.roles[role], func(j int) bool { return j == i })...)
		}
	}
	return r
}

// ParseRoles reads "agent=code,edit=code2".
func ParseRoles(s string) map[string]string {
	out := map[string]string{}
	for _, part := range strings.Split(s, ",") {
		role, code, ok := strings.Cut(strings.TrimSpace(part), "=")
		if ok && strings.TrimSpace(role) != "" && strings.TrimSpace(code) != "" {
			out[strings.TrimSpace(role)] = strings.TrimSpace(code)
		}
	}
	return out
}

func (r *Registry) Models() []Model { return slices.Clone(r.models) }

func (r *Registry) Len() int { return len(r.models) }

func (r *Registry) Get(code string) (Model, bool) {
	if i, ok := r.byCode[code]; ok {
		return r.models[i], true
	}
	return Model{}, false
}

// ByRole returns the preferred model for a role.
func (r *Registry) ByRole(role string) (Model, bool) {
	if list := r.roles[role]; len(list) > 0 {
		return r.models[list[0]], true
	}
	return Model{}, false
}

// IsDefault reports whether m is the first model of its modality's default role.
func (r *Registry) IsDefault(m Model) bool {
	d, ok := r.ByRole(DefaultRole(m.Modality))
	return ok && d.Code == m.Code
}

// DefaultRole is the role that answers `<modality>/default`.
func DefaultRole(modality string) string {
	return normalizeModality(modality) + "_default"
}

// First returns the first model of a modality.
func (r *Registry) First(modality string) (Model, bool) {
	modality = normalizeModality(modality)
	for _, m := range r.models {
		if m.Modality == modality && m.MediaTool == "" {
			return m, true
		}
	}
	return Model{}, false
}

// Resolve maps a requested model to a catalog entry for an endpoint.
// kind is text, image, video or audio. Aliases (`auto`, `image/default`,
// `video/default`…) and unknown codes resolve through roles: first the
// preferred ones (e.g. image_to_video when a first frame is given), then the
// kind's default. Unknown codes are accepted so graphs saved against another
// gateway keep working; exact is false then.
func (r *Registry) Resolve(code, kind string, prefer ...string) (m Model, exact bool, ok bool) {
	code = strings.TrimSpace(code)
	if m, ok := r.Get(code); ok && kindMatches(m.Modality, kind) {
		return m, true, true
	}
	alias := code == "" || code == "auto" || strings.HasSuffix(code, "/default")
	roles := append([]string(nil), prefer...)
	if prefix, _, found := strings.Cut(code, "/"); found && strings.HasSuffix(code, "/default") && prefix != kind {
		roles = append(roles, DefaultRole(prefix))
	}
	if kind == "text" {
		roles = append(roles, "text_default", "vision_default")
	} else {
		roles = append(roles, DefaultRole(kind))
	}
	for _, role := range roles {
		if m, ok := r.ByRole(role); ok && kindMatches(m.Modality, kind) {
			return m, alias, true
		}
	}
	for _, mod := range []string{kind, "vision"} {
		if m, ok := r.First(mod); ok && (mod == kind || kind == "text") {
			return m, alias, true
		}
	}
	return Model{}, false, false
}

func kindMatches(modality, kind string) bool {
	if kind == "text" {
		return modality == "text" || modality == "vision"
	}
	return modality == kind
}

func (m Model) Has(capability string) bool { return slices.Contains(m.Capabilities, capability) }

// Quote estimates the price of one media request in USD.
func (m Model) Quote(resolution string, seconds int, refs int) float64 {
	p := m.Pricing
	res := strings.ToLower(resolution)
	price := p.PerRequest
	switch m.Modality {
	case "image":
		if v, ok := tier(p.PerImageTiers, res); ok {
			price = v
		}
	case "video":
		if seconds <= 0 {
			seconds = 5
		}
		if v, ok := tier(p.PerSecondTiers, res); ok {
			price = v * float64(seconds)
		} else if p.PerSecond > 0 {
			price = p.PerSecond * float64(seconds)
		}
	}
	price += p.PerRefImage * float64(refs)
	return math.Round(price*1e6) / 1e6
}

// ChatCost prices one chat call from token counts.
func (m Model) ChatCost(promptTokens, completionTokens int) float64 {
	p := m.Pricing
	if p.InputPer1MTokens > 0 || p.OutputPer1MTokens > 0 {
		cost := (float64(promptTokens)*p.InputPer1MTokens + float64(completionTokens)*p.OutputPer1MTokens) / 1e6
		if cost > 0 {
			return math.Round(cost*1e6) / 1e6
		}
	}
	if p.PerRequest > 0 {
		return p.PerRequest
	}
	return p.DefaultChatRequest
}

func tier(tiers map[string]float64, res string) (float64, bool) {
	if len(tiers) == 0 {
		return 0, false
	}
	if v, ok := tiers[res]; ok {
		return v, true
	}
	// Unknown or empty resolution: quote the cheapest tier.
	best, found := 0.0, false
	for _, v := range tiers {
		if !found || v < best {
			best, found = v, true
		}
	}
	return best, found
}

// Wire renders the model as a /v1/models row.
func (m Model) Wire(isDefault bool) map[string]any {
	caps := map[string]any{
		"list":                 nonNil(m.Capabilities),
		"vision":               m.Modality == "vision" || m.Has("vision"),
		"tools":                m.Has("tools"),
		"streaming":            m.Modality == "text" || m.Modality == "vision",
		"async_jobs":           m.Modality == "video" || m.Modality == "audio",
		"max_reference_images": m.MaxRefs,
		"aspect_ratios":        nonNil(m.AspectRatios),
		"resolutions":          nonNil(m.Resolutions),
		"durations":            nonNilInts(m.Durations),
	}
	if m.Modality == "video" {
		caps["max_reference_videos"] = 0
		caps["max_reference_audios"] = 0
		if m.Has("reference_video") {
			caps["max_reference_videos"] = 1
		}
	}
	if m.MaxSeconds > 0 {
		caps["max_seconds"] = m.MaxSeconds
	}
	if m.MediaTool != "" {
		caps["media_tool"] = m.MediaTool
	}
	pricing := map[string]any{"currency": "USD"}
	p := m.Pricing
	setPos := func(k string, v float64) {
		if v > 0 {
			pricing[k] = v
		}
	}
	setPos("per_request_usd", p.PerRequest)
	setPos("per_second_usd", p.PerSecond)
	setPos("per_ref_image_usd", p.PerRefImage)
	setPos("per_1000_chars_usd", p.Per1KChars)
	setPos("input_per_1m_tokens_usd", p.InputPer1MTokens)
	setPos("output_per_1m_tokens_usd", p.OutputPer1MTokens)
	if len(p.PerImageTiers) > 0 {
		pricing["per_image_tiers_usd"] = p.PerImageTiers
	}
	if len(p.PerSecondTiers) > 0 {
		pricing["per_second_tiers_usd"] = p.PerSecondTiers
	}
	if _, ok := pricing["per_request_usd"]; !ok {
		// Clients sort and estimate by a single figure; give them one.
		switch m.Modality {
		case "video":
			pricing["per_request_usd"] = m.Quote("", 5, 0)
		case "image":
			pricing["per_request_usd"] = m.Quote("", 0, 0)
		default:
			if v := m.ChatCost(2000, 800); v > 0 {
				pricing["per_request_usd"] = v
			}
		}
	}
	name := m.DisplayName
	if name == "" {
		name = m.Code
	}
	id := m.Upstream
	if id == "" {
		id = m.Code
	}
	return map[string]any{
		"id":           id,
		"code":         m.Code,
		"name":         name,
		"display_name": name,
		"owned_by":     m.Vendor,
		"vendor":       m.Vendor,
		"provider":     m.Provider,
		"family":       m.Family,
		"modality":     m.Modality,
		"is_default":   isDefault,
		"roles":        nonNil(m.Roles),
		"capabilities": caps,
		"pricing":      pricing,
	}
}

func normalizeModality(m string) string {
	m = strings.ToLower(strings.TrimSpace(m))
	switch m {
	case "image", "video", "audio", "vision", "text":
		return m
	case "":
		return "text"
	}
	return m
}

func nonNil(s []string) []string {
	if s == nil {
		return []string{}
	}
	return s
}

func nonNilInts(s []int) []int {
	if s == nil {
		return []int{}
	}
	return s
}

// Fit snaps a requested duration and aspect ratio to what the model
// supports (nearest duration; closest aspect ratio by value).
func (m Model) Fit(duration int, aspect string) (int, string) {
	if len(m.Durations) > 0 {
		best := m.Durations[0]
		for _, d := range m.Durations {
			if abs(d-duration) < abs(best-duration) {
				best = d
			}
		}
		duration = best
	}
	if len(m.AspectRatios) > 0 && aspect != "" && !slices.Contains(m.AspectRatios, aspect) {
		if want, ok := ratioValue(aspect); ok {
			best, bestDiff := "", math.Inf(1)
			for _, a := range m.AspectRatios {
				if v, ok := ratioValue(a); ok && math.Abs(math.Log(v/want)) < bestDiff {
					best, bestDiff = a, math.Abs(math.Log(v/want))
				}
			}
			if best != "" {
				aspect = best
			}
		}
	}
	return duration, aspect
}

func ratioValue(s string) (float64, bool) {
	a, b, ok := strings.Cut(s, ":")
	if !ok {
		return 0, false
	}
	var w, h float64
	if _, err := fmt.Sscan(a, &w); err != nil {
		return 0, false
	}
	if _, err := fmt.Sscan(b, &h); err != nil || w <= 0 || h <= 0 {
		return 0, false
	}
	return w / h, true
}

func abs(n int) int {
	if n < 0 {
		return -n
	}
	return n
}

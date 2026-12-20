package rustai

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"creator-backend/internal/config"
	"creator-backend/internal/storage"
)

// DefaultDisplayName is the user-facing engine name used when none is configured.
const DefaultDisplayName = config.DefaultEngineDisplayName

// Client talks directly to the live SuanXi API
// (default: https://api.suanxi.app). DisplayName is the only engine name
// that may appear in user-visible text.
type Client struct {
	BaseURL     string
	DefaultKey  string
	DisplayName string
	HTTP        *http.Client

	mediaSlots chan struct{}
	mu         sync.RWMutex
	fetching   map[[32]byte]*catalogFetch
	// Background estimates must not read another account's private prices.
	cachedModels []ModelInfo
	catalogs     map[[32]byte]catalogEntry
	healthMu     sync.Mutex
	healthCache  *HealthResponse
	healthErr    error
	healthExpiry time.Time
	healthFlight chan struct{}
	AllowModel   func(context.Context, string, string, string) error
	pollInterval time.Duration
	// SyncImages is an explicit escape hatch for older gateways. Native async tools stay async.
	SyncImages    bool
	ImagePrimary  string
	ImageFallback string
	MediaJobWait  time.Duration
}

type HealthResponse struct {
	Status     string `json:"status"`
	Service    string `json:"service"`
	APIVersion string `json:"api_version"`
	LatencyMS  int64  `json:"latency_ms"`
}

type ModelInfo struct {
	Deprecated               bool     `json:"deprecated,omitempty"`
	MediaTool                string   `json:"media_tool,omitempty"`
	MaxSeconds               int      `json:"max_seconds,omitempty"`
	ID                       string   `json:"id"`
	Code                     string   `json:"code"` // unique; send this as `model` to target one exact entry
	DisplayName              string   `json:"display_name"`
	Channel                  string   `json:"channel,omitempty"`
	Provider                 string   `json:"provider"`
	Vendor                   string   `json:"vendor"`
	Modality                 string   `json:"modality"` // text | vision | image | video
	Pricing                  Pricing  `json:"pricing"`
	PriceSource              string   `json:"price_source"`
	EstimatedUSD             float64  `json:"estimated_usd"`
	MaxRefs                  int      `json:"max_refs"`
	MaxRefsUnknown           bool     `json:"max_refs_unknown,omitempty"` // Missing video capability, distinct from explicit zero.
	MaxReferenceVideos       int      `json:"max_reference_videos"`       // Explicit zero must survive the catalog round trip.
	MaxReferenceAudios       int      `json:"max_reference_audios,omitempty"`
	MaxReferenceVideoSeconds int      `json:"max_reference_video_seconds,omitempty"`
	BillReferenceVideo       bool     `json:"bill_reference_video,omitempty"`
	SupportsVision           bool     `json:"supports_vision,omitempty"`
	Capabilities             []string `json:"capabilities"`
	IsDefault                bool     `json:"is_default,omitempty"`
	// Family groups routes of the same model (a fallback can switch lines
	// within a family). Roles name the jobs a gateway prefers this model for
	// (agent, edit, qa, image_to_video…); see docs/gateway-protocol.md.
	Family       string   `json:"family,omitempty"`
	Roles        []string `json:"roles,omitempty"`
	AspectRatios []string `json:"aspect_ratios,omitempty"`
	Resolutions  []string `json:"resolutions,omitempty"`
	Durations    []int    `json:"durations,omitempty"`
}

type BalanceResponse struct {
	BalanceUSD float64        `json:"balance_usd"`
	Currency   string         `json:"currency"`
	Raw        map[string]any `json:"raw,omitempty"`
}

type ToolCallFunction struct {
	Name      string `json:"name"`
	Arguments string `json:"arguments"`
}

type ToolCall struct {
	ID       string           `json:"id"`
	Type     string           `json:"type"`
	Function ToolCallFunction `json:"function"`
}

type ChatMessage struct {
	Role       string     `json:"role"`
	Content    any        `json:"content,omitempty"` // string or []map[string]any for vision/multimodal
	Name       string     `json:"name,omitempty"`
	ToolCallID string     `json:"tool_call_id,omitempty"`
	ToolCalls  []ToolCall `json:"tool_calls,omitempty"`
}

type ChatRequest struct {
	Model          string           `json:"model"`
	Messages       []ChatMessage    `json:"messages"`
	Tools          []map[string]any `json:"tools,omitempty"`
	ToolChoice     any              `json:"tool_choice,omitempty"`
	Temperature    *float64         `json:"temperature,omitempty"`
	MaxTokens      *int             `json:"max_tokens,omitempty"`
	Stream         bool             `json:"stream,omitempty"`
	ResponseFormat any              `json:"response_format,omitempty"`
}

type ChatStreamCallbacks struct {
	OnReasoning     func(delta string)
	OnText          func(delta string)
	OnToolCallDelta func(index int, id, name, argsDelta string)
}

type ChatResult struct {
	streamJob    string
	hasCost      bool
	Text         string
	Reasoning    string
	ToolCalls    []ToolCall
	FinishReason string
	Model        string
	Provider     string
	InputTokens  int
	OutputTokens int
	TotalTokens  int
	CostUSD      float64
	Raw          map[string]any
}

type ImageRequest struct {
	MaxCostMicro    int64    `json:"max_cost_micro,omitempty"`
	EditOperation   string   `json:"edit_operation,omitempty"`
	TargetLanguage  string   `json:"target_language,omitempty"`
	Model           string   `json:"model"`
	Prompt          string   `json:"prompt"`
	NegativePrompt  string   `json:"negative_prompt,omitempty"`
	AspectRatio     string   `json:"aspect_ratio,omitempty"`
	Resolution      string   `json:"resolution,omitempty"`
	Size            string   `json:"size,omitempty"`
	ResponseFormat  string   `json:"response_format,omitempty"`
	N               int      `json:"n,omitempty"`
	ImageURL        string   `json:"image_url,omitempty"`
	ImageURLs       []string `json:"image_urls,omitempty"`
	ReferenceImages []string `json:"reference_images,omitempty"`
	MaskURL         string   `json:"mask_url,omitempty"`
	Seed            *int64   `json:"seed,omitempty"`
	Async           bool     `json:"async,omitempty"`
}

type ImageResult struct {
	absorbedMicro int64
	URLs          []string
	B64s          []string
	Model         string
	JobID         string
	CostUSD       float64
	Raw           map[string]any
}

// VideoRequest mirrors the fields POST /v1/videos/generations actually reads.
// ImageURL / FirstFrameURL / LastFrameURL are caller conveniences that are
// folded into SourceImageURL / EndImageURL before sending (json:"-").
type VideoRequest struct {
	Async                 bool     `json:"async,omitempty"`
	MaxCostMicro          int64    `json:"max_cost_micro,omitempty"`
	Video                 string   `json:"video,omitempty"`
	Audio                 string   `json:"audio,omitempty"`
	Image                 string   `json:"image,omitempty"`
	TargetLang            string   `json:"target_lang,omitempty"`
	EditOperation         string   `json:"edit_operation,omitempty"`
	MaskURL               string   `json:"mask_url,omitempty"`
	Background            string   `json:"background_image,omitempty"`
	Model                 string   `json:"model"`
	Prompt                string   `json:"prompt,omitempty"`
	NegativePrompt        string   `json:"-"`
	SourceImageURL        string   `json:"source_image_url,omitempty"`
	EndImageURL           string   `json:"end_image_url,omitempty"`
	ReferenceImages       []string `json:"reference_images,omitempty"`
	ReferenceVideos       []string `json:"reference_videos,omitempty"`
	ReferenceAudios       []string `json:"reference_audios,omitempty"`
	ReferenceVideoSeconds float64  `json:"reference_video_seconds,omitempty"`
	ImageURL              string   `json:"-"`
	FirstFrameURL         string   `json:"-"`
	LastFrameURL          string   `json:"-"`
	AspectRatio           string   `json:"aspect_ratio,omitempty"`
	Duration              int      `json:"duration,omitempty"`
	Resolution            string   `json:"resolution,omitempty"`
	VideoResolution       string   `json:"video_resolution,omitempty"`
	GenerateAudio         *bool    `json:"generate_audio,omitempty"`
}

type VideoResult struct {
	URL       string // CDN url returned by the engine
	RemoteURL string // same as URL; kept explicit for callers that persist locally
	PosterURL string
	Model     string
	JobID     string
	CostUSD   float64
	Raw       map[string]any
}

func NewClient(baseURL, defaultKey string) *Client {
	return NewClientWithMediaLimit(baseURL, defaultKey, config.DefaultMediaConcurrency)
}

// The server shares this client between the workflow, canvas and direct tools.
func NewClientWithMediaLimit(baseURL, defaultKey string, limit int) *Client {
	if limit <= 0 {
		limit = config.DefaultMediaConcurrency
	}
	// Reuse connections across bursts of job polls. Keep control requests
	// (catalog, status, cancellation) independent of generation admission.
	transport := http.DefaultTransport
	if base, ok := transport.(*http.Transport); ok {
		pool := base.Clone()
		pool.MaxIdleConnsPerHost = min(limit, config.DefaultMediaConcurrency)
		pool.MaxIdleConns = max(pool.MaxIdleConns, pool.MaxIdleConnsPerHost)
		transport = pool
	}
	baseURL = strings.TrimSpace(baseURL)
	if baseURL == "" {
		baseURL = "https://api.suanxi.app"
	}
	baseURL = strings.TrimRight(baseURL, "/")
	baseURL = strings.TrimSuffix(baseURL, "/v1")
	return &Client{
		BaseURL:     baseURL,
		DefaultKey:  strings.TrimSpace(defaultKey),
		DisplayName: DefaultDisplayName,
		mediaSlots:  make(chan struct{}, limit),
		HTTP: &http.Client{
			Transport: transport,
			Timeout:   180 * time.Second,
		},
	}
}

// Also enforce a bound for clients created directly with a custom transport.
var fallbackSlots = make(chan struct{}, config.DefaultMediaConcurrency)

func (c *Client) MediaConcurrency() int {
	if c == nil || c.mediaSlots == nil {
		return config.DefaultMediaConcurrency
	}
	return cap(c.mediaSlots)
}

// Charge one slot per actual shot, including the whole async poll cycle.
func (c *Client) acquireMedia(ctx context.Context) (func(), error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	slots := c.mediaSlots
	if slots == nil {
		slots = fallbackSlots
	}
	select {
	case <-mediaStopSignal(ctx):
		return nil, ErrUserStop
	case slots <- struct{}{}:
		return func() { <-slots }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (c *Client) effectiveKey(apiKey string) string {
	if strings.TrimSpace(apiKey) != "" {
		return strings.TrimSpace(apiKey)
	}
	return c.DefaultKey
}

func (c *Client) Health(ctx context.Context) (*HealthResponse, error) {
	for {
		c.healthMu.Lock()
		if time.Now().Before(c.healthExpiry) {
			var cp *HealthResponse
			if c.healthCache != nil {
				v := *c.healthCache
				cp = &v
			}
			err := c.healthErr
			c.healthMu.Unlock()
			return cp, err
		}
		if wait := c.healthFlight; wait != nil {
			c.healthMu.Unlock()
			select {
			case <-wait:
				continue
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		}
		done := make(chan struct{})
		c.healthFlight = done
		c.healthMu.Unlock()

		res, err := c.fetchHealth(ctx)
		c.healthMu.Lock()
		c.healthFlight = nil
		if ctx.Err() == nil {
			if err == nil && res != nil {
				v := *res
				c.healthCache = &v
				c.healthErr = nil
				c.healthExpiry = time.Now().Add(15 * time.Second)
			} else {
				c.healthCache = nil
				c.healthErr = err
				c.healthExpiry = time.Now().Add(5 * time.Second)
			}
		}
		c.healthMu.Unlock()
		close(done)
		return res, err
	}
}

func (c *Client) fetchHealth(ctx context.Context) (*HealthResponse, error) {
	start := time.Now()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.BaseURL+"/health", nil)
	if err != nil {
		return nil, err
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode >= 400 {
		return nil, fmt.Errorf("engine health %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	var out HealthResponse
	_ = json.Unmarshal(body, &out)
	if out.Status == "" {
		out.Status = "ok"
	}
	out.LatencyMS = time.Since(start).Milliseconds()
	return &out, nil
}

func (c *Client) AccountBalance(ctx context.Context, apiKey string) (*BalanceResponse, error) {
	key := c.effectiveKey(apiKey)
	if key == "" {
		return nil, ErrMissingKey
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.BaseURL+"/v1/account/balance", nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+key)
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode >= 400 {
		return nil, parseGatewayError(resp.StatusCode, body)
	}
	var raw map[string]any
	_ = json.Unmarshal(body, &raw)
	// Read available_usd as a string or available_micro. Keep legacy field names for compatibility.
	bal := extractFloat(raw, "available_usd", -1)
	if bal < 0 {
		if micro := extractFloat(raw, "available_micro", -1); micro >= 0 {
			bal = micro / 1e6
		} else {
			bal = extractFloat(raw, "balance_usd", extractFloat(raw, "balance", 0))
		}
	}
	if data, ok := raw["data"].(map[string]any); ok {
		bal = extractFloat(data, "balance_usd", extractFloat(data, "balance", bal))
	}
	return &BalanceResponse{
		BalanceUSD: bal,
		Currency:   "USD",
		Raw:        raw,
	}, nil
}

var llmsModelLineRe = regexp.MustCompile("(?m)^- `([^`]+)` \\(([^,]+), code: `([^`]+)`\\)(?:[^$]*\\$([0-9.]+))?")

// ListModels prefers account pricing. The public catalog needs no credential.
func (c *Client) ListModels(ctx context.Context, apiKey string, forceRefresh bool) ([]ModelInfo, error) {
	return c.listModels(ctx, c.effectiveKey(apiKey), forceRefresh)
}
func (c *Client) PublicModels(ctx context.Context) ([]ModelInfo, error) {
	return c.listModels(ctx, "", false)
}

// A burst of new shots must share the cold catalog fetch for their key.
// A cancelled caller must neither block a waiter nor poison its catalog.
type catalogFetch struct {
	done   chan struct{}
	models []ModelInfo
	err    error
}

func (c *Client) listModels(ctx context.Context, key string, refresh bool) ([]ModelInfo, error) {
	identity := sha256.Sum256([]byte(key))
	for {
		c.mu.Lock()
		if entry, ok := c.catalogs[identity]; ok && !refresh && time.Now().Before(entry.expires) {
			c.mu.Unlock()
			return append([]ModelInfo(nil), entry.models...), nil
		}
		if current := c.fetching[identity]; current != nil {
			c.mu.Unlock()
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-current.done:
				if ctx.Err() == nil && (errors.Is(current.err, context.Canceled) || errors.Is(current.err, context.DeadlineExceeded)) {
					continue
				}
				return append([]ModelInfo(nil), current.models...), current.err
			}
		}
		if c.fetching == nil {
			c.fetching = make(map[[32]byte]*catalogFetch)
		}
		current := &catalogFetch{done: make(chan struct{})}
		c.fetching[identity] = current
		c.mu.Unlock()

		current.models, current.err = c.fetchCatalog(ctx, key, identity)
		c.mu.Lock()
		delete(c.fetching, identity)
		close(current.done)
		c.mu.Unlock()
		return append([]ModelInfo(nil), current.models...), current.err
	}
}

func (c *Client) fetchCatalog(ctx context.Context, key string, identity [32]byte) ([]ModelInfo, error) {
	var models []ModelInfo
	var err error
	if key != "" {
		models, err = c.fetchV1Models(ctx, key)
	}
	public := len(models) == 0
	if public {
		models, err = c.fetchV1Models(ctx, "")
	}
	if len(models) == 0 {
		models, err = c.fetchPublicLlmsTxtModels(ctx)
	}
	if err != nil {
		return nil, err
	}
	for i := range models {
		if public {
			models[i].PriceSource = "public"
		} else {
			models[i].PriceSource = "account"
		}
	}
	applyLegacyRoles(models)
	c.setImageDefault(models)
	c.mu.Lock()
	if c.catalogs == nil || len(c.catalogs) >= 128 {
		c.catalogs = make(map[[32]byte]catalogEntry)
	}
	if len(models) > 0 {
		ttl := 5 * time.Minute
		if public && key != "" && c.HasImagePolicy() {
			// An unavailable account directory should not block the account
			// from requesting its authorized image routes for five minutes.
			ttl = 10 * time.Second
		}
		c.catalogs[identity] = catalogEntry{models, time.Now().Add(ttl)}
	}
	if public || key == c.DefaultKey {
		c.cachedModels = models
	}

	c.mu.Unlock()
	return models, nil
}

func (c *Client) fetchV1Models(ctx context.Context, apiKey string) ([]ModelInfo, error) {
	path := "/v1/models"
	if apiKey == "" {
		path = "/v1/public/models"
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.BaseURL+path, nil)
	if err != nil {
		return nil, err
	}
	if apiKey != "" {
		req.Header.Set("Authorization", "Bearer "+apiKey)
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		return nil, fmt.Errorf("v1/models status %d", resp.StatusCode)
	}
	var payload struct {
		Data []map[string]any `json:"data"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return nil, err
	}
	out := make([]ModelInfo, 0, len(payload.Data))
	for _, row := range payload.Data {
		if m, ok := parseV1Model(row); ok {
			out = append(out, m)
		}
	}
	return out, nil
}

// parseV1Model maps one `/v1/models` entry:
// {id, code, name, owned_by, modality, is_default, endpoints[],
//
//	capabilities:{streaming,vision,async_jobs,max_reference_images},
//	pricing:{per_request_usd,...}}
func parseV1Model(row map[string]any) (ModelInfo, bool) {
	id := extractString(row, "id")
	if id == "" {
		return ModelInfo{}, false
	}
	code := extractString(row, "code")
	if code == "" {
		code = id
	}
	mod := extractString(row, "modality")
	if mod == "" {
		mod = inferModality(id, code)
	}
	mod = normalizeModality(mod)
	name := extractString(row, "display_name")
	if name == "" {
		name = extractString(row, "name")
	}
	if name == "" {
		name = id
	}
	caps := asMap(row["capabilities"])
	pricing := asMap(row["pricing"])
	price := extractFloat(pricing, "per_request_usd", extractFloat(row, "estimated_usd", extractFloat(row, "price_per_request_usd", 0)))
	maxRefs := int(extractFloat(caps, "max_reference_images", 0))
	maxRefVideos := int(extractFloat(caps, "max_reference_videos", -1))
	maxRefAudios := int(extractFloat(caps, "max_reference_audios", -1))
	maxRefVideoSecs := int(extractFloat(caps, "max_reference_video_seconds", -1))
	billRefVideo, hasBillRef := caps["bill_reference_video"].(bool)
	if mod == "video" && extractString(caps, "media_tool") == "" {
		defV, defA, defSec, defBill := inferVideoRefCaps(id, code)
		if maxRefVideos < 0 {
			maxRefVideos = defV
		}
		if maxRefAudios < 0 {
			maxRefAudios = defA
		}
		if maxRefVideoSecs < 0 {
			maxRefVideoSecs = defSec
		}
		if !hasBillRef {
			billRefVideo = defBill
		}
	} else {
		maxRefVideos, maxRefAudios, maxRefVideoSecs, billRefVideo = 0, 0, 0, false
	}
	vision, _ := caps["vision"].(bool)
	isDefault, _ := row["is_default"].(bool)
	vendor := extractString(row, "owned_by")
	var capabilities []string
	if list, ok := caps["list"].([]any); ok {
		capabilities = capabilitiesFromList(mod, stringsOf(list), maxRefs)
	} else {
		capabilities = inferCapabilities(mod, id, code, maxRefs)
	}
	if maxRefVideos > 0 {
		capabilities = append(capabilities, "reference_video")
	}
	if explicit, ok := caps["tools"].(bool); ok {
		filtered := capabilities[:0]
		for _, v := range capabilities {
			if v != "tools" {
				filtered = append(filtered, v)
			}
		}
		capabilities = filtered
		if explicit {
			capabilities = append(capabilities, "tools")
		}
	}
	deprecated, _ := row["deprecated"].(bool)
	return ModelInfo{
		Deprecated:               deprecated,
		MediaTool:                extractString(caps, "media_tool"),
		MaxSeconds:               int(extractFloat(caps, "max_seconds", 0)),
		ID:                       id,
		Code:                     code,
		DisplayName:              name,
		Channel:                  extractString(row, "channel"),
		Provider:                 vendor,
		Vendor:                   vendor,
		Modality:                 mod,
		Pricing:                  parsePricing(pricing),
		EstimatedUSD:             price,
		MaxRefs:                  maxRefs,
		MaxRefsUnknown:           mod == "video" && caps["max_reference_images"] == nil,
		MaxReferenceVideos:       maxRefVideos,
		MaxReferenceAudios:       maxRefAudios,
		MaxReferenceVideoSeconds: maxRefVideoSecs,
		BillReferenceVideo:       billRefVideo,
		SupportsVision:           vision || mod == "vision",
		Capabilities:             capabilities,
		IsDefault:                isDefault,
		Family:                   extractString(row, "family"),
		Roles:                    stringsOf(row["roles"]),
		AspectRatios:             stringsOf(caps["aspect_ratios"]),
		Resolutions:              stringsOf(caps["resolutions"]),
		Durations:                intsOf(caps["durations"]),
	}, true
}

func stringsOf(v any) []string {
	list, _ := v.([]any)
	var out []string
	for _, x := range list {
		if s, ok := x.(string); ok && strings.TrimSpace(s) != "" {
			out = append(out, strings.TrimSpace(s))
		}
	}
	return out
}

func intsOf(v any) []int {
	list, _ := v.([]any)
	var out []int
	for _, x := range list {
		if f, ok := x.(float64); ok && f > 0 {
			out = append(out, int(f))
		}
	}
	return out
}

func (c *Client) fetchPublicLlmsTxtModels(ctx context.Context) ([]ModelInfo, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.BaseURL+"/llms.txt", nil)
	if err != nil {
		return nil, err
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 400 {
		return nil, fmt.Errorf("llms.txt status %d", resp.StatusCode)
	}

	matches := llmsModelLineRe.FindAllStringSubmatch(string(body), -1)
	seen := map[string]bool{}
	out := make([]ModelInfo, 0, len(matches))
	for _, m := range matches {
		id := strings.TrimSpace(m[1])
		mod := normalizeModality(strings.TrimSpace(m[2]))
		code := strings.TrimSpace(m[3])
		// Multiple routes may share an ID. Deduplicate by code to keep every option.
		if id == "" || code == "" || seen[code] {
			continue
		}
		seen[code] = true
		var price float64
		if len(m) > 4 && m[4] != "" {
			price, _ = strconv.ParseFloat(m[4], 64)
		}
		out = append(out, ModelInfo{
			ID:             id,
			Code:           code,
			DisplayName:    formatModelName(id),
			Modality:       mod,
			EstimatedUSD:   price,
			SupportsVision: mod == "vision",
			Capabilities:   inferCapabilities(mod, id, code, 0),
		})
	}
	return out, nil
}

// ChatCompletion invokes POST /v1/chat/completions. When onDelta != nil, it streams
// SSE deltas in real time and returns the concatenated full text.
func (c *Client) ChatCompletion(ctx context.Context, apiKey string, reqBody ChatRequest, onDelta func(chunk string)) (*ChatResult, error) {
	if onDelta != nil {
		return c.ChatCompletionStream(ctx, apiKey, reqBody, ChatStreamCallbacks{OnText: onDelta})
	}
	return c.chatCompletionSync(ctx, apiKey, reqBody)
}

// ChatCompletionStream streams reasoning tokens, text tokens, and incremental
// OpenAI tool_calls deltas from POST /v1/chat/completions.
func (c *Client) ChatCompletionStream(ctx context.Context, apiKey string, reqBody ChatRequest, cb ChatStreamCallbacks) (*ChatResult, error) {
	key := c.effectiveKey(apiKey)
	if err := c.checkPolicy(ctx, key, "text", reqBody.Model); err != nil {
		return nil, err
	}
	if key == "" {
		return nil, ErrMissingKey
	}
	if reqBody.Model == "" {
		reqBody.Model = "auto"
	}
	reqBody.Stream = true

	rawBody, err := json.Marshal(reqBody)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.BaseURL+"/v1/chat/completions", bytes.NewReader(rawBody))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+key)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")

	resp, err := c.HTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode >= 400 {
		errBody, _ := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
		return nil, parseGatewayError(resp.StatusCode, errBody)
	}

	// Some upstream providers ignore stream=true and return application/json
	if strings.Contains(strings.ToLower(resp.Header.Get("Content-Type")), "application/json") {
		body, err := io.ReadAll(resp.Body)
		if err != nil {
			return nil, err
		}
		res, err := parseSyncChatJSON(body, reqBody.Model)
		if err != nil {
			return nil, err
		}
		if res.Reasoning != "" && cb.OnReasoning != nil {
			cb.OnReasoning(res.Reasoning)
		}
		if res.Text != "" && cb.OnText != nil {
			cb.OnText(res.Text)
		}
		for i, tc := range res.ToolCalls {
			if cb.OnToolCallDelta != nil {
				cb.OnToolCallDelta(i, tc.ID, tc.Function.Name, tc.Function.Arguments)
			}
		}
		return res, nil
	}

	res, err := parseSSEChat(resp.Body, reqBody.Model, cb)
	if err == nil && !res.hasCost && res.streamJob != "" {
		// The SSE tail can precede the gateway's final reconciliation.
		_ = resp.Body.Close()
		res.CostUSD, res.hasCost = c.streamSettlement(ctx, key, res.streamJob)
	}
	return res, err
}

func (c *Client) chatCompletionSync(ctx context.Context, apiKey string, reqBody ChatRequest) (*ChatResult, error) {
	key := c.effectiveKey(apiKey)
	if err := c.checkPolicy(ctx, key, "text", reqBody.Model); err != nil {
		return nil, err
	}
	if key == "" {
		return nil, ErrMissingKey
	}
	if reqBody.Model == "" {
		reqBody.Model = "auto"
	}
	reqBody.Stream = false

	rawBody, err := json.Marshal(reqBody)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.BaseURL+"/v1/chat/completions", bytes.NewReader(rawBody))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+key)
	req.Header.Set("Content-Type", "application/json")

	resp, err := c.HTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode >= 400 {
		errBody, _ := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
		return nil, parseGatewayError(resp.StatusCode, errBody)
	}
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, err
	}
	res, err := parseSyncChatJSON(body, reqBody.Model)
	if err == nil && res.CostUSD == 0 {
		var data map[string]any
		if json.Unmarshal(body, &data) == nil {
			res.CostUSD = billed(data, extractFloat(map[string]any{"header": resp.Header.Get("X-AI-Cost-USD")}, "header", 0))
		}
	}
	return res, err
}

func parseSyncChatJSON(body []byte, fallbackModel string) (*ChatResult, error) {
	var data map[string]any
	if err := json.Unmarshal(body, &data); err != nil {
		return nil, fmt.Errorf("invalid chat json: %w", err)
	}
	res := &ChatResult{
		Model: fallbackModel,
		Raw:   data,
	}
	if m, ok := data["model"].(string); ok && m != "" {
		res.Model = m
	}
	if choices, ok := data["choices"].([]any); ok && len(choices) > 0 {
		if ch0, ok := choices[0].(map[string]any); ok {
			if fr, ok := ch0["finish_reason"].(string); ok {
				res.FinishReason = fr
			}
			if msg, ok := ch0["message"].(map[string]any); ok {
				if content, ok := msg["content"].(string); ok {
					res.Text = content
				}
				if rc, ok := msg["reasoning_content"].(string); ok && rc != "" {
					res.Reasoning = rc
				} else if r, ok := msg["reasoning"].(string); ok && r != "" {
					res.Reasoning = r
				}
				if tcs, ok := msg["tool_calls"].([]any); ok {
					for _, rawTC := range tcs {
						if m, ok := rawTC.(map[string]any); ok {
							fn := asMap(m["function"])
							res.ToolCalls = append(res.ToolCalls, ToolCall{
								ID:   extractString(m, "id"),
								Type: "function",
								Function: ToolCallFunction{
									Name:      extractString(fn, "name"),
									Arguments: extractString(fn, "arguments"),
								},
							})
						}
					}
				}
			}
		}
	}
	if usage, ok := data["usage"].(map[string]any); ok {
		res.InputTokens = int(extractFloat(usage, "prompt_tokens", 0))
		res.OutputTokens = int(extractFloat(usage, "completion_tokens", 0))
		res.TotalTokens = int(extractFloat(usage, "total_tokens", float64(res.InputTokens+res.OutputTokens)))
	}
	res.CostUSD = billed(data, 0)
	return res, nil
}

func parseSSEChat(r io.Reader, fallbackModel string, cb ChatStreamCallbacks) (*ChatResult, error) {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	var fullText strings.Builder
	var fullReasoning strings.Builder
	toolBuilders := map[int]*ToolCall{}
	maxToolIdx := -1
	res := &ChatResult{Model: fallbackModel}

	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, ":") {
			continue
		}
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		payload := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if payload == "[DONE]" {
			break
		}
		var ev map[string]any
		if err := json.Unmarshal([]byte(payload), &ev); err != nil {
			continue
		}
		if m, ok := ev["model"].(string); ok && m != "" {
			res.Model = m
		}
		if choices, ok := ev["choices"].([]any); ok && len(choices) > 0 {
			if ch0, ok := choices[0].(map[string]any); ok {
				if fr, ok := ch0["finish_reason"].(string); ok && fr != "" {
					res.FinishReason = fr
				}
				if delta, ok := ch0["delta"].(map[string]any); ok {
					// Reasoning tokens (DeepSeek R1 / Claude / OpenAI o-series)
					if rc, ok := delta["reasoning_content"].(string); ok && rc != "" {
						fullReasoning.WriteString(rc)
						if cb.OnReasoning != nil {
							cb.OnReasoning(rc)
						}
					} else if r, ok := delta["reasoning"].(string); ok && r != "" {
						fullReasoning.WriteString(r)
						if cb.OnReasoning != nil {
							cb.OnReasoning(r)
						}
					}
					// Standard text content
					if content, ok := delta["content"].(string); ok && content != "" {
						fullText.WriteString(content)
						if cb.OnText != nil {
							cb.OnText(content)
						}
					}
					// Streaming tool calls
					if tcs, ok := delta["tool_calls"].([]any); ok {
						for _, rawTC := range tcs {
							m, ok := rawTC.(map[string]any)
							if !ok {
								continue
							}
							idx := int(extractFloat(m, "index", 0))
							if idx > maxToolIdx {
								maxToolIdx = idx
							}
							tc, exists := toolBuilders[idx]
							if !exists {
								tc = &ToolCall{Type: "function"}
								toolBuilders[idx] = tc
							}
							idDelta := extractString(m, "id")
							if idDelta != "" {
								tc.ID = idDelta
							}
							fn := asMap(m["function"])
							nameDelta := extractString(fn, "name")
							if nameDelta != "" {
								tc.Function.Name += nameDelta
							}
							argsDelta := ""
							if fn != nil {
								if s, ok := fn["arguments"].(string); ok {
									argsDelta = s
									tc.Function.Arguments += s
								}
							}
							if cb.OnToolCallDelta != nil {
								cb.OnToolCallDelta(idx, tc.ID, tc.Function.Name, argsDelta)
							}
						}
					}
				}
			}
		}
		if usage, ok := ev["usage"].(map[string]any); ok {
			res.InputTokens = int(extractFloat(usage, "prompt_tokens", float64(res.InputTokens)))
			res.OutputTokens = int(extractFloat(usage, "completion_tokens", float64(res.OutputTokens)))
			res.TotalTokens = int(extractFloat(usage, "total_tokens", float64(res.TotalTokens)))
		}
		if id, ok := strings.CutPrefix(extractString(ev, "id"), "chatcmpl-"); ok {
			if n, err := strconv.ParseUint(id, 10, 64); err == nil && n > 0 {
				res.streamJob = strconv.FormatUint(n, 10)
			}
		}
		if amount := billed(ev, -1); amount >= 0 {
			res.CostUSD = amount
			res.hasCost = true
		}
	}
	res.Text = fullText.String()
	res.Reasoning = fullReasoning.String()
	for i := 0; i <= maxToolIdx; i++ {
		if tc, ok := toolBuilders[i]; ok {
			if tc.ID == "" {
				tc.ID = fmt.Sprintf("call_%d_%d", time.Now().UnixMilli(), i)
			}
			res.ToolCalls = append(res.ToolCalls, *tc)
		}
	}
	return res, sc.Err()
}

// AutomaticImageSize identifies models that accept an aspect ratio but reject
// fixed resolution tiers. Flat pricing alone does not imply this constraint.
func AutomaticImageSize(model string) bool {
	switch strings.ToLower(strings.TrimSpace(model)) {
	case "sx-muse-image", "muse-image", "sx-anima-v1", "anima-v1":
		return true
	}
	return false
}

// GenerateImage invokes POST /v1/images/generations and automatically polls
// /v1/jobs/{id} if the gateway returns an async job.
// Note: rust-engine's normalize_image_input reads `reference_images` (array) and
// lowercase `resolution` (`1k`/`2k`/`4k`), and produces 1 image per call. When N > 1,
// we dispatch parallel calls cleanly.
func (c *Client) GenerateImage(ctx context.Context, apiKey string, reqBody ImageRequest, onProgress func(status string)) (*ImageResult, error) {
	key := c.effectiveKey(apiKey)
	// Populate reference_images (canonical field read by rust-engine normalize_image_input)
	if len(reqBody.ReferenceImages) == 0 {
		if len(reqBody.ImageURLs) > 0 {
			reqBody.ReferenceImages = append([]string{}, reqBody.ImageURLs...)
		} else if reqBody.ImageURL != "" {
			reqBody.ReferenceImages = []string{reqBody.ImageURL}
		}
	}
	backup, err := c.planImage(ctx, key, &reqBody)
	if err != nil {
		return nil, err
	}
	if err := c.checkPolicy(ctx, key, "image", reqBody.Model); err != nil {
		return nil, err
	}
	if key == "" {
		return nil, ErrMissingKey
	}
	if reqBody.Model == "" {
		reqBody.Model = "image/default"
	}
	// Resolve defaults first and enforce the wire contract even for saved
	// graphs and retries submitted with an old fixed-size preference.
	if AutomaticImageSize(reqBody.Model) {
		reqBody.Resolution = ""
	} else if reqBody.Resolution != "" {
		reqBody.Resolution = strings.ToLower(strings.TrimSpace(reqBody.Resolution))
	}
	// The gateway never reads negative_prompt; fold it into the prompt instead.
	if neg := strings.TrimSpace(reqBody.NegativePrompt); neg != "" {
		reqBody.Prompt = strings.TrimSpace(reqBody.Prompt) + "\n\nAvoid: " + neg
		reqBody.NegativePrompt = ""
	}
	if reqBody.ResponseFormat == "" {
		reqBody.ResponseFormat = "url"
	}

	count := reqBody.N
	if count < 1 {
		count = 1
	}
	if count > 4 {
		count = 4
	}
	if count == 1 {
		return c.generateSingleImage(ctx, key, reqBody, backup, onProgress)
	}

	// Parallel batch for count 2..4
	type oneRes struct {
		res *ImageResult
		err error
	}
	ch := make(chan oneRes, count)
	for i := 0; i < count; i++ {
		subReq := reqBody
		subReq.N = 1
		go func(r ImageRequest) {
			res, err := c.generateSingleImage(ctx, key, r, backup, onProgress)
			ch <- oneRes{res: res, err: err}
		}(subReq)
	}

	combined := &ImageResult{Model: reqBody.Model}
	var lastErr error
	for i := 0; i < count; i++ {
		item := <-ch
		if item.err != nil {
			lastErr = item.err
			continue
		}
		if item.res != nil {
			combined.URLs = append(combined.URLs, item.res.URLs...)
			combined.B64s = append(combined.B64s, item.res.B64s...)
			combined.CostUSD += item.res.CostUSD
			combined.absorbedMicro += item.res.absorbedMicro
			if item.res.Model != "" {
				combined.Model = item.res.Model
			}
			if combined.JobID == "" {
				combined.JobID = item.res.JobID
			}
		}
	}
	if len(combined.URLs) == 0 && len(combined.B64s) == 0 {
		if lastErr != nil {
			return nil, lastErr
		}
		return nil, errors.New("图像生成失败")
	}
	return combined, nil
}

// Close the submit response and drop serialized references before waiting for a job.
func (c *Client) postMedia(ctx context.Context, key, kind string, reqBody any) (map[string]any, error) {
	if err := beginSubmission(ctx); err != nil {
		return nil, err
	}
	rawBody, err := json.Marshal(reqBody)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.BaseURL+"/v1/"+kind+"s/generations", bytes.NewReader(rawBody))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+key)
	req.Header.Set("Content-Type", "application/json")

	resp, err := c.HTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 400 {
		failure := parseGatewayError(resp.StatusCode, body)
		var ge *GatewayError
		if (resp.StatusCode == 502 || resp.StatusCode == 503 || resp.StatusCode == 500) && errors.As(failure, &ge) && ge.Code == "" {
			return nil, &GatewayError{Status: resp.StatusCode, Code: "submission_unknown", Message: "无法确认提交结果"}
		}
		return nil, failure
	}

	var data map[string]any
	if err := json.Unmarshal(body, &data); err != nil {
		return nil, fmt.Errorf("invalid %s response: %w", kind, err)
	}

	// A long response can have already sent HTTP 200 before the terminal error.
	if asMap(data["error"]) != nil || extractString(data, "error") != "" ||
		extractString(data, "status") == "failed" {
		return nil, mediaFailure(data, true)
	}

	return data, nil
}

func (c *Client) generateSingleImage(ctx context.Context, key string, reqBody ImageRequest, backup *imageBackup, onProgress func(status string)) (*ImageResult, error) {
	release, err := c.acquireMedia(ctx)
	if err != nil {
		return nil, err
	}
	defer release()
	reqBody.Async = reqBody.Async || !c.SyncImages
	res, err := c.imageAttempt(ctx, key, reqBody, onProgress)
	var failure *GatewayError
	if backup == nil || err == nil || !errors.As(err, &failure) || failure.refundedImageID != backup.primaryID || backup.primaryID == "" {
		return res, err
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if policyErr := c.checkPolicy(ctx, key, "image", backup.code); policyErr != nil {
		return nil, err
	}
	if onProgress != nil {
		label := "备用模型"
		if id := publicImageID(backup.code); id != backup.code {
			label = " " + c.ModelLabel(id)
		}
		onProgress("主模型未出图，正在使用" + label + "，积分按原报价结算…")
	}
	reqBody.Model, reqBody.MaxCostMicro = backup.code, backup.backupMicro
	res, err = c.imageAttempt(ctx, key, reqBody, onProgress)
	if err == nil {
		res.absorbedMicro = max(0, int64(math.Round(res.CostUSD*1e6))-backup.primaryMicro)
	}
	return res, err
}

func (c *Client) imageAttempt(ctx context.Context, key string, reqBody ImageRequest, onProgress func(string)) (*ImageResult, error) {
	data, err := c.postMedia(ctx, key, "image", reqBody)
	if err != nil {
		return nil, err
	}

	// If async job returned (status 202 or job_id present without images), poll /v1/jobs/{id}
	urls, b64s := extractImages(data)
	jobID := extractJobID(data)
	if len(urls) == 0 && len(b64s) == 0 && jobID != "" {
		if onProgress != nil {
			onProgress("任务已提交，正在生成…")
		}
		finalData, err := c.PollJob(ctx, key, jobID, c.mediaJobWait(), onProgress)
		if err != nil {
			return nil, err
		}
		data = finalData
		urls, b64s = extractImages(data)
	}

	usedModel := extractString(data, "model")
	if usedModel == "" {
		usedModel = reqBody.Model
	}
	costUSD := billed(data, 0)
	return &ImageResult{
		URLs:    urls,
		B64s:    b64s,
		Model:   usedModel,
		JobID:   jobID,
		CostUSD: costUSD,
		Raw:     data,
	}, nil
}

// GenerateVideo invokes POST /v1/videos/generations and polls /v1/jobs/{id} until ready.
func (c *Client) GenerateVideo(ctx context.Context, apiKey string, reqBody VideoRequest, onProgress func(status string)) (*VideoResult, error) {
	key := c.effectiveKey(apiKey)
	if err := c.checkPolicy(ctx, key, "video", reqBody.Model); err != nil {
		return nil, err
	}
	if key == "" {
		return nil, ErrMissingKey
	}
	if reqBody.Model == "" {
		reqBody.Model = "video/default"
	}
	if MuseVideo(reqBody.Model) {
		if MuseSourceVideo(reqBody.Model) && len(reqBody.ReferenceVideos) != 1 {
			return nil, errors.New("Muse 视频编辑和续写需要一段 4–30 秒的原视频")
		}
		if !MuseSourceVideo(reqBody.Model) && !strings.HasSuffix(reqBody.Model, "-backup") && (len(reqBody.ReferenceVideos) > 0 || len(reqBody.ReferenceAudios) > 0) {
			return nil, errors.New("Muse Video 2 仅接受文字或图片，视频参考请选择 Muse Video 2 Reference、Seedance 2.6 或 H3 V2")
		}
		reqBody.Resolution, reqBody.VideoResolution = "720p", "720p"
	}
	if len(reqBody.ReferenceVideos) == 0 && len(reqBody.ReferenceAudios) == 0 {
		if reqBody.SourceImageURL == "" {
			reqBody.SourceImageURL = firstNonEmptyStr(reqBody.FirstFrameURL, reqBody.ImageURL)
		}
		if reqBody.EndImageURL == "" {
			reqBody.EndImageURL = reqBody.LastFrameURL
		}
	} else {
		// Clear first and last frames when using video or audio references. The upstream modes are mutually exclusive.
		reqBody.SourceImageURL = ""
		reqBody.EndImageURL = ""
	}
	if reqBody.Resolution != "" && reqBody.VideoResolution == "" {
		reqBody.VideoResolution = reqBody.Resolution
	}
	if neg := strings.TrimSpace(reqBody.NegativePrompt); neg != "" {
		reqBody.Prompt = strings.TrimSpace(reqBody.Prompt) + "\n\nAvoid: " + neg
	}
	release, err := c.acquireMedia(ctx)
	if err != nil {
		return nil, err
	}
	defer release()
	reqBody.Async = true
	result, err := c.submitVideo(ctx, key, reqBody, onProgress)
	var failure *GatewayError
	if !errors.As(err, &failure) || !failure.retryRefundedVideo {
		return result, err
	}
	// Keep the same media slot, request and budget. Never retry ambiguous submissions.
	if onProgress != nil {
		onProgress("视频任务已失败并退款，正在用原参数重试一次…")
	}
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-mediaStopSignal(ctx):
		return nil, ErrUserStop
	case <-time.After(2 * time.Second):
	}
	return c.submitVideo(ctx, key, reqBody, onProgress)
}

func (c *Client) submitVideo(ctx context.Context, key string, reqBody VideoRequest, onProgress func(string)) (*VideoResult, error) {
	data, err := c.postMedia(ctx, key, "video", reqBody)
	if err != nil {
		return nil, err
	}

	videoURL := extractVideoURL(data)
	jobID := extractJobID(data)
	if videoURL == "" && jobID != "" {
		if onProgress != nil {
			onProgress("视频任务已提交，正在排队渲染…")
		}
		finalData, err := c.PollJob(ctx, key, jobID, c.mediaJobWait(), onProgress)
		if err != nil {
			return nil, err
		}
		data = finalData
		videoURL = extractVideoURL(data)
	}
	if videoURL == "" {
		return nil, errors.New("视频任务已完成，但未返回视频地址")
	}
	cost := billed(data, 0)
	return &VideoResult{
		URL:       videoURL,
		RemoteURL: videoURL,
		PosterURL: extractPosterURL(data),
		Model:     firstNonEmptyStr(extractString(data, "model"), reqBody.Model),
		JobID:     jobID,
		CostUSD:   cost,
		Raw:       data,
	}, nil
}

func extractImages(data map[string]any) ([]string, []string) {
	var urls, b64s []string
	// Some envelopes include b64_json alongside the URL for the same image.
	// Prefer the durable link per entry without losing separate inline images.
	collect := func(m map[string]any) {
		links := []string{extractString(m, "url"), extractString(m, "image_url"), extractString(m, "result_media_url")}
		if !strings.HasPrefix(extractString(m, "content_type"), "video/") {
			links = append(links, extractString(m, "media_url"))
		}
		for _, u := range links {
			if storage.IsImageCDN(u) {
				urls = append(urls, u)
				return
			}
		}
		for _, u := range links {
			if u != "" {
				urls = append(urls, u)
			}
		}
		if b := extractString(m, "b64_json"); b != "" {
			b64s = append(b64s, b)
		}
	}
	visit := func(m map[string]any) {
		collect(m)
		if arr, ok := m["images"].([]any); ok {
			for _, item := range arr {
				switch x := item.(type) {
				case string:
					if strings.HasPrefix(x, "http") || strings.HasPrefix(x, "data:") {
						urls = append(urls, x)
					} else if x != "" {
						b64s = append(b64s, x)
					}
				case map[string]any:
					collect(x)
				}
			}
		}
		if arr, ok := m["data"].([]any); ok {
			for _, item := range arr {
				if im, ok := item.(map[string]any); ok {
					collect(im)
				}
			}
		}
	}
	visit(data)
	if out, ok := data["output"].(map[string]any); ok {
		visit(out)
	}
	if res, ok := data["result"].(map[string]any); ok {
		visit(res)
	}
	if d, ok := data["data"].(map[string]any); ok {
		visit(d)
	}
	return dedupe(urls), dedupe(b64s)
}

func extractVideoURL(data map[string]any) string {
	for _, container := range []map[string]any{
		data,
		asMap(data["output"]),
		asMap(data["result"]),
		asMap(data["data"]),
	} {
		if container == nil {
			continue
		}
		for _, k := range []string{"video_url", "url", "media_url", "output_url", "result_media_url"} {
			if u := extractString(container, k); u != "" {
				return u
			}
		}
		if arr, ok := container["videos"].([]any); ok && len(arr) > 0 {
			if s, ok := arr[0].(string); ok && s != "" {
				return s
			}
			if m, ok := arr[0].(map[string]any); ok {
				if u := extractString(m, "url"); u != "" {
					return u
				}
			}
		}
		if arr, ok := container["data"].([]any); ok && len(arr) > 0 {
			if m, ok := arr[0].(map[string]any); ok {
				if u := extractString(m, "url"); u != "" {
					return u
				}
			}
		}
	}
	return ""
}

func extractJobID(data map[string]any) string {
	for _, k := range []string{"job_id", "id", "task_id"} {
		if v := extractString(data, k); v != "" {
			return v
		}
	}
	if d := asMap(data["data"]); d != nil {
		for _, k := range []string{"job_id", "id", "task_id"} {
			if v := extractString(d, k); v != "" {
				return v
			}
		}
	}
	return ""
}

func asMap(v any) map[string]any {
	if m, ok := v.(map[string]any); ok {
		return m
	}
	return nil
}

func extractString(m map[string]any, key string) string {
	if m == nil {
		return ""
	}
	if s, ok := m[key].(string); ok {
		return strings.TrimSpace(s)
	}
	return ""
}

func extractFloat(m map[string]any, key string, def float64) float64 {
	if m == nil {
		return def
	}
	switch x := m[key].(type) {
	case float64:
		return x
	case int:
		return float64(x)
	case string:
		if f, err := strconv.ParseFloat(x, 64); err == nil {
			return f
		}
	}
	return def
}

func normalizeModality(m string) string {
	m = strings.ToLower(strings.TrimSpace(m))
	switch {
	case strings.Contains(m, "audio") || strings.Contains(m, "speech") || strings.Contains(m, "tts"):
		return "audio"
	case strings.Contains(m, "video"):
		return "video"
	case strings.Contains(m, "image"):
		return "image"
	case strings.Contains(m, "vision"):
		return "vision"
	default:
		return "text"
	}
}

func inferModality(id, code string) string {
	s := strings.ToLower(id + " " + code)
	switch {
	case strings.Contains(s, "speech-") || strings.Contains(s, "voice-clone") || strings.Contains(s, "voice-design") || strings.Contains(s, "eleven-v") || strings.Contains(s, "dubbing-audio"):
		return "audio"
	case strings.Contains(s, "video") || strings.Contains(s, "lipsync") || strings.Contains(s, "elevenlabs/dubbing") || strings.Contains(s, "kling") || strings.Contains(s, "veo") || strings.Contains(s, "sora") || strings.Contains(s, "luma") || strings.Contains(s, "seedance"):
		return "video"
	case strings.Contains(s, "image") || strings.Contains(s, "flux") || strings.Contains(s, "banana") || strings.Contains(s, "seedream") || strings.Contains(s, "imagen") || strings.Contains(s, "recraft") || strings.Contains(s, "ideogram"):
		return "image"
	case strings.Contains(s, "vision") || strings.Contains(s, "-vl"):
		return "vision"
	default:
		return "text"
	}
}

func dedupe(in []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(in))
	for _, s := range in {
		if s != "" && !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	return out
}

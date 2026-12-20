// Package gemini adapts the Google Gemini API: chat and vision through its
// OpenAI-compatible endpoint, image generation and editing (Nano Banana)
// through generateContent, and Veo video through predictLongRunning.
package gemini

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"creator-backend/internal/gateway/catalog"
	"creator-backend/internal/gateway/provider"
	"creator-backend/internal/gateway/providers/openai"
	"creator-backend/internal/gateway/providers/upstream"
	"creator-backend/internal/gateway/wire"
)

const DefaultBaseURL = "https://generativelanguage.googleapis.com/v1beta"

type Provider struct {
	provider.Base
	Key     string
	BaseURL string
	HTTP    *http.Client
	chat    *openai.Provider
}

func New(key, baseURL string) provider.Provider {
	if baseURL == "" {
		baseURL = DefaultBaseURL
	}
	baseURL = strings.TrimRight(baseURL, "/")
	return &Provider{
		Key:     key,
		BaseURL: baseURL,
		HTTP:    &http.Client{Timeout: 10 * time.Minute},
		chat:    openai.NewCompatible(key, baseURL+"/openai", false),
	}
}

func (*Provider) Name() string { return "gemini" }

func (p *Provider) header() http.Header {
	h := http.Header{}
	h.Set("x-goog-api-key", p.Key)
	return h
}

func upstreamOf(m catalog.Model) string {
	if m.Upstream != "" {
		return m.Upstream
	}
	return m.Code
}

func (p *Provider) Chat(ctx context.Context, m catalog.Model, req *wire.ChatRequest, w wire.ChunkWriter) (*wire.ChatResponse, error) {
	return p.chat.Chat(ctx, m, req, w)
}

func (p *Provider) Submit(ctx context.Context, m catalog.Model, req *wire.MediaRequest) (*provider.Handle, *wire.MediaResult, error) {
	switch req.Kind {
	case "image":
		res, err := p.image(ctx, m, req)
		return nil, res, err
	case "video":
		return p.video(ctx, m, req)
	}
	return nil, nil, wire.Unsupported(req.Kind + " generation")
}

// ─── images (generateContent with image output) ───

type part struct {
	Text       string      `json:"text,omitempty"`
	InlineData *inlineData `json:"inlineData,omitempty"`
}

type inlineData struct {
	MimeType string `json:"mimeType"`
	Data     string `json:"data"`
}

func (p *Provider) image(ctx context.Context, m catalog.Model, req *wire.MediaRequest) (*wire.MediaResult, error) {
	var parts []part
	limit := m.MaxRefs
	if limit <= 0 {
		limit = 3
	}
	for i, ref := range req.ReferenceImages {
		if i >= limit {
			break
		}
		data, mime, err := upstream.Fetch(ctx, ref)
		if err != nil {
			return nil, wire.Errorf(http.StatusBadRequest, "invalid_request", "reference image %d: %v", i+1, err)
		}
		parts = append(parts, part{InlineData: &inlineData{MimeType: mime, Data: base64.StdEncoding.EncodeToString(data)}})
	}
	text := req.Prompt
	if req.NegativePrompt != "" {
		text = strings.TrimSpace(text + "\n\nAvoid: " + req.NegativePrompt)
	}
	parts = append(parts, part{Text: text})
	imageConfig := map[string]any{}
	if req.AspectRatio != "" && req.AspectRatio != "auto" {
		imageConfig["aspectRatio"] = req.AspectRatio
	}
	// Only some models (Nano Banana Pro) take an output size: 1K, 2K or 4K.
	if upstream.OptionBool(m.Options, "image_size", false) && req.Resolution != "" {
		imageConfig["imageSize"] = strings.ToUpper(req.Resolution)
	}
	gen := map[string]any{"responseModalities": []string{"IMAGE"}}
	if len(imageConfig) > 0 {
		gen["imageConfig"] = imageConfig
	}
	body := map[string]any{
		"contents":         []any{map[string]any{"role": "user", "parts": parts}},
		"generationConfig": gen,
	}
	raw, err := upstream.Do(ctx, p.HTTP, http.MethodPost, p.BaseURL+"/models/"+upstreamOf(m)+":generateContent", p.header(), body)
	if err != nil {
		return nil, err
	}
	var resp struct {
		Candidates []struct {
			Content struct {
				Parts []part `json:"parts"`
			} `json:"content"`
			FinishReason string `json:"finishReason"`
		} `json:"candidates"`
		PromptFeedback struct {
			BlockReason string `json:"blockReason"`
		} `json:"promptFeedback"`
	}
	if err := json.Unmarshal(raw, &resp); err != nil {
		return nil, fmt.Errorf("invalid generateContent response: %w", err)
	}
	if resp.PromptFeedback.BlockReason != "" {
		return nil, wire.ContentRejected("blocked by the provider's safety filter (" + resp.PromptFeedback.BlockReason + ")")
	}
	res := &wire.MediaResult{Model: m.Code}
	var notes []string
	for _, c := range resp.Candidates {
		for _, pt := range c.Content.Parts {
			if pt.InlineData != nil && strings.HasPrefix(pt.InlineData.MimeType, "image/") {
				data, err := base64.StdEncoding.DecodeString(pt.InlineData.Data)
				if err != nil {
					return nil, err
				}
				res.Assets = append(res.Assets, wire.Asset{Data: data, MIME: pt.InlineData.MimeType})
			} else if pt.Text != "" {
				notes = append(notes, pt.Text)
			}
		}
		if len(res.Assets) == 0 {
			switch c.FinishReason {
			case "SAFETY", "IMAGE_SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "IMAGE_PROHIBITED_CONTENT":
				return nil, wire.ContentRejected("blocked by the provider's safety filter (" + c.FinishReason + ")")
			}
		}
	}
	if len(res.Assets) == 0 {
		msg := "the model returned no image"
		if len(notes) > 0 {
			msg += ": " + strings.Join(notes, " ")
		}
		return nil, wire.Errorf(http.StatusBadGateway, "ai_provider_error", "%s", msg)
	}
	return res, nil
}

// ─── video (Veo, long-running operation) ───

func (p *Provider) video(ctx context.Context, m catalog.Model, req *wire.MediaRequest) (*provider.Handle, *wire.MediaResult, error) {
	instance := map[string]any{"prompt": req.Prompt}
	source := req.SourceImageURL
	if source == "" && len(req.ReferenceImages) > 0 && !m.Has("t2v") {
		source = req.ReferenceImages[0]
	}
	if source != "" {
		img, err := veoImage(ctx, source)
		if err != nil {
			return nil, nil, err
		}
		instance["image"] = img
	}
	if req.EndImageURL != "" && m.Has("first_last_frame") {
		img, err := veoImage(ctx, req.EndImageURL)
		if err != nil {
			return nil, nil, err
		}
		instance["lastFrame"] = img
	}
	params := map[string]any{}
	if a := veoAspect(req.AspectRatio); a != "" {
		params["aspectRatio"] = a
	}
	if req.Resolution != "" && contains(m.Resolutions, req.Resolution) {
		params["resolution"] = req.Resolution
	}
	if d := nearest(m.Durations, req.Duration); d > 0 {
		params["durationSeconds"] = d
	}
	if req.NegativePrompt != "" {
		params["negativePrompt"] = req.NegativePrompt
	}
	body := map[string]any{"instances": []any{instance}}
	if len(params) > 0 {
		body["parameters"] = params
	}
	raw, err := upstream.Do(ctx, p.HTTP, http.MethodPost, p.BaseURL+"/models/"+upstreamOf(m)+":predictLongRunning", p.header(), body)
	if err != nil {
		return nil, nil, err
	}
	var op struct {
		Name string `json:"name"`
	}
	if err := json.Unmarshal(raw, &op); err != nil || op.Name == "" {
		return nil, nil, fmt.Errorf("invalid predictLongRunning response")
	}
	return &provider.Handle{ID: op.Name}, nil, nil
}

func (p *Provider) Poll(ctx context.Context, m catalog.Model, h provider.Handle) (*wire.MediaResult, *wire.Progress, error) {
	raw, err := upstream.Do(ctx, p.HTTP, http.MethodGet, p.BaseURL+"/"+strings.TrimPrefix(h.ID, "/"), p.header(), nil)
	if err != nil {
		return nil, nil, err
	}
	var op struct {
		Done  bool `json:"done"`
		Error *struct {
			Message string `json:"message"`
		} `json:"error"`
		Response struct {
			Video struct {
				Samples []struct {
					Video struct {
						URI string `json:"uri"`
					} `json:"video"`
				} `json:"generatedSamples"`
				Filtered int      `json:"raiMediaFilteredCount"`
				Reasons  []string `json:"raiMediaFilteredReasons"`
			} `json:"generateVideoResponse"`
		} `json:"response"`
	}
	if err := json.Unmarshal(raw, &op); err != nil {
		return nil, nil, fmt.Errorf("invalid operation: %w", err)
	}
	if !op.Done {
		return nil, &wire.Progress{Stage: "generating"}, nil
	}
	if op.Error != nil {
		if upstream.IsPolicy(op.Error.Message) {
			return nil, nil, wire.ContentRejected(op.Error.Message)
		}
		return nil, nil, wire.Errorf(http.StatusBadGateway, "ai_provider_error", "%s", op.Error.Message)
	}
	v := op.Response.Video
	if len(v.Samples) == 0 || v.Samples[0].Video.URI == "" {
		if v.Filtered > 0 {
			return nil, nil, wire.ContentRejected(strings.Join(v.Reasons, " "))
		}
		return nil, nil, wire.Errorf(http.StatusBadGateway, "ai_provider_error", "the operation finished without a video")
	}
	data, err := p.download(ctx, v.Samples[0].Video.URI)
	if err != nil {
		return nil, nil, err
	}
	return &wire.MediaResult{Assets: []wire.Asset{{Data: data, MIME: "video/mp4"}}, Model: m.Code}, nil, nil
}

// download fetches a generated file; the URI needs the API key.
func (p *Provider) download(ctx context.Context, uri string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, uri, nil)
	if err != nil {
		return nil, err
	}
	req.Header = p.header()
	resp, err := p.HTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 512<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 400 {
		return nil, upstream.Fail(resp.StatusCode, body)
	}
	return body, nil
}

func (p *Provider) Cancel(ctx context.Context, _ catalog.Model, h provider.Handle) error {
	_, err := upstream.Do(ctx, p.HTTP, http.MethodPost, p.BaseURL+"/"+strings.TrimPrefix(h.ID, "/")+":cancel", p.header(), map[string]any{})
	return err
}

func veoImage(ctx context.Context, ref string) (map[string]any, error) {
	data, mime, err := upstream.Fetch(ctx, ref)
	if err != nil {
		return nil, wire.Errorf(http.StatusBadRequest, "invalid_request", "frame image: %v", err)
	}
	return map[string]any{"bytesBase64Encoded": base64.StdEncoding.EncodeToString(data), "mimeType": mime}, nil
}

// veoAspect: Veo renders 16:9 or 9:16.
func veoAspect(aspect string) string {
	a, b, ok := strings.Cut(aspect, ":")
	if !ok {
		return ""
	}
	var w, h float64
	fmt.Sscan(a, &w)
	fmt.Sscan(b, &h)
	if w <= 0 || h <= 0 {
		return ""
	}
	if h > w {
		return "9:16"
	}
	return "16:9"
}

func contains(list []string, v string) bool {
	for _, s := range list {
		if strings.EqualFold(s, v) {
			return true
		}
	}
	return false
}

// nearest picks the supported duration closest to the request.
func nearest(options []int, want int) int {
	if len(options) == 0 {
		return want
	}
	best := options[0]
	for _, d := range options {
		if abs(d-want) < abs(best-want) {
			best = d
		}
	}
	return best
}

func abs(n int) int {
	if n < 0 {
		return -n
	}
	return n
}

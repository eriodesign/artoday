// Package openai adapts OpenAI-compatible APIs: OpenAI itself, OpenRouter,
// LiteLLM, Ollama, vLLM and Google's OpenAI-compatible endpoint (chat), plus
// OpenAI's image API (gpt-image generate and edit).
package openai

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"mime/multipart"
	"net/http"
	"strings"
	"time"

	"creator-backend/internal/gateway/catalog"
	"creator-backend/internal/gateway/provider"
	"creator-backend/internal/gateway/providers/upstream"
	"creator-backend/internal/gateway/wire"
)

const DefaultBaseURL = "https://api.openai.com/v1"

type Provider struct {
	provider.Base
	Key     string
	BaseURL string
	HTTP    *http.Client
	// StreamUsage asks for token usage in streams (stream_options.include_usage).
	// Some compatible servers reject the field; a model can override it with
	// the `stream_usage` option.
	StreamUsage bool
}

func New(key, baseURL string) provider.Provider { return NewCompatible(key, baseURL, true) }

func NewCompatible(key, baseURL string, streamUsage bool) *Provider {
	if baseURL == "" {
		baseURL = DefaultBaseURL
	}
	return &Provider{Key: key, BaseURL: strings.TrimRight(baseURL, "/"), HTTP: &http.Client{Timeout: 10 * time.Minute}, StreamUsage: streamUsage}
}

func (*Provider) Name() string { return "openai" }

func upstreamOf(m catalog.Model) string {
	if m.Upstream != "" {
		return m.Upstream
	}
	return m.Code
}

func (p *Provider) header() http.Header {
	h := http.Header{}
	if p.Key != "" {
		h.Set("Authorization", "Bearer "+p.Key)
	}
	return h
}

// ─── chat ───

func (p *Provider) Chat(ctx context.Context, m catalog.Model, req *wire.ChatRequest, w wire.ChunkWriter) (*wire.ChatResponse, error) {
	body := maps.Clone(req.Raw)
	body["model"] = upstreamOf(m)
	// Per-model quirks: `drop: [temperature]`, `rename: {max_tokens: max_completion_tokens}`.
	if drop, ok := m.Options["drop"].([]any); ok {
		for _, k := range drop {
			if s, ok := k.(string); ok {
				delete(body, s)
			}
		}
	}
	if rename, ok := m.Options["rename"].(map[string]any); ok {
		for from, to := range rename {
			if v, ok := body[from]; ok {
				if s, ok := to.(string); ok && s != "" {
					body[s] = v
				}
				delete(body, from)
			}
		}
	}
	if reasoningModel(upstreamOf(m)) {
		// gpt-5 and o-series reject max_tokens and non-default sampling.
		if v, ok := body["max_tokens"]; ok {
			body["max_completion_tokens"] = v
			delete(body, "max_tokens")
		}
		delete(body, "temperature")
		delete(body, "top_p")
	}
	delete(body, "stream_options")
	if w == nil {
		delete(body, "stream")
		raw, err := upstream.Do(ctx, p.HTTP, http.MethodPost, p.BaseURL+"/chat/completions", p.header(), body)
		if err != nil {
			return nil, err
		}
		return decodeCompletion(raw)
	}
	body["stream"] = true
	if upstream.OptionBool(m.Options, "stream_usage", p.StreamUsage) {
		body["stream_options"] = map[string]any{"include_usage": true}
	}
	raw, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	hreq, err := http.NewRequestWithContext(ctx, http.MethodPost, p.BaseURL+"/chat/completions", bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	hreq.Header = p.header()
	hreq.Header.Set("Content-Type", "application/json")
	hreq.Header.Set("Accept", "text/event-stream")
	resp, err := p.HTTP.Do(hreq)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		errBody, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
		return nil, upstream.Fail(resp.StatusCode, errBody)
	}
	if strings.Contains(resp.Header.Get("Content-Type"), "application/json") {
		full, err := io.ReadAll(resp.Body)
		if err != nil {
			return nil, err
		}
		return decodeReplay(full)
	}
	out := &wire.ChatResponse{Streamed: true}
	sc := bufio.NewScanner(resp.Body)
	sc.Buffer(make([]byte, 0, 64<<10), 8<<20)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		payload, ok := strings.CutPrefix(line, "data:")
		if !ok {
			continue
		}
		payload = strings.TrimSpace(payload)
		if payload == "[DONE]" {
			break
		}
		var chunk map[string]any
		if json.Unmarshal([]byte(payload), &chunk) != nil {
			continue
		}
		if e, ok := chunk["error"]; ok && e != nil {
			raw, _ := json.Marshal(chunk)
			return nil, upstream.Fail(http.StatusBadGateway, raw)
		}
		if u, ok := chunk["usage"].(map[string]any); ok {
			readUsage(u, &out.Usage)
			delete(chunk, "usage") // the gateway sends the final usage with cost
		}
		if choices, ok := chunk["choices"].([]any); ok && len(choices) > 0 {
			if err := w(chunk); err != nil {
				return nil, err
			}
		}
	}
	if err := sc.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

func reasoningModel(id string) bool {
	id = strings.ToLower(id[strings.LastIndex(id, "/")+1:])
	if strings.HasPrefix(id, "gpt-5") {
		return true
	}
	return len(id) > 1 && id[0] == 'o' && id[1] >= '1' && id[1] <= '9'
}

func decodeCompletion(raw []byte) (*wire.ChatResponse, error) {
	var data map[string]any
	if err := json.Unmarshal(raw, &data); err != nil {
		return nil, fmt.Errorf("invalid chat response: %w", err)
	}
	out := &wire.ChatResponse{Raw: data}
	if u, ok := data["usage"].(map[string]any); ok {
		readUsage(u, &out.Usage)
	}
	if choices, ok := data["choices"].([]any); ok && len(choices) > 0 {
		c, _ := choices[0].(map[string]any)
		if c["finish_reason"] == "content_filter" {
			return nil, wire.ContentRejected("")
		}
	}
	return out, nil
}

// A compatible endpoint may ignore stream=true. The SSE writer replays
// normalized fields, whereas a regular JSON request returns Raw verbatim.
func decodeReplay(raw []byte) (*wire.ChatResponse, error) {
	out, err := decodeCompletion(raw)
	if err != nil {
		return nil, err
	}
	choices, _ := out.Raw["choices"].([]any)
	if len(choices) == 0 {
		return nil, fmt.Errorf("missing chat response choices")
	}
	first, _ := choices[0].(map[string]any)
	msg, _ := first["message"].(map[string]any)
	if msg == nil {
		return nil, fmt.Errorf("missing chat response message")
	}
	out.Content = (wire.Message{Content: msg["content"]}).Text()
	out.Reasoning, _ = msg["reasoning_content"].(string)
	if calls := msg["tool_calls"]; calls != nil {
		data, err := json.Marshal(calls)
		if err != nil {
			return nil, err
		}
		if err := json.Unmarshal(data, &out.ToolCalls); err != nil {
			return nil, fmt.Errorf("invalid chat tool calls: %w", err)
		}
	}
	out.FinishReason, _ = first["finish_reason"].(string)
	if out.FinishReason == "" {
		// The gateway otherwise fabricates a successful stop for partial plans.
		out.FinishReason = "incomplete"
	}
	return out, nil
}

func readUsage(u map[string]any, out *wire.Usage) {
	if v, ok := u["prompt_tokens"].(float64); ok {
		out.PromptTokens = int(v)
	}
	if v, ok := u["completion_tokens"].(float64); ok {
		out.CompletionTokens = int(v)
	}
	if v, ok := u["cost"].(float64); ok && v > 0 { // OpenRouter reports the billed amount
		out.CostUSD = v
	}
}

// ─── images ───

func (p *Provider) Submit(ctx context.Context, m catalog.Model, req *wire.MediaRequest) (*provider.Handle, *wire.MediaResult, error) {
	if req.Kind != "image" {
		return nil, nil, wire.Unsupported(req.Kind + " generation")
	}
	size := imageSize(req.AspectRatio)
	quality := quality(m, req.Resolution)
	var raw []byte
	var err error
	if len(req.ReferenceImages) == 0 {
		body := map[string]any{"model": upstreamOf(m), "prompt": prompt(req), "n": 1, "size": size}
		if quality != "" {
			body["quality"] = quality
		}
		raw, err = upstream.Do(ctx, p.HTTP, http.MethodPost, p.BaseURL+"/images/generations", p.header(), body)
	} else {
		raw, err = p.edit(ctx, m, req, size, quality)
	}
	if err != nil {
		return nil, nil, err
	}
	var data struct {
		Data []struct {
			B64 string `json:"b64_json"`
			URL string `json:"url"`
		} `json:"data"`
	}
	if err := json.Unmarshal(raw, &data); err != nil {
		return nil, nil, fmt.Errorf("invalid image response: %w", err)
	}
	res := &wire.MediaResult{Model: m.Code}
	for _, d := range data.Data {
		switch {
		case d.B64 != "":
			b, err := base64.StdEncoding.DecodeString(d.B64)
			if err != nil {
				return nil, nil, err
			}
			res.Assets = append(res.Assets, wire.Asset{Data: b, MIME: "image/png"})
		case d.URL != "":
			res.Assets = append(res.Assets, wire.Asset{URL: d.URL, MIME: "image/png"})
		}
	}
	return nil, res, nil
}

func (p *Provider) edit(ctx context.Context, m catalog.Model, req *wire.MediaRequest, size, quality string) ([]byte, error) {
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	_ = mw.WriteField("model", upstreamOf(m))
	_ = mw.WriteField("prompt", prompt(req))
	_ = mw.WriteField("size", size)
	if quality != "" {
		_ = mw.WriteField("quality", quality)
	}
	if f := upstream.Option(m.Options, "input_fidelity", ""); f != "" {
		_ = mw.WriteField("input_fidelity", f)
	}
	limit := m.MaxRefs
	if limit <= 0 {
		limit = 1
	}
	for i, ref := range req.ReferenceImages {
		if i >= limit {
			break
		}
		data, mime, err := upstream.Fetch(ctx, ref)
		if err != nil {
			return nil, wire.Errorf(http.StatusBadRequest, "invalid_request", "reference image %d: %v", i+1, err)
		}
		part, err := mw.CreatePart(map[string][]string{
			"Content-Disposition": {fmt.Sprintf(`form-data; name="image[]"; filename="ref%d%s"`, i+1, ext(mime))},
			"Content-Type":        {mime},
		})
		if err != nil {
			return nil, err
		}
		if _, err := part.Write(data); err != nil {
			return nil, err
		}
	}
	if err := mw.Close(); err != nil {
		return nil, err
	}
	hreq, err := http.NewRequestWithContext(ctx, http.MethodPost, p.BaseURL+"/images/edits", &buf)
	if err != nil {
		return nil, err
	}
	hreq.Header = p.header()
	hreq.Header.Set("Content-Type", mw.FormDataContentType())
	resp, err := p.HTTP.Do(hreq)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 128<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 400 {
		return nil, upstream.Fail(resp.StatusCode, body)
	}
	return body, nil
}

func prompt(req *wire.MediaRequest) string {
	if req.NegativePrompt == "" {
		return req.Prompt
	}
	return strings.TrimSpace(req.Prompt + "\n\nAvoid: " + req.NegativePrompt)
}

// imageSize maps an aspect ratio to the sizes gpt-image accepts.
func imageSize(aspect string) string {
	a, b, ok := strings.Cut(aspect, ":")
	if !ok {
		return "auto"
	}
	var w, h float64
	fmt.Sscan(a, &w)
	fmt.Sscan(b, &h)
	switch {
	case w <= 0 || h <= 0:
		return "auto"
	case w/h > 1.15:
		return "1536x1024"
	case h/w > 1.15:
		return "1024x1536"
	}
	return "1024x1024"
}

// quality maps the requested resolution through the model's `quality`
// option, e.g. {1k: medium, 2k: high, 4k: high}.
func quality(m catalog.Model, resolution string) string {
	if q, ok := m.Options["quality"].(map[string]any); ok {
		if s, ok := q[strings.ToLower(resolution)].(string); ok {
			return s
		}
		if s, ok := q["default"].(string); ok {
			return s
		}
	}
	return ""
}

func ext(mime string) string {
	switch mime {
	case "image/jpeg":
		return ".jpg"
	case "image/webp":
		return ".webp"
	}
	return ".png"
}

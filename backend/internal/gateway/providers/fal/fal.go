// Package fal adapts fal.ai's queue API. Each registry entry maps the
// request onto the model's own input schema with an `input` template and
// names where the result URLs are with `output` (see upstream.BuildInput).
package fal

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"creator-backend/internal/gateway/catalog"
	"creator-backend/internal/gateway/provider"
	"creator-backend/internal/gateway/providers/upstream"
	"creator-backend/internal/gateway/wire"
)

const DefaultBaseURL = "https://queue.fal.run"

type Provider struct {
	provider.Base
	Key     string
	BaseURL string
	HTTP    *http.Client
}

func New(key, baseURL string) provider.Provider {
	if baseURL == "" {
		baseURL = DefaultBaseURL
	}
	return &Provider{Key: key, BaseURL: strings.TrimRight(baseURL, "/"), HTTP: &http.Client{Timeout: 2 * time.Minute}}
}

func (*Provider) Name() string { return "fal" }

func (p *Provider) header() http.Header {
	h := http.Header{}
	h.Set("Authorization", "Key "+p.Key)
	return h
}

func (p *Provider) Submit(ctx context.Context, m catalog.Model, req *wire.MediaRequest) (*provider.Handle, *wire.MediaResult, error) {
	if m.Upstream == "" || len(m.Input) == 0 {
		return nil, nil, fmt.Errorf("fal model %s needs `upstream` and `input` in the registry", m.Code)
	}
	// fal accepts data: URIs wherever it takes a file URL.
	input, err := upstream.BuildInput(ctx, m.Input, req, nil)
	if err != nil {
		return nil, nil, err
	}
	raw, err := upstream.Do(ctx, p.HTTP, http.MethodPost, p.BaseURL+"/"+m.Upstream, p.header(), input)
	if err != nil {
		return nil, nil, err
	}
	var q struct {
		RequestID   string `json:"request_id"`
		StatusURL   string `json:"status_url"`
		ResponseURL string `json:"response_url"`
		CancelURL   string `json:"cancel_url"`
	}
	if err := json.Unmarshal(raw, &q); err != nil || q.RequestID == "" {
		return nil, nil, fmt.Errorf("invalid fal queue response")
	}
	// The status and result URLs use the app id, which is shorter than a
	// model path like fal-ai/kling-video/v2.1/standard/image-to-video.
	return &provider.Handle{ID: q.RequestID, Data: map[string]any{"status": q.StatusURL, "response": q.ResponseURL, "cancel": q.CancelURL}}, nil, nil
}

func (p *Provider) Poll(ctx context.Context, m catalog.Model, h provider.Handle) (*wire.MediaResult, *wire.Progress, error) {
	statusURL, _ := h.Data["status"].(string)
	responseURL, _ := h.Data["response"].(string)
	if statusURL == "" || responseURL == "" {
		return nil, nil, fmt.Errorf("fal job %s has no status URL", h.ID)
	}
	raw, err := upstream.Do(ctx, p.HTTP, http.MethodGet, statusURL, p.header(), nil)
	if err != nil {
		return nil, nil, err
	}
	var st struct {
		Status        string `json:"status"`
		QueuePosition int    `json:"queue_position"`
		Error         string `json:"error"`
	}
	if err := json.Unmarshal(raw, &st); err != nil {
		return nil, nil, fmt.Errorf("invalid fal status: %w", err)
	}
	switch st.Status {
	case "IN_QUEUE":
		return nil, &wire.Progress{Stage: "queued", Percent: 5}, nil
	case "IN_PROGRESS":
		return nil, &wire.Progress{Stage: "generating", Percent: 40}, nil
	case "COMPLETED":
	default:
		if st.Error != "" {
			return nil, nil, failure(st.Error)
		}
		return nil, &wire.Progress{Stage: "generating"}, nil
	}
	if st.Error != "" {
		return nil, nil, failure(st.Error)
	}
	raw, err = upstream.Do(ctx, p.HTTP, http.MethodGet, responseURL, p.header(), nil)
	if err != nil {
		return nil, nil, err
	}
	var out any
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, nil, fmt.Errorf("invalid fal result: %w", err)
	}
	path := m.Output
	if path == "" {
		path = map[string]string{"image": "images[].url", "video": "video.url", "audio": "audio.url"}[m.Modality]
	}
	urls := upstream.Extract(out, path)
	if len(urls) == 0 {
		if obj, ok := out.(map[string]any); ok {
			if flags, ok := obj["has_nsfw_concepts"].([]any); ok && len(flags) > 0 && flags[0] == true {
				return nil, nil, wire.ContentRejected("")
			}
		}
		return nil, nil, wire.Errorf(http.StatusBadGateway, "ai_provider_error", "fal returned no output at %q", path)
	}
	return &wire.MediaResult{Assets: upstream.Assets(urls, ""), Model: m.Code}, nil, nil
}

func (p *Provider) Cancel(ctx context.Context, _ catalog.Model, h provider.Handle) error {
	cancelURL, _ := h.Data["cancel"].(string)
	if cancelURL == "" {
		return nil
	}
	_, err := upstream.Do(ctx, p.HTTP, http.MethodPut, cancelURL, p.header(), nil)
	return err
}

func failure(msg string) error {
	if upstream.IsPolicy(msg) {
		return wire.ContentRejected(msg)
	}
	return wire.Errorf(http.StatusBadGateway, "ai_provider_error", "%s", msg)
}

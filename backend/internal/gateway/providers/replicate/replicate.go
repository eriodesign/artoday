// Package replicate adapts Replicate's predictions API. Registry entries use
// `upstream: owner/name` (official models) or `owner/name:version`, an
// `input` template and an optional `output` path (see upstream.BuildInput).
package replicate

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"strings"
	"time"

	"creator-backend/internal/gateway/catalog"
	"creator-backend/internal/gateway/provider"
	"creator-backend/internal/gateway/providers/upstream"
	"creator-backend/internal/gateway/wire"
)

const DefaultBaseURL = "https://api.replicate.com/v1"

// Data URLs above this size are uploaded through the files API first.
const inlineLimit = 256 << 10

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

func (*Provider) Name() string { return "replicate" }

func (p *Provider) header() http.Header {
	h := http.Header{}
	h.Set("Authorization", "Bearer "+p.Key)
	return h
}

type prediction struct {
	ID     string `json:"id"`
	Status string `json:"status"`
	Output any    `json:"output"`
	Error  any    `json:"error"`
	URLs   struct {
		Get    string `json:"get"`
		Cancel string `json:"cancel"`
	} `json:"urls"`
}

func (p *Provider) Submit(ctx context.Context, m catalog.Model, req *wire.MediaRequest) (*provider.Handle, *wire.MediaResult, error) {
	if m.Upstream == "" || len(m.Input) == 0 {
		return nil, nil, fmt.Errorf("replicate model %s needs `upstream` and `input` in the registry", m.Code)
	}
	input, err := upstream.BuildInput(ctx, m.Input, req, p.resolve)
	if err != nil {
		return nil, nil, err
	}
	url, body := p.BaseURL+"/models/"+m.Upstream+"/predictions", map[string]any{"input": input}
	if name, version, ok := strings.Cut(m.Upstream, ":"); ok && name != "" {
		url, body["version"] = p.BaseURL+"/predictions", version
	}
	h := p.header()
	if req.Kind == "image" {
		h.Set("Prefer", "wait=55") // most image models finish within the wait
	}
	raw, err := upstream.Do(ctx, p.HTTP, http.MethodPost, url, h, body)
	if err != nil {
		return nil, nil, err
	}
	return p.settle(m, raw)
}

func (p *Provider) Poll(ctx context.Context, m catalog.Model, h provider.Handle) (*wire.MediaResult, *wire.Progress, error) {
	get, _ := h.Data["get"].(string)
	if get == "" {
		get = p.BaseURL + "/predictions/" + h.ID
	}
	raw, err := upstream.Do(ctx, p.HTTP, http.MethodGet, get, p.header(), nil)
	if err != nil {
		return nil, nil, err
	}
	hd, res, err := p.settle(m, raw)
	if hd != nil {
		return nil, &wire.Progress{Stage: "generating"}, nil
	}
	return res, nil, err
}

// settle reads a prediction: finished (result), failed (error) or still
// running (handle).
func (p *Provider) settle(m catalog.Model, raw []byte) (*provider.Handle, *wire.MediaResult, error) {
	var pr prediction
	if err := json.Unmarshal(raw, &pr); err != nil {
		return nil, nil, fmt.Errorf("invalid replicate prediction: %w", err)
	}
	switch pr.Status {
	case "succeeded":
		urls := upstream.Extract(pr.Output, m.Output)
		if len(urls) == 0 {
			return nil, nil, wire.Errorf(http.StatusBadGateway, "ai_provider_error", "replicate returned no output")
		}
		return nil, &wire.MediaResult{Assets: upstream.Assets(urls, ""), Model: m.Code}, nil
	case "failed", "canceled":
		msg := fmt.Sprint(pr.Error)
		if pr.Error == nil {
			msg = "prediction " + pr.Status
		}
		if upstream.IsPolicy(msg) {
			return nil, nil, wire.ContentRejected(msg)
		}
		return nil, nil, wire.Errorf(http.StatusBadGateway, "ai_provider_error", "%s", msg)
	}
	if pr.ID == "" {
		return nil, nil, fmt.Errorf("invalid replicate prediction")
	}
	return &provider.Handle{ID: pr.ID, Data: map[string]any{"get": pr.URLs.Get, "cancel": pr.URLs.Cancel}}, nil, nil
}

func (p *Provider) Cancel(ctx context.Context, _ catalog.Model, h provider.Handle) error {
	url, _ := h.Data["cancel"].(string)
	if url == "" {
		url = p.BaseURL + "/predictions/" + h.ID + "/cancel"
	}
	_, err := upstream.Do(ctx, p.HTTP, http.MethodPost, url, p.header(), nil)
	return err
}

// resolve keeps public URLs and small data URLs; larger data URLs are
// uploaded to Replicate's file storage first.
func (p *Provider) resolve(ctx context.Context, ref string) (string, error) {
	if !strings.HasPrefix(ref, "data:") || len(ref) <= inlineLimit {
		return ref, nil
	}
	data, mime, err := upstream.Fetch(ctx, ref)
	if err != nil {
		return "", err
	}
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	part, err := mw.CreatePart(map[string][]string{
		"Content-Disposition": {`form-data; name="content"; filename="reference"`},
		"Content-Type":        {mime},
	})
	if err != nil {
		return "", err
	}
	if _, err := part.Write(data); err != nil {
		return "", err
	}
	if err := mw.Close(); err != nil {
		return "", err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.BaseURL+"/files", &buf)
	if err != nil {
		return "", err
	}
	req.Header = p.header()
	req.Header.Set("Content-Type", mw.FormDataContentType())
	resp, err := p.HTTP.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return "", err
	}
	if resp.StatusCode >= 400 {
		return "", upstream.Fail(resp.StatusCode, body)
	}
	var f struct {
		URLs struct {
			Get string `json:"get"`
		} `json:"urls"`
	}
	if err := json.Unmarshal(body, &f); err != nil || f.URLs.Get == "" {
		return "", fmt.Errorf("invalid replicate file response")
	}
	return f.URLs.Get, nil
}

// Package upstream holds what the HTTP provider adapters share: fetching
// reference images, mapping upstream errors to protocol errors, and the
// input/output templates that registry entries use for fal and Replicate.
package upstream

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"creator-backend/internal/gateway/wire"
	"creator-backend/internal/linkimport"
)

const maxFetch = 40 << 20

// Fetch returns the bytes and MIME type of a data: URL or a public http(s)
// URL. Private and loopback addresses are refused.
func Fetch(ctx context.Context, ref string) ([]byte, string, error) {
	ref = strings.TrimSpace(ref)
	if strings.HasPrefix(ref, "data:") {
		head, payload, ok := strings.Cut(ref, ",")
		if !ok {
			return nil, "", errors.New("malformed data URL")
		}
		mime := strings.TrimPrefix(strings.Split(head, ";")[0], "data:")
		var data []byte
		var err error
		if strings.HasSuffix(head, ";base64") {
			data, err = base64.StdEncoding.DecodeString(payload)
		} else {
			data = []byte(payload)
		}
		if err != nil {
			return nil, "", fmt.Errorf("data URL: %w", err)
		}
		if mime == "" {
			mime = http.DetectContentType(data)
		}
		return data, mime, nil
	}
	if !strings.HasPrefix(ref, "http://") && !strings.HasPrefix(ref, "https://") {
		return nil, "", fmt.Errorf("unsupported reference %q: send a data: URL or a public http(s) URL", truncate(ref, 60))
	}
	var policy linkimport.Policy
	if err := policy.CheckRawURL(ref); err != nil {
		return nil, "", fmt.Errorf("reference URL not allowed: %w", err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, ref, nil)
	if err != nil {
		return nil, "", err
	}
	resp, err := policy.NewSafeClient(60 * time.Second).Do(req)
	if err != nil {
		return nil, "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		return nil, "", fmt.Errorf("download reference: status %d", resp.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxFetch))
	if err != nil {
		return nil, "", err
	}
	mime := strings.TrimSpace(strings.Split(resp.Header.Get("Content-Type"), ";")[0])
	if mime == "" || mime == "application/octet-stream" {
		mime = http.DetectContentType(data)
	}
	return data, mime, nil
}

// DataURL encodes bytes as a data: URL.
func DataURL(data []byte, mime string) string {
	return "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(data)
}

// Do sends a JSON request (body may be nil) and returns the response body.
// Non-2xx responses become *wire.Error via Fail.
func Do(ctx context.Context, client *http.Client, method, url string, header http.Header, body any) ([]byte, error) {
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, url, reader)
	if err != nil {
		return nil, err
	}
	for k, v := range header {
		req.Header[k] = v
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	out, err := io.ReadAll(io.LimitReader(resp.Body, 256<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 400 {
		return nil, Fail(resp.StatusCode, out)
	}
	return out, nil
}

// Fail maps an upstream HTTP error to a protocol error.
func Fail(status int, body []byte) *wire.Error {
	msg := Message(body)
	switch {
	case IsPolicy(msg):
		return wire.ContentRejected(msg)
	case status == http.StatusTooManyRequests:
		return &wire.Error{Status: http.StatusTooManyRequests, Code: "ai_provider_rate_limited", Message: msg}
	case status == http.StatusUnauthorized || status == http.StatusForbidden:
		return &wire.Error{Status: http.StatusBadGateway, Code: "provider_auth_failed", Message: "the provider rejected the API key: " + msg}
	case status == http.StatusPaymentRequired:
		return &wire.Error{Status: http.StatusBadGateway, Code: "provider_out_of_credits", Message: msg}
	case status == http.StatusBadRequest || status == http.StatusUnprocessableEntity || status == http.StatusNotFound:
		return &wire.Error{Status: http.StatusBadRequest, Code: "invalid_request", Message: msg}
	}
	return &wire.Error{Status: http.StatusBadGateway, Code: "ai_provider_error", Message: msg}
}

// Message extracts a readable error from common provider error bodies.
func Message(body []byte) string {
	var v map[string]any
	if json.Unmarshal(body, &v) == nil {
		if e, ok := v["error"].(map[string]any); ok {
			if s, _ := e["message"].(string); s != "" {
				return s
			}
		}
		for _, k := range []string{"error", "detail", "message", "title"} {
			switch x := v[k].(type) {
			case string:
				if x != "" {
					return x
				}
			case []any:
				if raw, err := json.Marshal(x); err == nil {
					return truncate(string(raw), 400)
				}
			}
		}
	}
	return truncate(strings.TrimSpace(string(body)), 400)
}

// IsPolicy reports whether an upstream message is a safety refusal.
func IsPolicy(msg string) bool {
	m := strings.ToLower(msg)
	for _, w := range []string{"content policy", "content_policy", "safety", "moderation", "nsfw", "prohibited", "responsible ai", "sensitive content", "flagged"} {
		if strings.Contains(m, w) {
			return true
		}
	}
	return false
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n] + "…"
}

// ─── input templates ───

// Resolver turns a reference (data: or http URL) into what the provider
// accepts, e.g. an uploaded file URL. nil keeps references as they are.
type Resolver func(ctx context.Context, ref string) (string, error)

// BuildInput fills a registry `input` template from a media request.
//
// String values starting with "$" are variables, optionally piped through a
// filter: $prompt, $negative_prompt, $image_url (first reference or source
// image), $image_urls (all references), $source_image_url, $end_image_url,
// $aspect_ratio, $resolution, $duration, $seed. Filters: string, int,
// upper, lower, fal_size. Keys whose value is empty are left out. Other
// values (numbers, booleans, plain strings, nested maps) are copied as-is.
func BuildInput(ctx context.Context, tmpl map[string]any, req *wire.MediaRequest, resolve Resolver) (map[string]any, error) {
	refs := append([]string(nil), req.ReferenceImages...)
	source := req.SourceImageURL
	if source == "" && len(refs) > 0 {
		source = refs[0]
	}
	prompt := req.Prompt
	if req.NegativePrompt != "" && !mentions(tmpl, "$negative_prompt") {
		prompt = strings.TrimSpace(prompt + "\n\nAvoid: " + req.NegativePrompt)
	}
	fix := func(ref string) (string, error) {
		if ref == "" || resolve == nil {
			return ref, nil
		}
		return resolve(ctx, ref)
	}
	vars := map[string]func() (any, error){
		"prompt":          func() (any, error) { return prompt, nil },
		"negative_prompt": func() (any, error) { return req.NegativePrompt, nil },
		"aspect_ratio":    func() (any, error) { return req.AspectRatio, nil },
		"resolution":      func() (any, error) { return req.Resolution, nil },
		"duration":        func() (any, error) { return req.Duration, nil },
		"image_url":       func() (any, error) { return fix(source) },
		"source_image_url": func() (any, error) {
			return fix(source)
		},
		"end_image_url": func() (any, error) { return fix(req.EndImageURL) },
		"image_urls": func() (any, error) {
			out := make([]any, 0, len(refs))
			for _, r := range refs {
				u, err := fix(r)
				if err != nil {
					return nil, err
				}
				out = append(out, u)
			}
			return out, nil
		},
	}
	out := map[string]any{}
	for k, v := range tmpl {
		s, ok := v.(string)
		if !ok || !strings.HasPrefix(s, "$") {
			out[k] = v
			continue
		}
		name, filter, _ := strings.Cut(strings.TrimPrefix(s, "$"), "|")
		get, ok := vars[name]
		if !ok {
			return nil, fmt.Errorf("unknown template variable $%s", name)
		}
		val, err := get()
		if err != nil {
			return nil, err
		}
		val = applyFilter(val, filter)
		if empty(val) {
			continue
		}
		out[k] = val
	}
	return out, nil
}

func mentions(tmpl map[string]any, variable string) bool {
	for _, v := range tmpl {
		if s, ok := v.(string); ok && strings.HasPrefix(s, variable) {
			return true
		}
	}
	return false
}

func applyFilter(v any, filter string) any {
	switch filter {
	case "string":
		if n, ok := v.(int); ok {
			if n == 0 {
				return ""
			}
			return fmt.Sprint(n)
		}
	case "int":
		if s, ok := v.(string); ok {
			var n int
			fmt.Sscan(s, &n)
			return n
		}
	case "upper":
		if s, ok := v.(string); ok {
			return strings.ToUpper(s)
		}
	case "lower":
		if s, ok := v.(string); ok {
			return strings.ToLower(s)
		}
	case "fal_size":
		if s, ok := v.(string); ok {
			return FalImageSize(s)
		}
	}
	return v
}

func empty(v any) bool {
	switch x := v.(type) {
	case nil:
		return true
	case string:
		return x == ""
	case int:
		return x == 0
	case []any:
		return len(x) == 0
	}
	return false
}

// FalImageSize maps an aspect ratio to fal's image_size presets.
func FalImageSize(aspect string) string {
	switch aspect {
	case "1:1":
		return "square_hd"
	case "3:4", "2:3", "4:5":
		return "portrait_4_3"
	case "9:16":
		return "portrait_16_9"
	case "4:3", "3:2", "5:4":
		return "landscape_4_3"
	case "16:9", "21:9":
		return "landscape_16_9"
	}
	return ""
}

// Extract collects strings found at a dotted path. "[]" iterates an array:
// "images[].url", "video.url". An empty path takes the value itself (a
// string or a list of strings), as Replicate returns.
func Extract(v any, path string) []string {
	if path != "" {
		head, rest, _ := strings.Cut(path, ".")
		if name, ok := strings.CutSuffix(head, "[]"); ok {
			m, _ := v.(map[string]any)
			list, _ := m[name].([]any)
			var out []string
			for _, item := range list {
				out = append(out, Extract(item, rest)...)
			}
			return out
		}
		m, _ := v.(map[string]any)
		return Extract(m[head], rest)
	}
	switch x := v.(type) {
	case string:
		if x != "" {
			return []string{x}
		}
	case []any:
		var out []string
		for _, item := range x {
			out = append(out, Extract(item, "")...)
		}
		return out
	case map[string]any:
		if u, ok := x["url"].(string); ok && u != "" {
			return []string{u}
		}
	}
	return nil
}

// Assets turns URLs into media assets.
func Assets(urls []string, mime string) []wire.Asset {
	out := make([]wire.Asset, 0, len(urls))
	for _, u := range urls {
		out = append(out, wire.Asset{URL: u, MIME: mime})
	}
	return out
}

// Option reads a string option of a registry entry.
func Option(opts map[string]any, key, def string) string {
	if s, ok := opts[key].(string); ok && s != "" {
		return s
	}
	return def
}

// OptionBool reads a boolean option of a registry entry.
func OptionBool(opts map[string]any, key string, def bool) bool {
	if b, ok := opts[key].(bool); ok {
		return b
	}
	return def
}

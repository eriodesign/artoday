package gemini

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"creator-backend/internal/gateway/catalog"
	"creator-backend/internal/gateway/providers/upstream"
	"creator-backend/internal/gateway/wire"
)

func fake(t *testing.T, h http.HandlerFunc) (*Provider, string) {
	t.Helper()
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	return New("g-key", srv.URL+"/v1beta").(*Provider), srv.URL
}

func TestImage(t *testing.T) {
	var body map[string]any
	p, _ := fake(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1beta/models/gemini-3-pro-image-preview:generateContent" || r.Header.Get("x-goog-api-key") != "g-key" {
			t.Errorf("request %s", r.URL.Path)
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		_, _ = io.WriteString(w, `{"candidates":[{"content":{"parts":[{"text":"here"},{"inlineData":{"mimeType":"image/png","data":"`+base64.StdEncoding.EncodeToString([]byte("img"))+`"}}]}}]}`)
	})
	m := catalog.Model{Code: "gemini-pro-image", Upstream: "gemini-3-pro-image-preview", MaxRefs: 14, Options: map[string]any{"image_size": true}}
	ref := upstream.DataURL([]byte("ref"), "image/jpeg")
	_, res, err := p.Submit(context.Background(), m, &wire.MediaRequest{Kind: "image", Prompt: "p", AspectRatio: "3:4", Resolution: "2k", ReferenceImages: []string{ref}})
	if err != nil {
		t.Fatal(err)
	}
	if string(res.Assets[0].Data) != "img" {
		t.Fatalf("assets: %+v", res.Assets)
	}
	gen := body["generationConfig"].(map[string]any)
	cfg := gen["imageConfig"].(map[string]any)
	parts := body["contents"].([]any)[0].(map[string]any)["parts"].([]any)
	if cfg["aspectRatio"] != "3:4" || cfg["imageSize"] != "2K" || len(parts) != 2 || parts[0].(map[string]any)["inlineData"] == nil {
		t.Fatalf("request: %v", body)
	}
}

func TestImageBlocked(t *testing.T) {
	p, _ := fake(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, `{"candidates":[{"content":{"parts":[]},"finishReason":"IMAGE_SAFETY"}]}`)
	})
	_, _, err := p.Submit(context.Background(), catalog.Model{Code: "x"}, &wire.MediaRequest{Kind: "image", Prompt: "p"})
	var we *wire.Error
	if !errors.As(err, &we) || we.Code != "content_policy_violation" {
		t.Fatalf("got %v", err)
	}
}

func TestVeo(t *testing.T) {
	var polls atomic.Int32
	var body map[string]any
	var base string
	p, base := fake(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, ":predictLongRunning"):
			_ = json.NewDecoder(r.Body).Decode(&body)
			_, _ = io.WriteString(w, `{"name":"models/veo/operations/op1"}`)
		case r.URL.Path == "/v1beta/models/veo/operations/op1":
			if polls.Add(1) == 1 {
				_, _ = io.WriteString(w, `{"name":"op1","done":false}`)
				return
			}
			_, _ = io.WriteString(w, `{"done":true,"response":{"generateVideoResponse":{"generatedSamples":[{"video":{"uri":"`+base+`/v1beta/files/f1:download?alt=media"}}]}}}`)
		case r.URL.Path == "/v1beta/files/f1:download":
			if r.Header.Get("x-goog-api-key") != "g-key" {
				w.WriteHeader(http.StatusForbidden)
				return
			}
			_, _ = io.WriteString(w, "mp4")
		default:
			t.Errorf("unexpected %s", r.URL.Path)
		}
	})
	m := catalog.Model{Code: "gemini-veo", Upstream: "veo-3.1-fast-generate-preview", Modality: "video", Capabilities: []string{"t2v", "i2v", "first_last_frame"},
		Resolutions: []string{"720p", "1080p"}, Durations: []int{4, 6, 8}}
	frame := upstream.DataURL([]byte("frame"), "image/png")
	h, res, err := p.Submit(context.Background(), m, &wire.MediaRequest{Kind: "video", Prompt: "p", AspectRatio: "3:4", Duration: 5, Resolution: "720p", SourceImageURL: frame, EndImageURL: frame})
	if err != nil || res != nil || h == nil {
		t.Fatalf("submit: %v %v %v", h, res, err)
	}
	inst := body["instances"].([]any)[0].(map[string]any)
	params := body["parameters"].(map[string]any)
	if inst["image"] == nil || inst["lastFrame"] == nil || params["aspectRatio"] != "9:16" || params["durationSeconds"] != float64(4) || params["resolution"] != "720p" {
		t.Fatalf("request: %v", body)
	}
	if res, prog, err := p.Poll(context.Background(), m, *h); res != nil || prog == nil || err != nil {
		t.Fatalf("first poll: %v %v %v", res, prog, err)
	}
	res, _, err = p.Poll(context.Background(), m, *h)
	if err != nil || string(res.Assets[0].Data) != "mp4" {
		t.Fatalf("second poll: %+v %v", res, err)
	}
}

func TestChatUsesCompatEndpoint(t *testing.T) {
	p, _ := fake(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1beta/openai/chat/completions" || r.Header.Get("Authorization") != "Bearer g-key" {
			t.Errorf("request %s %q", r.URL.Path, r.Header.Get("Authorization"))
		}
		_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"ok"}}]}`)
	})
	req, _ := wire.DecodeChat([]byte(`{"messages":[{"role":"user","content":"hi"}]}`))
	if _, err := p.Chat(context.Background(), catalog.Model{Code: "gemini-flash", Upstream: "gemini-2.5-flash"}, req, nil); err != nil {
		t.Fatal(err)
	}
}

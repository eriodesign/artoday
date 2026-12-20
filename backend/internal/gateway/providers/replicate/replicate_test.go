package replicate

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"creator-backend/internal/gateway/catalog"
	"creator-backend/internal/gateway/providers/upstream"
	"creator-backend/internal/gateway/wire"
)

func TestImageWaitsAndVideoPolls(t *testing.T) {
	var body map[string]any
	var prefer string
	var uploads int
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer r8-key" {
			t.Errorf("auth %q", r.Header.Get("Authorization"))
		}
		switch r.URL.Path {
		case "/v1/models/black-forest-labs/flux-kontext-pro/predictions":
			prefer = r.Header.Get("Prefer")
			_ = json.NewDecoder(r.Body).Decode(&body)
			_, _ = io.WriteString(w, `{"id":"p1","status":"succeeded","output":"https://replicate.delivery/1.png"}`)
		case "/v1/files":
			uploads++
			_, _ = io.WriteString(w, `{"urls":{"get":"https://api.replicate.com/v1/files/f1"}}`)
		case "/v1/predictions":
			_ = json.NewDecoder(r.Body).Decode(&body)
			_, _ = io.WriteString(w, `{"id":"p2","status":"starting","urls":{"get":"`+srv.URL+`/v1/predictions/p2","cancel":"`+srv.URL+`/v1/predictions/p2/cancel"}}`)
		case "/v1/predictions/p2":
			_, _ = io.WriteString(w, `{"id":"p2","status":"succeeded","output":["https://replicate.delivery/v.mp4"]}`)
		default:
			t.Errorf("unexpected %s", r.URL.Path)
		}
	}))
	defer srv.Close()
	p := New("r8-key", srv.URL+"/v1").(*Provider)

	big := upstream.DataURL([]byte(strings.Repeat("x", inlineLimit)), "image/png")
	edit := catalog.Model{Code: "kontext", Upstream: "black-forest-labs/flux-kontext-pro", Modality: "image",
		Input: map[string]any{"prompt": "$prompt", "input_image": "$image_url", "output_format": "png"}}
	_, res, err := p.Submit(context.Background(), edit, &wire.MediaRequest{Kind: "image", Prompt: "p", ReferenceImages: []string{big}})
	if err != nil {
		t.Fatal(err)
	}
	if prefer != "wait=55" || uploads != 1 || body["input"].(map[string]any)["input_image"] != "https://api.replicate.com/v1/files/f1" || res.Assets[0].URL != "https://replicate.delivery/1.png" {
		t.Fatalf("image: prefer=%q uploads=%d body=%v res=%+v", prefer, uploads, body, res)
	}

	video := catalog.Model{Code: "v", Upstream: "owner/model:abc123", Modality: "video", Input: map[string]any{"prompt": "$prompt", "duration": "$duration"}}
	h, res, err := p.Submit(context.Background(), video, &wire.MediaRequest{Kind: "video", Prompt: "p", Duration: 5})
	if err != nil || res != nil || h == nil {
		t.Fatalf("video submit: %v %v %v", h, res, err)
	}
	if body["version"] != "abc123" || body["input"].(map[string]any)["duration"] != float64(5) {
		t.Fatalf("video body: %v", body)
	}
	res, _, err = p.Poll(context.Background(), video, *h)
	if err != nil || res.Assets[0].URL != "https://replicate.delivery/v.mp4" {
		t.Fatalf("video poll: %+v %v", res, err)
	}
}

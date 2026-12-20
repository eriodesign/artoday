package fal

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"creator-backend/internal/gateway/catalog"
	"creator-backend/internal/gateway/wire"
)

func TestQueue(t *testing.T) {
	var polls atomic.Int32
	var input map[string]any
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Key fal-key" {
			t.Errorf("auth %q", r.Header.Get("Authorization"))
		}
		switch r.URL.Path {
		case "/fal-ai/flux/dev":
			_ = json.NewDecoder(r.Body).Decode(&input)
			_, _ = io.WriteString(w, `{"request_id":"r1","status_url":"`+srv.URL+`/fal-ai/flux/requests/r1/status","response_url":"`+srv.URL+`/fal-ai/flux/requests/r1","cancel_url":"`+srv.URL+`/fal-ai/flux/requests/r1/cancel"}`)
		case "/fal-ai/flux/requests/r1/status":
			if polls.Add(1) == 1 {
				_, _ = io.WriteString(w, `{"status":"IN_PROGRESS"}`)
				return
			}
			_, _ = io.WriteString(w, `{"status":"COMPLETED"}`)
		case "/fal-ai/flux/requests/r1":
			_, _ = io.WriteString(w, `{"images":[{"url":"https://cdn.fal.test/1.png"}],"has_nsfw_concepts":[false]}`)
		default:
			t.Errorf("unexpected %s", r.URL.Path)
		}
	}))
	defer srv.Close()
	p := New("fal-key", srv.URL)
	m := catalog.Model{Code: "fal-flux-dev", Upstream: "fal-ai/flux/dev", Modality: "image", Output: "images[].url",
		Input: map[string]any{"prompt": "$prompt", "image_size": "$aspect_ratio|fal_size", "num_images": 1}}
	h, res, err := p.Submit(context.Background(), m, &wire.MediaRequest{Kind: "image", Prompt: "p", AspectRatio: "9:16"})
	if err != nil || res != nil {
		t.Fatalf("submit: %v %v", res, err)
	}
	if input["image_size"] != "portrait_16_9" || input["num_images"] != float64(1) || input["prompt"] != "p" {
		t.Fatalf("input: %v", input)
	}
	if res, prog, err := p.Poll(context.Background(), m, *h); res != nil || prog == nil || err != nil {
		t.Fatalf("first poll: %v %v %v", res, prog, err)
	}
	res, _, err = p.Poll(context.Background(), m, *h)
	if err != nil || len(res.Assets) != 1 || res.Assets[0].URL != "https://cdn.fal.test/1.png" {
		t.Fatalf("result: %+v %v", res, err)
	}
}

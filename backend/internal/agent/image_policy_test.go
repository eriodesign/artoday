package agent

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"creator-backend/internal/billing"
	"creator-backend/internal/config"
	"creator-backend/internal/rustai"
	"creator-backend/internal/workflow"
)

func TestImagePolicyMatchesNodeAndEditDefaults(t *testing.T) {
	const primary = "argolink-image-gpt26-sunburst"
	client := rustai.NewClient("https://example.test", "")
	client.ImagePrimary = primary
	e := &Engine{Cfg: &config.Config{RustAIImageModel: "image/default"}, RustAI: client}
	list := []rustai.ModelInfo{
		{Code: primary, ID: "gpt-image-2.6-sunburst", Modality: "image", IsDefault: true},
		{Code: "wavespeed-image-nano-banana-3", ID: "older", Modality: "image"},
		{Code: "argolink-image-nano-banana-pro", ID: "legacy", Modality: "image"},
	}
	for _, call := range e.resolveCalls(list, nil, modelSettings{}, modelSettings{}) {
		if call.Role == "image" && (call.Source != "engine" || call.Model != primary) {
			t.Errorf("different recommendation: %+v", call)
		}
	}
	req := &StreamRequest{}
	if e.editModel(req, nil) != "image/default" || e.transferModels(req, nil)[0] != "image/default" {
		t.Fatal("automatic request was pinned")
	}
	req.Preferences.ImageModel = "personal"
	if e.editModel(req, nil) != "personal" || e.transferModels(req, nil)[0] != "personal" {
		t.Fatal("lost user preference")
	}
	args := map[string]any{"model": "selected"}
	if e.editModel(req, args) != "selected" || e.transferModels(req, args)[0] != "selected" {
		t.Fatal("lost manual selection")
	}
}

// Exercise the single-reference canvas path with the real creator ledger but a
// local, synthetic catalog, gateway and PNG. Never query a live provider key.
func TestImageFallbackSettlesOneOriginalQuote(t *testing.T) {
	e, uid, conn := creditsEngine(t, 100)
	var out bytes.Buffer
	if err := png.Encode(&out, image.NewRGBA(image.Rect(0, 0, 240, 320))); err != nil {
		t.Fatal(err)
	}
	encoded := base64.StdEncoding.EncodeToString(out.Bytes())
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			fmt.Fprint(w, `{"data":[
    {"id":"gpt-image-2.6-sunburst","code":"primary","modality":"image","capabilities":{"max_reference_images":16},"pricing":{"per_image_tiers_usd":{"2k":0.015}}},
    {"id":"nano-banana-3","code":"backup","modality":"image","capabilities":{"max_reference_images":14},"pricing":{"per_image_tiers_usd":{"2k":0.020}}}
    ]}`)
		case "/v1/images/generations":
			var q rustai.ImageRequest
			if err := json.NewDecoder(r.Body).Decode(&q); err != nil {
				t.Error(err)
			}
			n := calls.Add(1)
			if !q.Async || len(q.ReferenceImages) != 1 || q.ReferenceImages[0] != "https://example.test/input.jpg" || q.AspectRatio != "3:4" || q.Resolution != "2k" {
				t.Errorf("lost canvas inputs: %+v", q)
			}
			if n == 1 && q.Model == "primary" {
				fmt.Fprint(w, `{"job_id":"1"}`)
				return
			}
			if n != 2 || q.Model != "backup" {
				t.Errorf("unexpected fallback %s / %d", q.Model, n)
			}
			fmt.Fprintf(w, `{"model":"nano-banana-3","cost_usd":"0.02","data":[{"b64_json":"%s"}]}`, encoded)
		case "/v1/jobs/1":
			fmt.Fprint(w, `{"job_id":"1","modality":"image","model":"gpt-image-2.6-sunburst","status":"failed","cost_usd":"0.00","error":{"code":"ai_image_no_output","fallback_allowed":true}}`)
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	e.Cfg.RustAIImageModel = "image/default"
	e.Cfg.RustAIAPIKey = "platform-test"
	e.Executor = &workflow.Executor{Cfg: e.Cfg}
	e.RustAI = rustai.NewClient(srv.URL, "")
	e.RustAI.ImagePrimary, e.RustAI.ImageFallback = "primary", "backup"
	stream := NewSinkStream(func(map[string]any) {})
	defer stream.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	prices, err := e.Credits.Prices(ctx, 0)
	if err != nil {
		t.Fatal(err)
	}
	expected := billing.WholeCredits(e.Credits.ToCredits(.015 * prices.Factor("image", "auto", "")))
	args := map[string]any{"prompt": "studio portrait", "count": 1, "reference_images": []string{"https://example.test/input.jpg"}, "resolution": "2K", "aspect_ratio": "3:4"}
	res, err := e.ExecuteTool(ctx, stream, &StreamRequest{Surface: "board", Source: "node"}, uid, "platform-test", "image-policy", "generate_image", args)
	if err != nil {
		t.Fatal(err)
	}
	c := creditsOf(t, res)
	if calls.Load() != 2 || res["model"] != "nano-banana-3" || c["reserved"] != expected || c["charged"] != expected || c["available"] != 100-expected {
		t.Fatalf("posts=%d model=%v ledger=%v expected=%v", calls.Load(), res["model"], c, expected)
	}
	if holds, _ := ledgerRows(t, conn, uid); holds != 1 {
		t.Fatalf("separate fallback reservation: %d", holds)
	}
	t.Logf("confirmed %v credits for the full node", expected)
}

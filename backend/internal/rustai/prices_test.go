package rustai

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestSuanxiPricing(t *testing.T) {
	rates := parsePricing(map[string]any{
		"per_image_tiers_usd":  map[string]any{"2K": "0.02", "4k": "0.025"},
		"per_second_tiers_usd": map[string]any{"720p": "0.196", "1080p": "0.483"},
		"per_ref_image_usd":    "0.004",
	})
	m := ModelInfo{Pricing: rates, Modality: "image", EstimatedUSD: 0.09}
	if m.Quote("4K", 5) != .025 || m.Quote("", 0) != .02 || m.Pricing.PerRef != .004 {
		t.Fatal("image tiers")
	}
	m.Modality = "video"
	if m.Quote("", 5) != .98 || m.Quote("1080P", 10) != 4.83 {
		t.Fatal("video tiers")
	}
	m.Pricing = Pricing{}
	if m.Quote("720p", 10) != .09 {
		t.Fatal("flat estimate must not be multiplied by duration")
	}
}

func TestSettlementPrecedence(t *testing.T) {
	data := map[string]any{"cost_usd": "0.33", "usage": map[string]any{"billed_usd": "0.43"}}
	if billed(data, .56) != .43 {
		t.Fatal("prefer billed amount over raw cost")
	}
	data["billed_usd"] = "0"
	if billed(data, .56) != 0 || billed(nil, .56) != .56 {
		t.Fatal("zero bill cannot fall back to a positive charge")
	}
}

func TestPriceCatalogIsolation(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		price := map[string]int{"Bearer a": 1, "Bearer b": 2, "": 3}[r.Header.Get("Authorization")]
		fmt.Fprintf(w, `{"data":[{"modality":"image","id":"model","code":"m","pricing":{"per_request_usd":"%d"}}]}`, price)
	}))
	defer srv.Close()
	c := Client{BaseURL: srv.URL, HTTP: srv.Client()}
	for _, key := range []string{"a", "b", "", "a", "b"} {
		got, e := c.ListModels(context.Background(), key, false)
		if e != nil || len(got) != 1 || got[0].EstimatedUSD != map[string]float64{"a": 1, "b": 2, "": 3}[key] || (got[0].PriceSource == "public") != (key == "") {
			t.Fatalf("price isolation failed for %q: %v", key, e)
		}
	}
}

func TestBlockAllModelRoutes(t *testing.T) {
	routes := []ModelInfo{{ID: "one", Code: "route1", Modality: "image", IsDefault: true}, {ID: "one", Code: "route2", Modality: "image"}, {ID: "two", Code: "other", Modality: "image"}}
	blocks := map[string]bool{"image:one": true}
	for _, code := range []string{"one", "route1", "route2", "image/default", "auto"} {
		if !Blocked(routes, blocks, "image", code) {
			t.Errorf("should block %q", code)
		}
	}
	if Blocked(routes, blocks, "image", "other") || Blocked(routes, blocks, "video", "one") {
		t.Fatal("unrelated model blocked")
	}
}

func TestStreamUsesCompletedJobInsteadOfPreauthorization(t *testing.T) {
	polls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer a" {
			t.Error("different credential")
		}
		switch r.URL.Path {
		case "/v1/chat/completions":
			w.Header().Set("Content-Type", "text/event-stream")
			w.Header().Set("X-AI-Cost-USD", "0.90")
			fmt.Fprintln(w, `data: {"id":"chatcmpl-123","choices":[{"delta":{"content":"abc"}}]}`)
			fmt.Fprintln(w, "data: [DONE]")
		case "/v1/jobs/job_123":
			polls++
			if polls == 1 {
				fmt.Fprint(w, `{"job_id":"123","status":"running","cost_usd":"0.90"}`)
				return
			}
			fmt.Fprint(w, `{"job_id":"123","status":"succeeded","cost_usd":"0.035"}`)
		default:
			t.Error("unexpected path")
		}
	}))
	defer srv.Close()
	c := Client{BaseURL: srv.URL, HTTP: srv.Client()}
	got, err := c.ChatCompletionStream(context.Background(), "a", ChatRequest{}, ChatStreamCallbacks{})
	if err != nil || got.Text != "abc" || got.CostUSD != .035 {
		t.Fatalf("stream settlement: %v, %v", got, err)
	}
}

func TestImageCatalogDefault(t *testing.T) {
	list := []ModelInfo{{Modality: "image", Code: "nano-banana-3"}, {Modality: "image", Code: "configured", IsDefault: true}}
	ensureImageDefault(list)
	if list[0].IsDefault {
		t.Fatal("overrode upstream default")
	}
	list[1].IsDefault = false
	ensureImageDefault(list)
	if !list[0].IsDefault {
		t.Fatal("missing image default")
	}
}

func TestImageConfirmedFree(t *testing.T) {
	for _, tc := range []struct {
		name   string
		result *ImageResult
		want   bool
	}{
		{"missing", &ImageResult{}, false},
		{"malformed", &ImageResult{Raw: map[string]any{"cost_usd": "unknown"}}, false},
		{"billed", &ImageResult{CostUSD: .015, Raw: map[string]any{"cost_usd": 0.0}}, false},
		{"paid usage", &ImageResult{Raw: map[string]any{"cost_usd": 0.0, "usage": map[string]any{"billed_usd": .02}}}, false},
		{"free job", &ImageResult{Raw: map[string]any{"billing": map[string]any{"charged_usd": "0"}}}, true},
	} {
		if tc.result.ConfirmedFree() != tc.want {
			t.Errorf("unexpected free classification for %s", tc.name)
		}
	}
}

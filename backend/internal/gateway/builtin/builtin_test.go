package builtin

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"creator-backend/internal/gateway"
	"creator-backend/internal/rustai"
)

func clearKeys(t *testing.T) {
	for _, k := range []string{"OPENAI_API_KEY", "GEMINI_API_KEY", "FAL_KEY", "REPLICATE_API_TOKEN", "SUANXI_API_KEY"} {
		t.Setenv(k, "")
	}
}

func TestMockOnlyWithoutKeys(t *testing.T) {
	clearKeys(t)
	g, enabled, err := New(Options{Logf: t.Logf})
	if err != nil {
		t.Fatal(err)
	}
	defer g.Close()
	if !slices.Equal(enabled, []string{"mock"}) || g.Registry().Len() != 4 {
		t.Fatalf("enabled %v, %d models", enabled, g.Registry().Len())
	}
}

func TestFalRoutesVideoByFirstFrame(t *testing.T) {
	clearKeys(t)
	t.Setenv("FAL_KEY", "fal-key")
	var posted []string
	var duration any
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodPost:
			posted = append(posted, r.URL.Path)
			var in map[string]any
			_ = json.NewDecoder(r.Body).Decode(&in)
			duration = in["duration"]
			_, _ = io.WriteString(w, `{"request_id":"r","status_url":"`+srv.URL+`/s","response_url":"`+srv.URL+`/o"}`)
		case http.MethodGet:
			if r.URL.Path == "/s" {
				_, _ = io.WriteString(w, `{"status":"COMPLETED"}`)
				return
			}
			_, _ = io.WriteString(w, `{"video":{"url":"https://cdn.fal.test/v.mp4"}}`)
		}
	}))
	defer srv.Close()
	override := filepath.Join(t.TempDir(), "models.yaml")
	if err := os.WriteFile(override, []byte("providers:\n  fal: {key_env: FAL_KEY, base_url: "+srv.URL+"}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	g, enabled, err := New(Options{ModelsFile: override, Keys: []string{"tok"}, PollEvery: 10 * time.Millisecond, Logf: t.Logf})
	if err != nil {
		t.Fatal(err)
	}
	defer g.Close()
	if !slices.Equal(enabled, []string{"fal"}) {
		t.Fatalf("enabled %v", enabled)
	}
	if _, ok := g.Registry().Get("mock-image"); ok {
		t.Fatal("mock must be off when a provider has a key")
	}
	c := rustai.NewClient(gateway.InprocBaseURL, "tok")
	c.HTTP.Transport = gateway.Transport(g)
	frame := "data:image/png;base64,iVBORw0KGgo="
	res, err := c.GenerateVideo(context.Background(), "", rustai.VideoRequest{Prompt: "turn", SourceImageURL: frame, Duration: 6}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if res.URL != "https://cdn.fal.test/v.mp4" || posted[0] != "/fal-ai/kling-video/v2.1/standard/image-to-video" || duration != "5" {
		t.Fatalf("video: %+v posted %v duration %v", res, posted, duration)
	}
	if res.CostUSD != 0.25 {
		t.Fatalf("cost %v, want 5s × $0.05", res.CostUSD)
	}
	if _, err := c.GenerateVideo(context.Background(), "", rustai.VideoRequest{Prompt: "city at night", Duration: 5}, nil); err != nil {
		t.Fatal(err)
	}
	if posted[1] != "/fal-ai/kling-video/v2.1/master/text-to-video" {
		t.Fatalf("text-to-video went to %s", posted[1])
	}
}

package agent

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"creator-backend/internal/config"
	"creator-backend/internal/rustai"
)

// A text-only video request must not go to an image-to-video endpoint.
func TestTextVideoAvoidsImageToVideoLines(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"data":[
    {"id":"alibaba/wan-2.6/image-to-video-flash","code":"wavespeed-video-wan26-flash","modality":"video","is_default":true},
    {"id":"kling-4.0","code":"argolink-video-kling-40","modality":"video"},
    {"id":"wan-3","code":"argolink-video-wan-3","modality":"video"}
    ]}`)
	}))
	defer srv.Close()
	// A key other than the client's default: its catalog is not in the shared cache.
	e := &Engine{Cfg: &config.Config{AIProvider: "rust"}, RustAI: rustai.NewClient(srv.URL, "")}
	models := e.CatalogForKey(context.Background(), "sk-user")
	if len(models) != 3 {
		t.Fatalf("catalog: %d models", len(models))
	}
	for _, c := range []struct{ in, want string }{
		{"wavespeed-video-wan26-flash", "argolink-video-wan-3"}, // same family
		{"video/default", "argolink-video-wan-3"},               // the default maps to the image-to-video line
		{"argolink-video-kling-40", "argolink-video-kling-40"},  // renders from text already
	} {
		if got := e.textVideoModel(models, c.in); got != c.want {
			t.Errorf("%s → %s, want %s", c.in, got, c.want)
		}
	}
}

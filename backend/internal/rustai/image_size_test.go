package rustai

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestImageWireSize(t *testing.T) {
	for _, tc := range []struct{ model, size, want string }{
		{"sx-muse-image", "2K", ""}, {"muse-image", "auto", ""},
		{"sx-anima-v1", "4K", ""}, {"anima-v1", "1K", ""},
		{"image/default", "2K", ""}, {"sx-gpt-image-2.6-economy", "1K", "1k"},
		{"other-muse-image", "2K", "2k"},
	} {
		t.Run(tc.model, func(t *testing.T) {
			s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/v1/models" {
					fmt.Fprint(w, `{"data":[{"id":"sx-muse-image","modality":"image","is_default":true}]}`)
					return
				}
				var body map[string]any
				if r.URL.Path != "/v1/images/generations" || json.NewDecoder(r.Body).Decode(&body) != nil {
					t.Error("invalid image submission")
					return
				}
				if got, exists := body["resolution"]; exists != (tc.want != "") || exists && got != tc.want {
					t.Errorf("resolution %v (present %t), expected %q", got, exists, tc.want)
				}
				if body["aspect_ratio"] != "3:4" || tc.model == "image/default" && body["model"] != "sx-muse-image" {
					t.Error("wrong aspect ratio or default model")
				}
				if tc.model == "sx-muse-image" {
					if refs, ok := body["reference_images"].([]any); !ok || len(refs) != 2 || refs[0] != "person" || refs[1] != "dress" {
						t.Error("lost outfit references or changed their order")
					}
				}
				fmt.Fprint(w, `{"data":[{"url":"https://example.test/image.jpg"}]}`)
			}))
			defer s.Close()
			req := ImageRequest{Model: tc.model, Resolution: tc.size, AspectRatio: "3:4", Prompt: "outfit"}
			if tc.model == "sx-muse-image" {
				req.ImageURLs = []string{"person", "dress"}
			}
			if _, err := NewClient(s.URL, "test").GenerateImage(context.Background(), "", req, nil); err != nil {
				t.Fatal(err)
			}
		})
	}
}

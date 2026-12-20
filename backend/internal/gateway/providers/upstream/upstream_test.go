package upstream

import (
	"context"
	"net/http"
	"reflect"
	"testing"

	"creator-backend/internal/gateway/wire"
)

func TestBuildInput(t *testing.T) {
	req := &wire.MediaRequest{Prompt: "a cat", NegativePrompt: "blur", AspectRatio: "3:4", Duration: 5, ReferenceImages: []string{"data:a", "data:b"}}
	got, err := BuildInput(context.Background(), map[string]any{
		"prompt":     "$prompt",
		"image_url":  "$image_url",
		"images":     "$image_urls",
		"size":       "$aspect_ratio|fal_size",
		"duration":   "$duration|string",
		"end":        "$end_image_url",
		"num_images": 1,
	}, req, func(_ context.Context, ref string) (string, error) { return "up:" + ref, nil })
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]any{
		"prompt":     "a cat\n\nAvoid: blur", // no $negative_prompt in the template: folded into the prompt
		"image_url":  "up:data:a",
		"images":     []any{"up:data:a", "up:data:b"},
		"size":       "portrait_4_3",
		"duration":   "5",
		"num_images": 1,
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %#v", got)
	}
	if _, err := BuildInput(context.Background(), map[string]any{"x": "$nope"}, req, nil); err == nil {
		t.Fatal("unknown variables must fail")
	}
}

func TestExtract(t *testing.T) {
	out := map[string]any{"images": []any{map[string]any{"url": "a"}, map[string]any{"url": "b"}}, "video": map[string]any{"url": "v"}}
	if got := Extract(out, "images[].url"); !reflect.DeepEqual(got, []string{"a", "b"}) {
		t.Fatalf("images: %v", got)
	}
	if got := Extract(out, "video.url"); !reflect.DeepEqual(got, []string{"v"}) {
		t.Fatalf("video: %v", got)
	}
	if got := Extract([]any{"x", "y"}, ""); !reflect.DeepEqual(got, []string{"x", "y"}) {
		t.Fatalf("list: %v", got)
	}
	if got := Extract("z", ""); !reflect.DeepEqual(got, []string{"z"}) {
		t.Fatalf("string: %v", got)
	}
}

func TestFail(t *testing.T) {
	cases := []struct {
		status int
		body   string
		code   string
	}{
		{429, `{"error":{"message":"slow down"}}`, "ai_provider_rate_limited"},
		{400, `{"error":{"message":"Your request was rejected by the safety system"}}`, "content_policy_violation"},
		{401, `{"error":"bad key"}`, "provider_auth_failed"},
		{422, `{"detail":[{"msg":"field required"}]}`, "invalid_request"},
		{500, `oops`, "ai_provider_error"},
	}
	for _, c := range cases {
		if e := Fail(c.status, []byte(c.body)); e.Code != c.code {
			t.Errorf("%d %s: got %s", c.status, c.body, e.Code)
		}
	}
	if e := Fail(500, nil); e.Status != http.StatusBadGateway {
		t.Fatal(e)
	}
}

func TestFetchRefusesPrivateHosts(t *testing.T) {
	if _, _, err := Fetch(context.Background(), "http://127.0.0.1/x.png"); err == nil {
		t.Fatal("loopback must be refused")
	}
	data, mime, err := Fetch(context.Background(), DataURL([]byte("hi"), "text/plain"))
	if err != nil || string(data) != "hi" || mime != "text/plain" {
		t.Fatalf("data URL: %q %q %v", data, mime, err)
	}
}

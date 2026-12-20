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
	"strings"
	"testing"

	"creator-backend/internal/rustai"
)

// Capture the actual image request, including the reference payload. A mock
// thumbnail alone cannot verify what was sent to the image model.
func TestCanvasImageReference(t *testing.T) {
	e, uid, _ := creditsEngine(t, 100)
	requests := make(chan rustai.ImageRequest, 10)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			fmt.Fprint(w, `{"data":[{"id":"fixture","code":"fixture","modality":"image","capabilities":{"max_reference_images":4}}]}`)
		case "/v1/images/generations":
			var req rustai.ImageRequest
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				t.Error(err)
			}
			requests <- req
			var pngData bytes.Buffer
			h := 240
			if req.AspectRatio == "3:4" {
				h = 320
			}
			if err := png.Encode(&pngData, image.NewRGBA(image.Rect(0, 0, 240, h))); err != nil {
				t.Error(err)
			}
			fmt.Fprintf(w, `{"model":"fixture","data":[{"b64_json":"%s"}]}`, base64.StdEncoding.EncodeToString(pngData.Bytes()))
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	e.RustAI = rustai.NewClient(srv.URL, "")
	e.Cfg.RustAIImageModel = "fixture"
	stream := NewSinkStream(func(map[string]any) {})
	defer stream.Close()
	const cover = "制作一张错题本封面，留出班级和姓名"
	const asset = "https://example.test/book.png"
	for _, tc := range []struct {
		name, prompt, aspect, role, target, want string
		raw                                      bool
	}{
		{"image only", "  ", "auto", "", "scene", "完整画面", false},
		{"cover", cover, "3:4", "", "cover", "正视展开", false},
		{"auto cover", "制作一个英语封面，以参考图书本正面的设计为参考", "auto", "", "cover", "原位替换为“英语”", false},
		{"square cover", cover, "1:1", "", "cover", "不合并", false},
		{"pattern", "提取图案", "auto", "", "artwork", "平面图案本身", false},
		{"explicit raw", cover, "3:4", "", "cover", cover, true},
		{"style", cover, "3:4", "style", "cover", "style reference", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := &StreamRequest{Source: "node", Surface: "board", References: []Reference{{ID: "book", Kind: "image", Width: 225, Height: 225, URL: asset, Role: tc.role}}}
			args := map[string]any{"canvas_reference": true, "canvas_target": tc.target, "reference_images": []string{"book"}, "aspect_ratio": tc.aspect, "prompt": tc.prompt, "raw": tc.raw}
			result, err := e.toolGenerateImage(context.Background(), stream, req, uid, "fixture-key", "test", args)
			if err != nil {
				t.Fatal(err)
			}
			if len(requests) != 1 {
				t.Fatalf("want one call, got %d", len(requests))
			}
			sent := <-requests
			ratio := tc.aspect
			if ratio == "auto" {
				ratio = "1:1"
				if tc.target == "cover" {
					ratio = "3:4"
				}
			}
			if len(sent.ReferenceImages) != 1 || sent.ReferenceImages[0] != asset || sent.AspectRatio != ratio || sent.EditOperation != "" || !strings.Contains(sent.Prompt, tc.want) || sent.Prompt != result["engine_prompt"] {
				t.Fatalf("lost reference, composition or ratio: %+v", sent)
			}
			if tc.target != "scene" && strings.Contains(sent.Prompt, "完整画面为构图母版") {
				t.Fatal("flat output must never inherit scene instructions")
			}
			if tc.raw && sent.Prompt != cover || tc.role != "" && strings.Contains(sent.Prompt, "构图母版") || tc.prompt == cover && !strings.Contains(sent.Prompt, cover) {
				t.Fatal(sent.Prompt)
			}
		})
	}
	for _, args := range []map[string]any{
		{}, {"canvas_reference": true, "reference_images": []string{"missing"}, "prompt": cover},
		{"market_app": "text_to_image", "reference_images": []string{asset}},
		{"market_screen": 2, "reference_images": []string{asset}},
	} {
		_, err := e.toolGenerateImage(context.Background(), stream, &StreamRequest{Source: "node", Surface: "board"}, uid, "fixture-key", "test", args)
		if err == nil || len(requests) != 0 {
			t.Fatal("invalid input reached model")
		}
	}
}

// Exercise the node entrypoints with local fixtures, including the requests that
// must be rejected before the first generation call.
func TestCanvasConnectedInputs(t *testing.T) {
	e, uid, _ := creditsEngine(t, 100)
	ctx := context.Background()
	stream := NewSinkStream(func(map[string]any) {})
	defer stream.Close()
	req := &StreamRequest{Source: "node", Surface: "board", References: []Reference{
		{ID: "subject", Kind: "image", URL: "https://example.test/subject.png", Width: 512, Height: 512},
		{ID: "layout", Kind: "image", URL: "https://example.test/style.png", Width: 540, Height: 960},
		{ID: "clip", Kind: "video", URL: "https://example.test/clip.mp4"},
	}}
	e.Cfg.AIProvider = "mock"
	e.RustAI = rustai.NewClient("http://127.0.0.1:1", "")
	for mode, want := range map[string]string{"copy_layout": "9:16", "style_transfer": "1:1"} {
		args := map[string]any{"image": "subject", "reference_images": []string{"layout"}, "mode": mode, "aspect_ratio": "auto"}
		result, err := e.toolEditImage(ctx, stream, req, uid, "", "edit", args)
		if err != nil || result["aspect_ratio"] != want {
			t.Fatalf("%s got %v, %v", mode, result["aspect_ratio"], err)
		}
		if mode == "style_transfer" && !strings.Contains(fmt.Sprint(result["engine_prompt"]), "visual style of image 2") {
			t.Fatal(result["engine_prompt"])
		}
	}
	for _, args := range []map[string]any{
		{"image": "missing", "reference_images": []string{"layout"}},
		{"image": "subject", "reference_images": []string{"layout", "missing"}},
	} {
		if _, err := e.toolEditImage(ctx, stream, req, uid, "", "edit", args); err == nil {
			t.Fatal("missing edit input accepted")
		}
	}
	if _, err := e.toolGenerateText(ctx, stream, req, "", "write", map[string]any{"source_text": "周六 10 点开幕", "style": "slogan"}); err != nil {
		t.Fatal(err)
	}
	if _, err := e.toolGenerateText(ctx, stream, req, "", "write", map[string]any{"source_text": "  "}); err == nil {
		t.Fatal("empty writing brief accepted")
	}

	video := make(chan rustai.VideoRequest, 8)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			fmt.Fprint(w, `{"data":[{"id":"fixture","code":"fixture","modality":"video","capabilities":{"max_reference_images":1}}]}`)
		case "/v1/videos/generations":
			var v rustai.VideoRequest
			if err := json.NewDecoder(r.Body).Decode(&v); err != nil {
				t.Error(err)
			}
			video <- v
			// Stop here: this test must never download a generated file.
			http.Error(w, "fixture stop", http.StatusBadRequest)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	e.RustAI = rustai.NewClient(srv.URL, "fixture-key")
	run := func(args map[string]any) error {
		args["model"] = "fixture"
		_, err := e.toolGenerateVideo(ctx, stream, req, uid, "fixture-key", "video", args)
		return err
	}
	err := run(map[string]any{"reference_images": []string{"subject"}})
	if len(video) != 1 {
		t.Fatalf("reference alone did not reach video endpoint: %v", err)
	}
	sent := <-video
	if len(sent.ReferenceImages) != 1 || sent.ReferenceImages[0] != req.References[0].URL || !strings.Contains(sent.Prompt, "natural motion") {
		t.Fatalf("lost subject: %+v", sent)
	}
	for _, args := range []map[string]any{
		{"prompt": "motion", "last_frame": "layout"},
		{"reference_videos": []string{"clip"}, "first_frame": "subject", "last_frame": "layout"},
		{"prompt": "motion", "reference_images": []string{"missing"}},
		{"prompt": "motion", "reference_videos": []string{"clip"}},
		{"reference_images": []string{"subject", "layout"}},
	} {
		if err := run(args); err == nil || len(video) > 0 {
			t.Fatalf("submitted invalid video inputs: %v, %v", args, err)
		}
	}
}

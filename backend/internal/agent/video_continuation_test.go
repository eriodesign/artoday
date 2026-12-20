package agent

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/jpeg"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"creator-backend/internal/rustai"
)

func TestContinuationReferenceReachesRenderer(t *testing.T) {
	eng, clip := referenceFixture(t, "-f", "lavfi", "-i", "color=yellow:s=90x160:d=4:r=30")
	const product, look = "https://cdn.example.com/item.jpg", "https://cdn.example.com/style.jpg"
	const model = "sx-minimax-h3-v2"
	req := &StreamRequest{Surface: "board", Source: "node", References: []Reference{
		{Kind: "video", ID: "v", URL: clip.URL}, {Kind: "image", ID: "p", URL: product}, {Kind: "image", ID: "g", URL: look},
	}}
	var data bytes.Buffer
	if err := jpeg.Encode(&data, image.NewRGBA(image.Rect(0, 0, 256, 360)), nil); err != nil {
		t.Fatal(err)
	}
	sent := make(chan bool, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			io.WriteString(w, `{"data":[{"id":"sx-minimax-h3-v2","code":"sx-minimax-h3-v2","modality":"video","capabilities":{"max_reference_images":3,"max_reference_videos":1,"max_reference_video_seconds":15}}]}`)
		case "/v1/videos/generations":
			var v rustai.VideoRequest
			if err := json.NewDecoder(r.Body).Decode(&v); err != nil || len(v.ReferenceImages) != 3 || len(v.ReferenceVideos) != 1 || v.ReferenceImages[0] != product || v.ReferenceImages[1] != look || !strings.Contains(v.Prompt, "reference image 3: PREVIOUS TAKE") {
				t.Error("invalid relay references")
				return
			}
			// The storage adapter may normalize the last frame to PNG.
			_, payload, ok := strings.Cut(v.ReferenceImages[2], ",")
			b, err := base64.StdEncoding.DecodeString(payload)
			config, _, decodeErr := image.DecodeConfig(bytes.NewReader(b))
			if !ok || err != nil || decodeErr != nil || config.Width != 256 || config.Height != 360 {
				t.Error("missing frame")
			}
			sent <- true
			io.WriteString(w, `{"video_url":"http://127.0.0.1:0/fixture.mp4"}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	eng.RustAI = rustai.NewClient(srv.URL, "sk-test")
	stream := NewAGUIStream(httptest.NewRecorder())
	args := map[string]any{"reference_videos": []string{"v"}, "reference_images": []string{"p", "g"}, "reference_roles": "product,continuity", "model": model, "duration": 4, "reference_start": 0, "reference_end": 4, "prompt": "Move forward."}
	if _, err := eng.dispatchTool(WithVideoContinuation(t.Context(), data.Bytes()), stream, req, 1, "sk-test", "render", "generate_video", args); err != nil || len(sent) != 1 {
		t.Fatalf("missing model request: %v", err)
	}
	if _, err := parseVideoSources(map[string]any{"reference_roles": "product,continuity,continuation"}, 3); err == nil {
		t.Error("user supplied continuation")
	}
}

func TestAutomaticCastFollowsSourceEntrances(t *testing.T) {
	roles := videoSources{"product", "continuity", "presenter", "supporting"}
	interval := &videoInterval{start: 5, end: 10}
	for _, auto := range []bool{false, true} {
		ctx := t.Context()
		if auto {
			ctx = WithVideoDirector(ctx)
		}
		body := interval.scenePerformance("Turn around.", 5, true, videoDirector(ctx))
		planned, _ := roles.planPrompts(body, "", "", "r2v", "minimax", videoDirector(ctx))
		actual := append(roles, "continuation").bindCastMode(planned, "minimax", true, nil, videoDirector(ctx))
		for _, p := range []string{planned, actual} {
			if strings.Contains(p, "default: opening only") == auto || strings.Contains(p, "Opening-only appearances") == auto || strings.Contains(p, "including later reappearances") != auto || !strings.Contains(p, "reference image 4: SUPPORTING ACTOR") {
				t.Fatalf("wrong visibility %t: %s", auto, p)
			}
		}
		if strings.Count(actual, "reference image 5: PREVIOUS TAKE") != 1 {
			t.Fatalf("lost handoff %s", actual)
		}
	}
}

func TestRawDirectEditContinuationReachesRenderer(t *testing.T) {
	eng, clip := referenceFixture(t, "-f", "lavfi", "-i", "color=green:s=90x160:d=4:r=30")
	const product = "https://cdn.example.com/item.jpg"
	var data bytes.Buffer
	if err := jpeg.Encode(&data, image.NewRGBA(image.Rect(0, 0, 180, 320)), nil); err != nil {
		t.Fatal(err)
	}
	var lastReq rustai.VideoRequest
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			io.WriteString(w, `{"data":[{"id":"sx-wan-3","code":"sx-wan-3","modality":"video","capabilities":{"max_reference_images":2,"max_reference_videos":5,"max_reference_video_seconds":15}},{"id":"sx-minimax-h3-v2","code":"sx-minimax-h3-v2","modality":"video","capabilities":{"max_reference_images":3,"max_reference_videos":1,"max_reference_video_seconds":15}}]}`)
		case "/v1/videos/generations":
			if err := json.NewDecoder(r.Body).Decode(&lastReq); err != nil {
				t.Error(err)
				return
			}
			io.WriteString(w, `{"video_url":"http://127.0.0.1:0/fixture.mp4"}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	eng.RustAI = rustai.NewClient(srv.URL, "sk-test")
	stream := NewAGUIStream(httptest.NewRecorder())

	// Case 1: text-only raw direct edit (0 user refs) -> tail frame becomes @Image 1.
	req0 := &StreamRequest{Surface: "board", Source: "node", References: []Reference{{Kind: "video", ID: "v", URL: clip.URL}}}
	args0 := map[string]any{"reference_videos": []string{"v"}, "model": "sx-wan-3", "duration": 4, "raw": true, "reference_start": 0, "reference_end": 4, "prompt": "Directly edit @Video 1. Replace background."}
	if _, err := eng.dispatchTool(WithVideoContinuation(t.Context(), data.Bytes()), stream, req0, 1, "sk-test", "edit2", "generate_video", args0); err != nil {
		t.Fatalf("text-only raw continuation failed: %v", err)
	}
	if len(lastReq.ReferenceImages) != 1 || !strings.HasPrefix(lastReq.ReferenceImages[0], "data:image/jpeg;base64,") || !strings.Contains(lastReq.Prompt, "@Image 1 is the exact final frame") {
		t.Fatalf("unexpected text-only raw payload: refs=%d prompt=%q", len(lastReq.ReferenceImages), lastReq.Prompt)
	}

	// Case 2: 1 product ref + MiniMax -> tail frame becomes reference image 2.
	req1 := &StreamRequest{Surface: "board", Source: "node", References: []Reference{{Kind: "video", ID: "v", URL: clip.URL}, {Kind: "image", ID: "p", URL: product}}}
	args1 := map[string]any{"reference_videos": []string{"v"}, "reference_images": []string{"p"}, "model": "sx-minimax-h3-v2", "duration": 4, "raw": true, "reference_start": 0, "reference_end": 4, "prompt": "Directly edit reference video 1."}
	if _, err := eng.dispatchTool(WithVideoContinuation(t.Context(), data.Bytes()), stream, req1, 1, "sk-test", "edit2", "generate_video", args1); err != nil {
		t.Fatalf("product raw continuation failed: %v", err)
	}
	if len(lastReq.ReferenceImages) != 2 || lastReq.ReferenceImages[0] != product || !strings.Contains(lastReq.Prompt, "reference image 2 is the exact final frame") {
		t.Fatalf("unexpected minimax raw payload: refs=%d prompt=%q", len(lastReq.ReferenceImages), lastReq.Prompt)
	}

	// Capacity checks for CheckRawVideoContinuation.
	catalog := []rustai.ModelInfo{{Code: "sx-wan-3", Modality: "video", MaxRefs: 2, MaxReferenceVideos: 5}}
	if err := CheckRawVideoContinuation("sx-wan-3", 0, catalog); err != nil {
		t.Fatalf("expected 0 refs to fit: %v", err)
	}
	if err := CheckRawVideoContinuation("sx-wan-3", 1, catalog); err != nil {
		t.Fatalf("expected 1 ref to fit: %v", err)
	}
	if err := CheckRawVideoContinuation("sx-wan-3", 2, catalog); err == nil {
		t.Fatal("expected full capacity to be rejected")
	}
	catalog[0].MaxRefsUnknown = true
	if err := CheckRawVideoContinuation("sx-wan-3", 0, catalog); err == nil {
		t.Fatal("expected unknown cap to be rejected")
	}
}

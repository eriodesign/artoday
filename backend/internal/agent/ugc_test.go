package agent

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"creator-backend/internal/config"
	"creator-backend/internal/rustai"
	"creator-backend/internal/storage"
)

func TestUGCMockCopyUsesRequestedShotCount(t *testing.T) {
	for input, want := range map[string]int{
		"Target language: zh. Output exactly 2 short lines":  2,
		"Target language: zh. Output exactly 5 short lines":  5,
		"Target language: en. Output exactly 12 short lines": 12,
		"Target language: en. Output exactly 13 short lines": 3,
		"Default": 3,
	} {
		lines := strings.Split(buildMockCopy("ugc", input, ""), "\n")
		if len(lines) != want {
			t.Fatalf("expected %d lines, got %d for %q", want, len(lines), input)
		}
	}
}

func TestUGCCopyAndFirstFrameRequests(t *testing.T) {
	const image = "https://cdn.example.com/approved-frame.png"
	const brief = "Target language: zh. Product: folding cup"
	const lines = "包里东西太多？\n手柄可以折起来。\n先量一下侧袋宽度。"
	calls := make(chan rustai.VideoRequest, 2)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/chat/completions":
			var chat rustai.ChatRequest
			if err := json.NewDecoder(r.Body).Decode(&chat); err != nil {
				t.Error(err)
				return
			}
			if len(chat.Messages) != 2 || !strings.Contains(mustJSON(chat.Messages[0].Content), "three short") ||
				!strings.Contains(mustJSON(chat.Messages[0].Content), "Never claim personal experience") ||
				chat.Messages[1].Content != brief {
				t.Error("missing UGC instructions or brief")
			}
			json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{
				"message": map[string]string{"role": "assistant", "content": lines},
			}}})
		case "/v1/videos/generations":
			var v rustai.VideoRequest
			if err := json.NewDecoder(r.Body).Decode(&v); err != nil {
				t.Error(err)
				return
			}
			calls <- v
			json.NewEncoder(w).Encode(map[string]any{"video_url": "http://" + r.Host + "/test.mp4"})
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	e := &Engine{Cfg: &config.Config{}, RustAI: rustai.NewClient(server.URL, "test"), Storage: storage.New(t.TempDir(), 100000)}
	req := &StreamRequest{Surface: "board", References: []Reference{{ID: "start", Kind: "image", URL: image}}}
	stream := NewSinkStream(func(map[string]any) {})
	result, err := e.toolGenerateText(context.Background(), stream, req, "test", "script", map[string]any{
		"style": "ugc", "instruction": brief,
	})
	if err != nil || result["style"] != "ugc" || result["text"] != lines {
		t.Fatalf("script result %v, error %v", result, err)
	}
	for _, speech := range []bool{true, false} {
		prompt := "Slow camera push. No people."
		if speech {
			prompt = "Say exactly:\n手柄可以折起来。"
		}
		_, err := e.toolGenerateVideo(context.Background(), stream, req, 1, "test", "clip", map[string]any{
			"first_frame": "start", "model": "test-i2v", "prompt": prompt, "aspect_ratio": "9:16", "duration": 8, "resolution": "720p", "generate_audio": speech,
		})
		if err != nil {
			t.Fatal(err)
		}
		select {
		case got := <-calls:
			if got.GenerateAudio == nil || *got.GenerateAudio != speech || got.SourceImageURL != image ||
				got.Duration != 8 || got.AspectRatio != "9:16" || got.Resolution != "720p" ||
				!strings.Contains(got.Prompt, prompt) || got.Model != "test-i2v" {
				t.Errorf("unexpected video payload %+v", got)
			}
		default:
			t.Fatal("missing video request")
		}
	}
}

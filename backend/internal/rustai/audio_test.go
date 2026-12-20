package rustai

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
)

func TestParseAudioAndLipsyncModels(t *testing.T) {
	cases := []struct {
		id         string
		modality   string
		wantMod    string
		wantCap    string
		forbidCap  string
		pricing    map[string]any
		want1K     float64
		wantPerSec float64
	}{
		{"minimax/speech-2.8-turbo", "audio", "audio", "speech", "t2v", map[string]any{"unit": "1000_chars", "per_1000_chars_usd": "0.09", "per_request_usd": "0.09"}, 0.09, 0},
		{"minimax/speech-2.8-hd", "audio", "audio", "speech", "t2v", map[string]any{"unit": "1000_chars", "per_1000_chars_usd": "0.15", "per_request_usd": "0.15"}, 0.15, 0},
		{"minimax/voice-clone", "audio", "audio", "voice_clone", "speech", map[string]any{"unit": "request", "per_request_usd": "2.40"}, 0, 0},
		{"minimax/voice-design", "audio", "audio", "voice_design", "speech", map[string]any{"unit": "request", "per_request_usd": "4.65"}, 0, 0},
		{"elevenlabs/eleven-v4-turbo", "audio", "audio", "speech", "t2v", map[string]any{"unit": "1000_chars", "per_1000_chars_usd": "0.06", "per_request_usd": "0.06"}, 0.06, 0},
		{"elevenlabs/eleven-v4", "audio", "audio", "speech", "t2v", map[string]any{"unit": "1000_chars", "per_1000_chars_usd": "0.12", "per_request_usd": "0.12"}, 0.12, 0},
		{"elevenlabs/eleven-v3", "audio", "audio", "speech", "t2v", map[string]any{"unit": "1000_chars", "per_1000_chars_usd": "0.30", "per_request_usd": "0.30"}, 0.30, 0},
		{"elevenlabs/dubbing-audio", "audio", "audio", "audio_dubbing", "speech", map[string]any{"unit": "second", "per_second_usd": "0.015", "per_request_usd": "0.015"}, 0, 0.015},
		{"elevenlabs/dubbing", "video", "video", "video_dubbing", "t2v", map[string]any{"unit": "second", "per_second_usd": "0.015", "per_request_usd": "0.015"}, 0, 0.015},
		{"sync/lipsync-3", "video", "video", "lipsync", "t2v", map[string]any{"unit": "second", "per_second_usd": "0.2025", "per_request_usd": "0.2025"}, 0, 0.2025},
		{"sync/lipsync-3/avatar", "video", "video", "lipsync_avatar", "t2v", map[string]any{"unit": "second", "per_second_usd": "0.2025", "per_request_usd": "0.2025"}, 0, 0.2025},
		{"sync/lipsync-2-pro", "video", "video", "lipsync", "t2v", map[string]any{"unit": "second", "per_second_usd": "0.1575", "per_request_usd": "0.1575"}, 0, 0.1575},
	}
	for _, tc := range cases {
		m, ok := parseV1Model(map[string]any{"id": tc.id, "modality": tc.modality, "pricing": tc.pricing})
		if !ok || m.Modality != tc.wantMod {
			t.Fatalf("%s: got mod=%q ok=%v", tc.id, m.Modality, ok)
		}
		if !slices.Contains(m.Capabilities, tc.wantCap) || slices.Contains(m.Capabilities, tc.forbidCap) {
			t.Fatalf("%s: unexpected caps=%v", tc.id, m.Capabilities)
		}
		if m.Pricing.Per1KChars != tc.want1K || m.Pricing.PerSecondFlat != tc.wantPerSec {
			t.Fatalf("%s: unexpected pricing=%+v", tc.id, m.Pricing)
		}
	}
}

func TestGenerateAudioAsyncPolling(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/audio/generations":
			var req AudioRequest
			_ = json.NewDecoder(r.Body).Decode(&req)
			if req.Model != "minimax/voice-design" || req.Prompt == "" {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			w.WriteHeader(http.StatusAccepted)
			_ = json.NewEncoder(w).Encode(map[string]any{"job_id": "job_aud_1", "status": "queued"})
		case "/v1/jobs/job_aud_1":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"status":     "succeeded",
				"billed_usd": 4.65,
				"output":     map[string]any{"audio_url": "https://cdn.example/trial.wav", "voice_id": "v_heroine_27"},
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	c := NewClient(srv.URL, "sk-test")
	c.pollInterval = 1
	res, err := c.GenerateAudio(context.Background(), "", AudioRequest{
		Model:  "minimax/voice-design",
		Prompt: "27岁、清冷、轻微气声",
		Text:   "你好",
	}, nil)
	if err != nil || res.VoiceID != "v_heroine_27" || res.URL != "https://cdn.example/trial.wav" || res.CostUSD != 4.65 {
		t.Fatalf("unexpected audio result: %+v / %v", res, err)
	}
}

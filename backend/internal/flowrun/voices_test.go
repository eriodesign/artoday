package flowrun

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"creator-backend/internal/rustai"
)

func TestVoiceAssignments(t *testing.T) {
	p := episodePlan{Ratio: "16:9", Language: "zh", Voices: map[string]string{"rain": "zf_xiaobei", "an": "zm_yunjian"}, Shots: []episodeShot{
		{Seconds: 5, Speaker: "rain", Line: "你好。"},
		{Seconds: 5, Speaker: "an", Line: "你好。"},
		{Seconds: 5},
		{Seconds: 5, Speaker: "rain", Line: "回家吧。"},
	}}
	jobs, err := p.voiceJobs()
	if err != nil || len(jobs) != 3 || jobs[2].Index != 3 || jobs[0].SID != 45 || jobs[1].SID != 49 || jobs[2].SID != jobs[0].SID {
		t.Fatalf("invalid jobs %+v %v", jobs, err)
	}
	for _, change := range []func(*episodePlan){
		func(q *episodePlan) { q.Voices = nil },
		func(q *episodePlan) { q.Voices = map[string]string{"rain": "zf_xiaobei", "an": "zf_xiaobei"} },
		func(q *episodePlan) { q.Voices = map[string]string{"rain": "../bad", "an": "zm_yunjian"} },
		func(q *episodePlan) { q.Shots[0].Speaker = "" },
		func(q *episodePlan) { q.Shots[0].Speaker = "other" },
		func(q *episodePlan) { q.Shots[0].Line = "  " },
		func(q *episodePlan) { q.Language = "en" },
	} {
		q := p
		q.Shots = append([]episodeShot(nil), p.Shots...)
		change(&q)
		if _, err := parseEpisode(q); err == nil {
			t.Fatal("invalid dub accepted")
		}
	}
	t.Setenv("ARTODAY_VOICE_DIR", t.TempDir())
	if _, err := p.synthesize(context.Background(), t.TempDir()); !errors.Is(err, ErrVoiceUnavailable) {
		t.Fatalf("unexpected fallback %v", err)
	}
}

func TestOfflineVoices(t *testing.T) {
	if !VoicesAvailable() {
		t.Skip("local voice pack not installed")
	}
	ctx := context.Background()
	for _, item := range []VoicePreview{
		{Language: "en", Voice: "af_heart", Line: "We meet again.", Seconds: 5},
		{Language: "zh", Voice: "zm_yunjian", Line: "明天见。", Seconds: 5},
	} {
		b, err := item.Render(ctx)
		if err != nil || !bytes.HasPrefix(b, []byte("RIFF")) || len(b) < 12000 {
			t.Fatalf("missing %s preview %v", item.Voice, err)
		}
	}
	dir := t.TempDir()
	p := episodePlan{Language: "zh", Voices: map[string]string{"A": "zf_xiaobei", "B": "zm_yunjian"}, Shots: []episodeShot{
		{Seconds: 5, Speaker: "A", Line: "明天见。"}, {Seconds: 5, Speaker: "B", Line: "明天见。"}, {Seconds: 5}, {Seconds: 5, Speaker: "A", Line: "明天见。"},
	}}
	tracks, err := p.synthesize(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	read := func(i int) []byte {
		b, err := os.ReadFile(tracks[i].path)
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	if !tracks[2].mute || tracks[2].path != "" || !bytes.Equal(read(0), read(3)) || bytes.Equal(read(0), read(1)) {
		t.Fatal("voice or silence mismatch")
	}
}

func TestMiniMaxVoicesAndDesign(t *testing.T) {
	if !CanJoinVideo() {
		t.Skip("ffmpeg unavailable")
	}
	wavPath := filepath.Join(t.TempDir(), "sample.wav")
	if out, err := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1.2", "-ar", "48000", "-ac", "1", wavPath).CombinedOutput(); err != nil {
		t.Fatal(err, string(out))
	}
	wavBytes, err := os.ReadFile(wavPath)
	if err != nil {
		t.Fatal(err)
	}
	wavHex := hex.EncodeToString(wavBytes)
	var lastEmotion string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/t2a_v2":
			var req map[string]any
			_ = json.NewDecoder(r.Body).Decode(&req)
			if vs, ok := req["voice_setting"].(map[string]any); ok {
				lastEmotion, _ = vs["emotion"].(string)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"base_resp":  map[string]any{"status_code": 0},
				"data":       map[string]any{"audio": wavHex},
				"extra_info": map[string]any{"audio_length": 1200},
			})
		case "/v1/voice_design":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"base_resp":   map[string]any{"status_code": 0},
				"voice_id":    "heroine_cold_01",
				"trial_audio": wavHex,
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	t.Setenv("MINIMAX_API_KEY", "test-key")
	t.Setenv("MINIMAX_SPEECH_BASE_URL", srv.URL)

	if !MiniMaxAvailable() {
		t.Fatal("MiniMax should report available")
	}
	if got := VoiceCatalog()["ja"]; len(got) == 0 {
		t.Fatal("MiniMax should expose multilingual catalog")
	}
	designed, err := DesignVoice(context.Background(), VoiceDesignRequest{Prompt: "27岁、清冷、轻微气声"})
	if err != nil || designed.VoiceID != "minimax:custom:heroine_cold_01" || !strings.HasPrefix(designed.Src, "data:audio/wav;base64,") {
		t.Fatalf("unexpected voice design result: %+v / %v", designed, err)
	}
	p := episodePlan{
		Language: "zh",
		Ratio:    "9:16",
		Voices: map[string]string{
			"heroine": designed.VoiceID,
			"hero":    "minimax:male-qn-jingying",
			"father":  "minimax:male-qn-chengshu",
			"narr":    "minimax:presenter_male",
		},
		Shots: []episodeShot{
			{Seconds: 5, Speaker: "heroine", Line: "你为什么不早说？", Delivery: "压低声音，愤怒质问"},
			{Seconds: 5, Speaker: "hero", Line: "现在还来得及。"},
			{Seconds: 5, Speaker: "father", Line: "都别吵了。"},
			{Seconds: 5, Speaker: "narr", Line: "雨一直下到天亮。"},
		},
	}
	tracks, err := p.synthesize(context.Background(), t.TempDir())
	if err != nil || len(tracks) != 4 || tracks[0].path == "" || tracks[3].path == "" {
		t.Fatalf("minimax synthesize failed: %+v / %v", tracks, err)
	}
	if lastEmotion != "" && lastEmotion != "angry" {
		// first shot was angry, later shots were neutral (empty)
		t.Fatalf("unexpected emotion: %q", lastEmotion)
	}
	if inferMiniMaxEmotion("压低声音，愤怒质问") != "angry" || inferMiniMaxEmotion("哽咽着说") != "sad" {
		t.Fatal("emotion inference mismatch")
	}
}

func TestSuanxiGatewayVoicesCloneAndLipsync(t *testing.T) {
	if !CanJoinVideo() {
		t.Skip("ffmpeg unavailable")
	}
	dir := t.TempDir()
	wavPath := filepath.Join(dir, "sample.wav")
	mp4Path := filepath.Join(dir, "clip.mp4")
	if out, err := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1.2", "-ar", "48000", "-ac", "1", wavPath).CombinedOutput(); err != nil {
		t.Fatal(err, string(out))
	}
	if out, err := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=blue:s=128x128:r=30:d=4", "-c:v", "libx264", mp4Path).CombinedOutput(); err != nil {
		t.Fatal(err, string(out))
	}
	wavBytes, _ := os.ReadFile(wavPath)
	mp4Bytes, _ := os.ReadFile(mp4Path)

	var seenSpeechModels []string
	var seenLipsyncModel string
	var srvURL string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/audio.wav":
			w.Header().Set("Content-Type", "audio/wav")
			_, _ = w.Write(wavBytes)
		case "/synced.mp4":
			w.Header().Set("Content-Type", "video/mp4")
			_, _ = w.Write(mp4Bytes)
		case "/v1/audio/generations":
			var req rustai.AudioRequest
			_ = json.NewDecoder(r.Body).Decode(&req)
			switch req.Model {
			case "minimax/voice-clone":
				if req.Consent == nil || !*req.Consent || req.Audio == "" {
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				_ = json.NewEncoder(w).Encode(map[string]any{"voice_id": "cloned_lead_01", "audio_url": srvURL + "/audio.wav", "billed_usd": 2.40})
			case "minimax/voice-design":
				_ = json.NewEncoder(w).Encode(map[string]any{"voice_id": "designed_lead_01", "audio_url": srvURL + "/audio.wav", "billed_usd": 4.65})
			default:
				seenSpeechModels = append(seenSpeechModels, req.Model)
				_ = json.NewEncoder(w).Encode(map[string]any{"audio_url": srvURL + "/audio.wav", "billed_usd": 0.01})
			}
		case "/v1/videos/generations":
			var req rustai.VideoRequest
			_ = json.NewDecoder(r.Body).Decode(&req)
			seenLipsyncModel = req.Model
			if req.Video == "" || req.Audio == "" {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"video_url": srvURL + "/synced.mp4", "billed_usd": 0.81})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()
	srvURL = srv.URL

	client := rustai.NewClient(srv.URL, "sk-test")

	// 1. Voice clone requires explicit consent
	if _, _, err := CloneVoiceViaGateway(context.Background(), client, "sk-test", nil, VoiceCloneRequest{AudioURL: "/storage/a.wav", Consent: false}, wavPath, "wav"); err == nil {
		t.Fatal("clone without consent must fail")
	}
	cloned, cost, err := CloneVoiceViaGateway(context.Background(), client, "sk-test", nil, VoiceCloneRequest{AudioURL: "/storage/a.wav", Consent: true}, wavPath, "wav")
	if err != nil || cloned.VoiceID != "minimax:custom:cloned_lead_01" || cost != 2.40 {
		t.Fatalf("clone failed: %+v cost=%v err=%v", cloned, cost, err)
	}

	// 2. Voice design through the SuanXi gateway
	designed, dCost, err := DesignVoiceViaGateway(context.Background(), client, "sk-test", "minimax/voice-design", VoiceDesignRequest{Prompt: "27岁、清冷、轻微气声"})
	if err != nil || designed.VoiceID != "minimax:custom:designed_lead_01" || dCost != 4.65 {
		t.Fatalf("design failed: %+v cost=%v err=%v", designed, dCost, err)
	}

	// 3. Full episode render with ElevenLabs V4 + MiniMax Speech 2.8 HD + Sync Lipsync 3
	gw := &SuanxiVoiceContext{Client: client, APIKey: "sk-test", SpeechModel: "minimax/speech-2.8-hd", LipsyncModel: "sync/lipsync-3"}
	p := episodePlan{
		Ratio: "9:16", Language: "zh", SpeechModel: "minimax/speech-2.8-hd", LipsyncModel: "sync/lipsync-3", DubbingLipsync: true,
		Voices: map[string]string{"a": cloned.VoiceID, "b": "elevenlabs:Rachel"},
		Shots: []episodeShot{
			{Seconds: 4, Speaker: "a", Line: "你终于来了。"},
			{Seconds: 4, Speaker: "b", Line: "一直都在。", Offscreen: true},
		},
		gateway: gw,
	}
	parsed, err := parseEpisode(p)
	if err != nil {
		t.Fatalf("parse failed: %v", err)
	}
	parsed.gateway = gw
	out, err := renderEpisode(context.Background(), t.TempDir(), parsed, []string{mp4Path, mp4Path}, nil)
	if err != nil || out == "" {
		t.Fatalf("renderEpisode with cloud lipsync failed: %v", err)
	}
	if seenLipsyncModel != "sync/lipsync-3" || len(seenSpeechModels) != 2 {
		t.Fatalf("unexpected gateway calls: speech=%v lipsync=%q", seenSpeechModels, seenLipsyncModel)
	}
}

package agent

import (
	"context"
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"creator-backend/internal/config"
	"creator-backend/internal/pubid"
	"creator-backend/internal/rustai"
	"creator-backend/internal/storage"
	"creator-backend/internal/videoanalysis"
)

func TestVideoIntervalGuardAndQuote(t *testing.T) {
	for _, args := range []map[string]any{
		{"reference_start": 0}, {"reference_end": 4}, {"reference_start": 1, "reference_end": 1},
		{"reference_start": -1, "reference_end": 4}, {"reference_start": math.NaN(), "reference_end": 4}, {"reference_start": 0, "reference_end": math.Inf(1)},
		{"reference_start": 0, "reference_end": 15.151}, {"reference_start": "abc", "reference_end": 4},
	} {
		if _, err := parseVideoInterval(args); err != errVideoInterval {
			t.Errorf("accepted invalid interval %v", args)
		}
	}
	if a, err := parseVideoInterval(nil); err != nil || a != nil {
		t.Fatal("legacy unsegmented clip unexpectedly changed")
	}
	if _, _, err := VideoReferenceWindow(nil); err != errVideoInterval {
		t.Fatal("missing segment accepted for assembly")
	}
	if a, b, err := VideoReferenceWindow(map[string]any{"reference_start": 0, "reference_end": 15.083}); err != nil || a != 0 || b != 15.083 {
		t.Fatal("assembly should keep the original clock")
	}
	start, err := parseVideoInterval(map[string]any{"reference_start": 0, "reference_end": 15.083})
	if err != nil || start.seconds() != 15 {
		t.Fatal("small final overrun should allow 15s without retiming")
	}
	model := rustai.ModelInfo{Modality: "video", Code: "movie", MaxReferenceVideoSeconds: 15, BillReferenceVideo: true}
	model.Pricing.PerSecond = map[string]float64{"720p": 1}
	args := map[string]any{"reference_start": "5.75", "reference_end": 10.76, "reference_video_seconds": 15, "model": "movie", "duration": 6, "resolution": "720p"}
	eng := &Engine{Cfg: &config.Config{}}
	if q := eng.EstimateWithCatalog(nil, "generate_video", args, []rustai.ModelInfo{model}); q != 12 {
		t.Errorf("expected 6 output + 6 billed source secs, got %.6f", q)
	}
	model.MaxReferenceVideoSeconds = 5
	if err := CheckVideoSources("generate_video", args, 0, []rustai.ModelInfo{model}); err != errVideoInterval {
		t.Fatalf("accepted 5.01s on a 5s model: %v", err)
	}
}

func TestVideoFixedDurationQuoteAfterEdits(t *testing.T) {
	model := rustai.ModelInfo{Modality: "video", Code: "movie", BillReferenceVideo: true}
	model.Pricing.PerSecond = map[string]float64{"720p": 1}
	eng := &Engine{Cfg: &config.Config{}}
	for _, tc := range []struct {
		target, limit     int
		source, old, want float64
	}{
		{5, 15, 34.8, 15, 10}, // shorter target
		{15, 15, 34.8, 5, 30}, // longer target
		{15, 8, 34.8, 5, 23},  // different model
		{15, 15, 7.2, 5, 23},  // source ends before the target
		{5, 15, 0, 15, 10},    // legacy graph without uncut duration
	} {
		args := map[string]any{"reference_roles": "product", "reference_video_seconds": tc.old,
			"model": "movie", "duration": tc.target, "resolution": "720p"}
		if tc.source > 0 {
			args["reference_source_seconds"] = tc.source
		}
		model.MaxReferenceVideoSeconds = tc.limit
		if got := eng.EstimateWithCatalog(nil, "generate_video", args, []rustai.ModelInfo{model}); got != tc.want {
			t.Errorf("quote for %+v: got %.6f", tc, got)
		}
	}
}

func TestVideoIntervalShotTiming(t *testing.T) {
	shots := []videoanalysis.ShotReport{{Shot: videoanalysis.Shot{Start: 0, End: 1.833}}, {Shot: videoanalysis.Shot{Start: 1.833, End: 4.083}}}
	cues := "Selected reference cues: cut timing and rhythm."
	if got := originalShotDirection(cues, shots); got != cues+"\nShot 1 [0.000-1.833s]\nShot 2 [1.833-4.083s]" {
		t.Fatalf("lost original cut points: %q", got)
	}
	custom := cues + "\nShot 1 [0-2.05s]: pause.\nShot 2 [2.05-4.083s]: blink."
	if got := originalShotDirection(custom, shots); got != custom {
		t.Fatalf("changed the directed timeline: %q", got)
	}
}

func TestVideoIntervalKeepsNormalSpeedAndAudio(t *testing.T) {
	if !videoanalysis.Available() {
		t.Skip("requires ffmpeg and ffprobe")
	}
	// A 20s recording. Red 0–4.5s, blue 4.5–6.5s, green 6.5–11s, red after 11s.
	raw, err := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-f", "lavfi", "-i",
		"color=c=red:s=90x160:d=20:r=30,drawbox=x=0:y=0:w=iw:h=ih:color=blue:t=fill:enable='gte(t,4.5)*lt(t,6.5)',drawbox=x=0:y=0:w=iw:h=ih:color=lime:t=fill:enable='gte(t,6.5)*lt(t,11)'",
		"-f", "lavfi", "-i", "sine=frequency=440:duration=20", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "-").Output()
	if err != nil {
		t.Fatal(err)
	}
	store := storage.New(t.TempDir(), 8<<20)
	sf, err := store.SaveBytes(raw, "mp4", "video/mp4", "source.mp4", "imports")
	if err != nil {
		t.Fatal(err)
	}
	const base = "https://creator.example.com"
	eng := &Engine{Storage: store, Cfg: &config.Config{AppURL: base}}
	ref := resolvedRef{URL: sf.URL}
	requested := &videoInterval{start: 4.5, end: 11}
	path, info, err := eng.cutVideoInterval(t.Context(), ref, requested)
	if err != nil {
		t.Fatal(err)
	}
	defer os.Remove(path)
	if !info.HasAudio || info.Duration != 6.5 || !isStandardFaststartMP4(path) {
		t.Fatalf("wrong analysis cut: %+v", info)
	}
	pub, seconds, err := eng.prepareVideoInterval(t.Context(), ref, requested, "minimax-h3-v2", motionGuide{})
	if err != nil || seconds != 6.5 || pub == base+sf.URL {
		t.Fatalf("wrong generation clip %s duration %.2fs (%v)", pub, seconds, err)
	}
	local, _, err := store.EnsureLocalMedia(t.Context(), strings.TrimPrefix(pub, base))
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{path, local} {
		frames, _, _, _, err := videoanalysis.DecodeRGBFrames(t.Context(), p, info, videoanalysis.DecodeOptions{TargetWidth: 18, MaxFrames: 300})
		if err != nil || len(frames) != 195 {
			t.Fatalf("expected 195 frames, got %d, err=%v", len(frames), err)
		}
		for i, f := range frames {
			ch := 2
			if i >= 60 {
				ch = 1
			}
			if f.Pix[ch] < 180 {
				t.Fatalf("incorrect color at frame %d, expected channel %d, got %v", i, ch, f.Pix[:3])
			}
		}
		audio, err := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-i", p, "-map", "0:a:0", "-ac", "1", "-ar", "8000", "-f", "s16le", "-").Output()
		if err != nil || len(audio) < 6*8000*2 {
			t.Fatal("missing reference audio")
		}
		crossings := 0
		for i := 2; i < 16000; i += 2 {
			if audio[i-1] >= 128 && audio[i+1] < 128 {
				crossings++
			}
		}
		if crossings < 436 || crossings > 444 {
			t.Fatalf("reference audio was sped up or slowed down: %dHz", crossings)
		}
	}
	if _, _, err := eng.prepareVideoInterval(t.Context(), ref, &videoInterval{start: 19, end: 24}, "minimax-h3-v2", motionGuide{}); err != errVideoInterval {
		t.Fatalf("out-of-range interval accepted: %v", err)
	}
	verifyIntervalHandoff(t, eng, sf.URL)
}

func verifyIntervalHandoff(t *testing.T, eng *Engine, source string) {
	t.Helper()
	var video rustai.VideoRequest
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/chat/completions":
			var planner struct {
				Messages []struct{ Content []struct{ Text string } }
			}
			if err := json.NewDecoder(r.Body).Decode(&planner); err != nil || len(planner.Messages) != 1 || len(planner.Messages[0].Content) != 5 {
				t.Errorf("missing contact sheet / roles: %v", err)
			} else {
				text := planner.Messages[0].Content[0].Text
				for _, want := range []string{"from 4.500s to 11.000s", "Use local time from zero", "Preserve fractional cut times", "Shot 2 [1.833-6.5s]", "Do not quote, translate", "off camera"} {
					if !strings.Contains(text, want) {
						t.Errorf("planner omitted %q", want)
					}
				}
			}
			// A planner that adds an inaccurate script and repeats explicit dialogue.
			_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"{\"product_garment\":false,\"garment_details\":\"\",\"video_prompt\":\"The lead asks Hello there, then the other voice says Try it.\",\"first_frame_prompt\":\"Opening shot\",\"script\":\"A completely different script\"}"}}]}`))
		case "/v1/videos/generations":
			if err := json.NewDecoder(r.Body).Decode(&video); err != nil {
				t.Error(err)
			}
			_, _ = w.Write([]byte(`{"video_url":"http://127.0.0.1:0/fixture.mp4"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	eng.RustAI = rustai.NewClient(server.URL, "sk-test")
	req := &StreamRequest{Surface: "board", Source: "node", References: []Reference{{Kind: "video", ID: "clip", URL: source}}}
	ids := []string{"p", "lead", "other"}
	for _, id := range ids {
		req.References = append(req.References, Reference{Kind: "image", ID: id, URL: "https://cdn.example.com/" + id + ".png"})
	}
	stream := NewAGUIStream(httptest.NewRecorder())
	const roles = "product,presenter,supporting"
	const direction = "Reference style only: cut timing and rhythm.\nShot 1 [0-1.833s]: Fleeting glance. Spoken words (verbatim): \"Hello there\".\nShot 2 [1.833-6.5s]: Supporting actor off camera. Spoken words (verbatim): \"Try it\"."
	args := map[string]any{
		"reference_images": ids, "reference_roles": roles, "video": "clip", "mode": "r2v", "duration": 7, "target_model": "minimax-h3-v2",
		"direction": direction, "reference_start": 4.5, "reference_end": 11,
		"brief": "Keep the wig's two-strand twists from @Image 5. The lead says \"Hello there\".",
	}
	out, err := eng.dispatchTool(t.Context(), stream, req, 1, "sk-test", "a", "analyze_video", args)
	if err != nil {
		t.Fatal(err)
	}
	if out["script"] != "Hello there\nTry it" || out["ref_duration"] != 6.5 {
		t.Fatalf("wrong analysis script or duration: %v", out)
	}
	_, err = eng.dispatchTool(t.Context(), stream, req, 1, "sk-test", "v", "generate_video", map[string]any{
		"reference_images": ids, "reference_roles": roles, "model": "minimax-h3-v2", "duration": 7, "generate_audio": true,
		"prompt": out["video_prompt"], "reference_videos": []string{"clip"}, "reference_start": 4.5, "reference_end": 11, "reference_video_seconds": 15,
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(video.ReferenceVideos) != 1 || strings.HasSuffix(video.ReferenceVideos[0], source) || video.ReferenceVideoSeconds != 6.5 || video.GenerateAudio == nil || !*video.GenerateAudio {
		t.Fatalf("wrong source timing/audio: %#v", video)
	}
	path, _, err := eng.Storage.EnsureLocalMedia(t.Context(), strings.TrimPrefix(video.ReferenceVideos[0], eng.Cfg.AppURL))
	if err != nil {
		t.Fatal(err)
	}
	if cut, err := videoanalysis.Probe(t.Context(), path); err != nil || !cut.HasAudio || cut.Duration != 6.5 {
		t.Fatalf("renderer did not receive original audio: %#v (%v)", cut, err)
	}
	for _, want := range []string{"Real-time performance at 1x.", "Hello there", "Try it", "Shot 1 [0-1.833s]", "Shot 2 [1.833-6.5s]", "distinct original voice", "remaining 0.50s", "Continue speaking off camera", "without another introduction", "The lead asks the assigned line"} {
		if strings.Count(video.Prompt, want) != 1 {
			t.Errorf("expected exactly one %q in %s", want, video.Prompt)
		}
	}
	if strings.Contains(video.Prompt, "style only") || strings.Contains(video.Prompt, "different script") {
		t.Fatal("conflicting prompt")
	}
	eng.Cfg.AIProvider = "mock"
	fallback, err := eng.dispatchTool(t.Context(), stream, req, 1, "", "fallback", "analyze_video", args)
	if err != nil {
		t.Fatal(err)
	}
	for _, prompt := range []string{video.Prompt, strArg(fallback, "video_prompt")} {
		if strings.Count(prompt, "two-strand twists") != 1 || strings.Count(prompt, "Hello there") != 1 ||
			strings.Contains(prompt, "@Image 5") || !strings.Contains(prompt, "reference image 1: PRODUCT") {
			t.Fatalf("lost product notes or duplicated dialogue: %s", prompt)
		}
	}
}

func referenceFixture(t *testing.T, inputs ...string) (*Engine, resolvedRef) {
	t.Helper()
	if !videoanalysis.Available() {
		t.Skip("requires ffmpeg and ffprobe")
	}
	src := filepath.Join(t.TempDir(), "reference.mp4")
	args := append([]string{"-v", "error", "-nostdin"}, inputs...)
	args = append(args, "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-movflags", "+faststart", src)
	if output, err := exec.CommandContext(t.Context(), "ffmpeg", args...).CombinedOutput(); err != nil {
		t.Fatalf("fixture: %v %s", err, output)
	}
	data, err := os.ReadFile(src)
	if err != nil {
		t.Fatal(err)
	}
	store := storage.New(t.TempDir(), 8<<20)
	sf, err := store.SaveBytes(data, "mp4", "video/mp4", "source.mp4", "imports")
	if err != nil {
		t.Fatal(err)
	}
	return &Engine{Storage: store, Cfg: &config.Config{AppURL: "https://creator.example.com"}}, resolvedRef{URL: sf.URL}
}

func TestVideoIntervalAACBoundAtFifteenSeconds(t *testing.T) {
	eng, ref := referenceFixture(t, "-f", "lavfi", "-i", "color=red:s=90x160:d=30:r=30",
		"-itsoffset", "0.4", "-f", "lavfi", "-i", "sine=frequency=220:sample_rate=44100:duration=8")
	for _, start := range []float64{0, 15} {
		ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
		path, info, err := eng.cutVideoInterval(ctx, ref, &videoInterval{start, start + 15})
		cancel()
		if err != nil {
			t.Fatalf("cut starting at %.1fs: %v", start, err)
		}
		defer os.Remove(path)
		if !info.HasAudio || info.Duration != 15 {
			t.Fatalf("wrong duration or missing sound %+v", info)
		}
		format, err := exec.CommandContext(t.Context(), "ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path).Output()
		if err != nil || strings.TrimSpace(string(format)) != "15.000000" {
			t.Fatalf("MP4 exceeds 15s: %s (%v)", format, err)
		}
		// A strict reader may count complete AAC packets including encoder
		// delay, even when an MP4 edit list shortens the playback duration.
		packets, err := exec.CommandContext(t.Context(), "ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=nb_frames", "-of", "csv=p=0", path).Output()
		count, parseErr := strconv.Atoi(strings.TrimSpace(string(packets)))
		if err != nil || parseErr != nil || count*1024 > 15*48000 {
			t.Fatalf("AAC including encoder delay exceeds 15s: %s (%v, %v)", packets, err, parseErr)
		}
		pcm, err := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-i", path, "-map", "0:a:0", "-ac", "1", "-ar", "8000", "-f", "s16le", "-").Output()
		if err != nil || len(pcm) > 15*16000 || len(pcm) < 1497*160 {
			t.Fatalf("decoded AAC should end within one packet before 15s: %d bytes (%v)", len(pcm), err)
		}
		p := videoanalysis.MeasureAudio(pcm, 0, 15)
		if start == 0 && (len(p.Quiet) != 2 || p.Quiet[0].Start != 0 || math.Abs(p.Quiet[0].End-.4) > .04 || math.Abs(p.Quiet[1].Start-8.4) > .04) {
			t.Fatalf("lost audio offset or early audio EOF: %+v", p)
		}
		if start == 15 && p.Audio != "silent" {
			t.Fatalf("expected quiet tail: %+v", p)
		}
	}
}

func TestVideoIntervalPictureStartsAfterSound(t *testing.T) {
	eng, ref := referenceFixture(t, "-itsoffset", "0.4", "-f", "lavfi", "-i", "color=red:s=90x160:d=3.6:r=30",
		"-f", "lavfi", "-i", "sine=frequency=220:d=4",
		"-vf", "drawbox=w=iw:h=ih:t=fill:c=blue:enable='gte(t,2)'", "-fps_mode", "passthrough")
	path, info, err := eng.cutVideoInterval(t.Context(), ref, &videoInterval{0, 4})
	if err != nil {
		t.Fatal(err)
	}
	defer os.Remove(path)
	frames, _, _, _, err := videoanalysis.DecodeRGBFrames(t.Context(), path, info, videoanalysis.DecodeOptions{TargetWidth: 18})
	if err != nil || len(frames) != 120 || frames[57].Pix[0] < 200 || frames[61].Pix[2] < 200 {
		t.Fatalf("picture shift changed the source cut at 2s: %d frames (%v)", len(frames), err)
	}
}

func TestVideoCutCacheScopeAndExpiry(t *testing.T) {
	path := filepath.Join(t.TempDir(), "source")
	if err := os.WriteFile(path, []byte("first"), 0600); err != nil {
		t.Fatal(err)
	}
	var cache videoCutCache
	interval := &videoInterval{3, 9}
	key := func(user int64, project pubid.ID, ref string) videoCutKey {
		ctx := withVideoCutScope(t.Context(), &StreamRequest{ProjectID: project}, user)
		return cutKey(ctx, path, ref, interval)
	}
	base := key(42, 1, "ref")
	cache.put(base, videoanalysis.VideoInfo{}, []byte("clip"))
	if hit, ok := cache.get(base); !ok || string(hit.raw) != "clip" {
		t.Fatal("owner did not receive the cached cut")
	}
	for _, other := range []videoCutKey{key(44, 1, "ref"), key(42, 2, "ref"), key(42, 1, "other"), key(0, 1, "ref")} {
		if _, ok := cache.get(other); ok {
			t.Fatal("cache leaked across users, projects or references")
		}
	}
	if err := os.WriteFile(path, []byte("other"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, ok := cache.get(key(42, 1, "ref")); ok {
		t.Fatal("replaced file kept stale cut")
	}
	cache.entries[0].expires = time.Now().Add(-time.Second)
	cache.expire()
	if len(cache.entries) != 0 || cache.bytes != 0 {
		t.Fatal("expired data retained")
	}
	for i := range 20 {
		k := base
		k.interval.start = float64(i)
		cache.put(k, videoanalysis.VideoInfo{}, []byte("clip"))
	}
	if len(cache.entries) != 16 || cache.bytes != 64 {
		t.Fatal("cut cache is not bounded")
	}
}

func TestFixedOpeningPlannerReusesAllSourcesAndSameCut(t *testing.T) {
	eng, ref := referenceFixture(t, "-f", "lavfi", "-i", "color=red:s=90x160:d=45:r=30,drawbox=w=iw:h=ih:t=fill:c=blue:enable='gte(t,12)'",
		"-f", "lavfi", "-i", "sine=frequency=220:d=45")
	var video rustai.VideoRequest
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/chat/completions":
			var planner struct {
				Messages []struct{ Content []struct{ Text string } }
			}
			if err := json.NewDecoder(r.Body).Decode(&planner); err != nil || len(planner.Messages) != 1 || len(planner.Messages[0].Content) != 7 {
				t.Errorf("expected text, contact sheet and five images: %v", err)
			} else {
				text := planner.Messages[0].Content[0].Text
				for _, key := range []string{"opening 10.000s at native speed", "Image 6: SUPPORTING ACTOR"} {
					if !strings.Contains(text, key) {
						t.Errorf("planner missing %q", key)
					}
				}
			}
			_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"{\"product_garment\":false,\"garment_details\":\"\",\"video_prompt\":\"Natural conversation\"}"}}]}`))
		case "/v1/videos/generations":
			if err := json.NewDecoder(r.Body).Decode(&video); err != nil {
				t.Error(err)
			}
			_, _ = w.Write([]byte(`{"video_url":"http://127.0.0.1:0/fixture.mp4"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	eng.RustAI = rustai.NewClient(server.URL, "sk-test")
	const roles = "product,scene,outfit,presenter,supporting"
	ids := strings.Split(roles, ",")
	req := &StreamRequest{ProjectID: 7, Surface: "board", Source: "node", References: []Reference{{ID: "clip", Kind: "video", URL: ref.URL}}}
	for _, id := range ids {
		req.References = append(req.References, Reference{ID: id, Kind: "image", URL: "https://cdn.example.com/" + id + ".png"})
	}
	stream := NewAGUIStream(httptest.NewRecorder())
	args := map[string]any{"reference_images": ids, "reference_roles": roles, "video": "clip", "duration": 10, "target_model": "minimax-h3-v2", "mode": "r2v"}
	out, err := eng.dispatchTool(t.Context(), stream, req, 41, "sk-test", "plan", "analyze_video", args)
	if err != nil {
		t.Fatal(err)
	}
	if out["ref_duration"] != float64(10) || out["shot_count"] != 1 {
		t.Fatalf("planner included late cut: duration %v shots %v", out["ref_duration"], out["shot_count"])
	}

	// Leave ffprobe available, but make a second encode impossible.
	probe, err := exec.LookPath("ffprobe")
	if err != nil {
		t.Fatal(err)
	}
	bin := t.TempDir()
	if err := os.Symlink(probe, filepath.Join(bin, "ffprobe")); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin)
	_, err = eng.dispatchTool(t.Context(), stream, req, 41, "sk-test", "render", "generate_video", map[string]any{
		"reference_images": ids, "reference_roles": roles, "reference_videos": []string{"clip"}, "duration": 10, "model": "minimax-h3-v2", "prompt": out["video_prompt"],
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(video.ReferenceImages) != 5 || video.ReferenceVideoSeconds != 10 || strings.Count(video.Prompt, "Real-time performance at 1x.") != 1 || strings.Count(video.Prompt, "reference image 5: SUPPORTING ACTOR") != 1 {
		t.Fatalf("wrong handoff: %d images %v seconds, prompt %q", len(video.ReferenceImages), video.ReferenceVideoSeconds, video.Prompt)
	}
}

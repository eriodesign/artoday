package agent

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"creator-backend/internal/config"
	"creator-backend/internal/pubid"
	"creator-backend/internal/rustai"
	"creator-backend/internal/storage"
	"creator-backend/internal/videoanalysis"
)

func TestAnalyzeVideoAndReferenceVideoRouting(t *testing.T) {
	if !boardToolNames["analyze_video"] || ToolDisplayTitle("analyze_video") != "爆款视频拆解" {
		t.Fatal("analyze_video must be registered in boardToolNames and ToolDisplayTitle")
	}

	var capturedVideoReq rustai.VideoRequest
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/videos/generations":
			if err := json.NewDecoder(r.Body).Decode(&capturedVideoReq); err != nil {
				t.Fatalf("decode video req: %v", err)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"video_url": "https://cdn.example.com/out.mp4",
				"cost_usd":  0.64,
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	eng := &Engine{
		Cfg:     &config.Config{AIProvider: "mock"},
		RustAI:  rustai.NewClient(srv.URL, "sk-test"),
		Storage: storage.New(t.TempDir(), 20*1024*1024),
	}

	// 1. Analyze video in mock mode produces blueprint, video_prompt, first_frame_prompt and script.
	req := &StreamRequest{
		Surface: "board",
		References: []Reference{
			{ID: "vid1", Label: "视频1", Kind: "video", URL: "https://cdn.example.com/viral.mp4", RemoteURL: "https://cdn.example.com/viral.mp4"},
			{ID: "img1", Label: "图1", Kind: "image", URL: "https://cdn.example.com/product.png", RemoteURL: "https://cdn.example.com/product.png"},
		},
	}
	res, err := eng.dispatchTool(context.Background(), NewAGUIStream(httptest.NewRecorder()), req, 1, "", "tc1", "analyze_video", map[string]any{
		"video":            "视频1",
		"reference_images": []any{"图1"},
		"language":         "English",
		"duration":         "5",
		"aspect_ratio":     "9:16",
		"target_model":     "minimax-h3-v2",
	})
	if err != nil {
		t.Fatalf("analyze_video failed: %v", err)
	}
	if res["duration"] != 5 {
		t.Fatalf("expected string duration \"5\" parsed as 5, got %v", res["duration"])
	}
	if strArg(res, "video_prompt") == "" || strArg(res, "first_frame_prompt") == "" || strArg(res, "script") == "" {
		t.Fatalf("expected prompts and script from analyze_video, got %+v", res)
	}

	// 2. generate_video with minimax-h3-v2 + reference_videos sends R2V payload (NO start_image / source_image_url).
	_, err = eng.dispatchTool(context.Background(), NewAGUIStream(httptest.NewRecorder()), req, 1, "sk-test", "tc2", "generate_video", map[string]any{
		"model":            "minimax-h3-v2",
		"prompt":           "Replicate reference video 1 with product from reference image 1",
		"reference_videos": []any{"视频1"},
		"reference_images": []any{"图1"},
		"first_frame":      "图1", // must NOT be sent as source_image_url in R2V mode
		"duration":         10,
		"resolution":       "768p",
		"aspect_ratio":     "9:16",
		"language":         "English",
	})
	if err != nil {
		t.Fatalf("generate_video R2V failed: %v", err)
	}
	if capturedVideoReq.SourceImageURL != "" || capturedVideoReq.EndImageURL != "" {
		t.Fatalf("R2V must not send source_image_url/end_image_url: %+v", capturedVideoReq)
	}
	if len(capturedVideoReq.ReferenceVideos) != 1 || capturedVideoReq.ReferenceVideos[0] != "https://cdn.example.com/viral.mp4" {
		t.Fatalf("expected reference_videos forwarded, got %+v", capturedVideoReq.ReferenceVideos)
	}
	if len(capturedVideoReq.ReferenceImages) != 1 || capturedVideoReq.ReferenceImages[0] != "https://cdn.example.com/product.png" {
		t.Fatalf("expected reference_images forwarded, got %+v", capturedVideoReq.ReferenceImages)
	}

	// 3. Switching to a non-R2V model (veo3.1) gracefully degrades to I2V using product/keyframe image.
	capturedVideoReq = rustai.VideoRequest{}
	_, err = eng.dispatchTool(context.Background(), NewAGUIStream(httptest.NewRecorder()), req, 1, "sk-test", "tc3", "generate_video", map[string]any{
		"model":            "google/veo3.1-fast/image-to-video",
		"prompt":           "Product demo video",
		"reference_videos": []any{"视频1"},
		"reference_images": []any{"图1"},
		"duration":         8,
		"resolution":       "720p",
		"aspect_ratio":     "9:16",
	})
	if err != nil {
		t.Fatalf("generate_video non-R2V fallback failed: %v", err)
	}
	if len(capturedVideoReq.ReferenceVideos) != 0 {
		t.Fatalf("non-R2V model must not receive reference_videos: %+v", capturedVideoReq.ReferenceVideos)
	}
	if capturedVideoReq.SourceImageURL != "https://cdn.example.com/product.png" {
		t.Fatalf("expected non-R2V fallback to promote first image as source_image_url, got %q", capturedVideoReq.SourceImageURL)
	}
}

func TestPrepareR2VVideoRefAutoTrimsLongClipAndRejectsTooShort(t *testing.T) {
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("ffmpeg not installed")
	}
	if _, err := exec.LookPath("ffprobe"); err != nil {
		t.Skip("ffprobe not installed")
	}

	store := storage.New(t.TempDir(), 40*1024*1024)
	eng := &Engine{
		Cfg:     &config.Config{AppURL: "https://artoday.app"},
		Storage: store,
	}

	// 1. Long 18s clip exceeds MiniMax-H3's 15s single-clip limit -> must auto-trim to <= 14s and publish HTTPS URL.
	longMP4, err := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=red:s=160x284:d=18:r=12",
		"-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "-").Output()
	if err != nil || len(longMP4) == 0 {
		t.Fatalf("generate long mp4: %v", err)
	}
	sfLong, err := store.SaveBytes(longMP4, "mp4", "video/mp4", "long_tiktok.mp4", "imports")
	if err != nil {
		t.Fatalf("save long mp4: %v", err)
	}
	pub, usedSec, err := eng.prepareR2VVideoRef(context.Background(), resolvedRef{URL: sfLong.URL}, "minimax-h3-v2", 10, nil, motionGuide{})
	if err != nil {
		t.Fatalf("prepareR2VVideoRef long clip failed: %v", err)
	}
	if !strings.HasPrefix(pub, "https://artoday.app/storage/imports/") || pub == "https://artoday.app"+sfLong.URL {
		t.Fatalf("expected trimmed public URL different from original, got %q", pub)
	}
	if usedSec < 10 || usedSec > 14.5 {
		t.Fatalf("expected auto-trimmed duration in [10, 14.5], got %.1f", usedSec)
	}

	// 2. Too-short 1s clip -> must fail cleanly with friendly duration error.
	shortMP4, err := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=blue:s=160x284:d=1:r=12",
		"-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "-").Output()
	if err != nil || len(shortMP4) == 0 {
		t.Fatalf("generate short mp4: %v", err)
	}
	sfShort, err := store.SaveBytes(shortMP4, "mp4", "video/mp4", "short.mp4", "imports")
	if err != nil {
		t.Fatalf("save short mp4: %v", err)
	}
	if _, _, err := eng.prepareR2VVideoRef(context.Background(), resolvedRef{URL: sfShort.URL}, "minimax-h3-v2", 10, nil, motionGuide{}); err == nil {
		t.Fatal("expected <2s reference video to be rejected")
	}

	if canonicalLanguageName("en") != "English" || canonicalLanguageName("zh") != "Chinese (Simplified)" {
		t.Fatal("unexpected canonicalLanguageName output")
	}
}

func TestGenerateVideoKeepsPrivateTalentPhotoAndMixedProductPreamble(t *testing.T) {
	var captured rustai.VideoRequest
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/videos/generations" {
			_ = json.NewDecoder(r.Body).Decode(&captured)
			_ = json.NewEncoder(w).Encode(map[string]any{"video_url": "https://cdn.example.com/out.mp4", "cost_usd": 0.32})
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer srv.Close()

	store := storage.New(t.TempDir(), 20*1024*1024)
	img := image.NewNRGBA(image.Rect(0, 0, 64, 64))
	for y := 0; y < 64; y++ {
		for x := 0; x < 64; x++ {
			img.SetNRGBA(x, y, color.NRGBA{R: 220, G: 180, B: 150, A: 255})
		}
	}
	var buf bytes.Buffer
	_ = png.Encode(&buf, img)
	priv, err := store.SaveBytes(buf.Bytes(), "png", "image/png", "source.png", "private/talents/9")
	if err != nil {
		t.Fatalf("save private talent photo: %v", err)
	}

	eng := &Engine{
		Cfg:     &config.Config{AppURL: "http://127.0.0.1:8788"}, // local dev URL is NOT external HTTPS
		RustAI:  rustai.NewClient(srv.URL, "sk-test"),
		Storage: store,
	}
	req := &StreamRequest{
		Surface: "board",
		References: []Reference{
			{ID: "vid1", Label: "视频1", Kind: "video", URL: "https://cdn.example.com/ref.mp4", RemoteURL: "https://cdn.example.com/ref.mp4"},
			{ID: "prod1", Label: "图1", Kind: "image", URL: "https://cdn.example.com/product.png", RemoteURL: "https://cdn.example.com/product.png"},
			{ID: "tal1", Label: "图2", Kind: "image", URL: "https://cdn.example.com/talent_front.png", RemoteURL: "https://cdn.example.com/talent_front.png", Role: "character", TalentID: pubid.ID(9), identity: "East Asian woman in her late 20s"},
			{ID: "tal2", Label: "图3", Kind: "image", URL: store.SignPrivateURL(priv.URL), Role: "character", TalentID: pubid.ID(9), identity: "East Asian woman in her late 20s"},
		},
	}

	_, err = eng.dispatchTool(context.Background(), NewAGUIStream(httptest.NewRecorder()), req, 1, "sk-test", "tc-mix", "generate_video", map[string]any{
		"model":            "minimax-h3-v2",
		"prompt":           "Replicate reference video 1 featuring the product and presenter.",
		"reference_videos": []any{"vid1"},
		"reference_images": []any{"prod1", "tal1", "tal2"},
		"duration":         10,
		"resolution":       "480p",
		"aspect_ratio":     "9:16",
		"language":         "en",
	})
	if err != nil {
		t.Fatalf("generate_video with mixed product + private talent failed: %v", err)
	}
	if len(captured.ReferenceImages) != 3 {
		t.Fatalf("expected all 3 reference images (product + CDN talent + private talent data URI), got %d", len(captured.ReferenceImages))
	}
	if captured.ReferenceImages[0] != "https://cdn.example.com/product.png" || captured.ReferenceImages[1] != "https://cdn.example.com/talent_front.png" {
		t.Fatalf("unexpected CDN image order: %+v", captured.ReferenceImages[:2])
	}
	if !strings.HasPrefix(captured.ReferenceImages[2], "data:image/") {
		t.Fatalf("expected private talent source photo encoded as data:image/, got %q", captured.ReferenceImages[2])
	}
	if !strings.Contains(captured.Prompt, "Image 1 shows the exact product") || !strings.Contains(captured.Prompt, "Images 2 and 3 show the SAME presenter/character") {
		t.Fatalf("expected mixed product+character grounding in prompt, got: %s", captured.Prompt)
	}
	if strings.Contains(captured.Prompt, "the hair stays as in the first frame") {
		t.Fatalf("mixed R2V prompt must not mention nonexistent first frame: %s", captured.Prompt)
	}

	// Verify dotless ArgoLink route codes resolve R2V capabilities even with cold cache.
	for _, tc := range []struct {
		code string
		want int
		bill bool
	}{
		{"argolink-video-gemini-omni-12-flash", 3, false},
		{"argolink-video-seedance-25-flash", 5, true},
		{"argolink-video-seedance-20-mini", 3, true},
		{"argolink-video-kling-40", 5, false},
		{"sx-minimax-h3-v2", 3, false},
	} {
		got, bill := eng.videoRefVideoCap(nil, tc.code)
		if got != tc.want || bill != tc.bill {
			t.Fatalf("videoRefVideoCap(%q) = (%d, %v), want (%d, %v)", tc.code, got, bill, tc.want, tc.bill)
		}
	}
}

func TestPrepareR2VVideoRefRemuxesFragmentedAndNonFaststartMP4(t *testing.T) {
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("ffmpeg not installed")
	}
	if _, err := exec.LookPath("ffprobe"); err != nil {
		t.Skip("ffprobe not installed")
	}

	store := storage.New(t.TempDir(), 40*1024*1024)
	eng := &Engine{
		Cfg:     &config.Config{AppURL: "https://artoday.app"},
		Storage: store,
	}

	// 1. Short 5s fragmented MP4 (moof + empty_moov) must be remuxed into a clean faststart MP4.
	fragMP4, err := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=green:s=160x284:d=5:r=12",
		"-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "-").Output()
	if err != nil || len(fragMP4) == 0 {
		t.Fatalf("generate fragmented mp4: %v", err)
	}
	sfFrag, err := store.SaveBytes(fragMP4, "mp4", "video/mp4", "concat_frag.mp4", "imports")
	if err != nil {
		t.Fatalf("save fragmented mp4: %v", err)
	}
	fragPath, _, err := store.EnsureLocalMedia(context.Background(), sfFrag.URL)
	if err != nil {
		t.Fatalf("locate fragmented mp4: %v", err)
	}
	if isStandardFaststartMP4(fragPath) {
		t.Fatal("expected fragmented MP4 to fail isStandardFaststartMP4")
	}
	pubFrag, usedSec, err := eng.prepareR2VVideoRef(context.Background(), resolvedRef{URL: sfFrag.URL}, "argolink-video-gemini-omni-12-flash", 5, nil, motionGuide{})
	if err != nil {
		t.Fatalf("prepareR2VVideoRef fragmented mp4 failed: %v", err)
	}
	if pubFrag == "https://artoday.app"+sfFrag.URL {
		t.Fatalf("expected fragmented MP4 to be remuxed to a new URL, got original %q", pubFrag)
	}
	if usedSec < 4.5 || usedSec > 5.5 {
		t.Fatalf("expected remuxed duration ~5s, got %.1f", usedSec)
	}
	remuxRel := strings.TrimPrefix(pubFrag, "https://artoday.app")
	remuxPath, _, err := store.EnsureLocalMedia(context.Background(), remuxRel)
	if err != nil {
		t.Fatalf("locate remuxed mp4: %v", err)
	}
	if !isStandardFaststartMP4(remuxPath) {
		t.Fatalf("expected remuxed MP4 %s to be standard faststart MP4", remuxPath)
	}

	// 2. Already clean faststart 5s MP4 must be passed through without re-muxing.
	pubAgain, usedAgain, err := eng.prepareR2VVideoRef(context.Background(), resolvedRef{URL: remuxRel}, "argolink-video-gemini-omni-12-flash", 5, nil, motionGuide{})
	if err != nil {
		t.Fatalf("prepareR2VVideoRef faststart mp4 failed: %v", err)
	}
	if pubAgain != pubFrag {
		t.Fatalf("expected already-faststart MP4 to pass through untouched: got %q, want %q", pubAgain, pubFrag)
	}
	if usedAgain < 4.5 || usedAgain > 5.5 {
		t.Fatalf("expected passthrough duration ~5s, got %.1f", usedAgain)
	}

	// 3. probeAndPosterVideo extracts exact pixel dimensions and a valid JPEG poster when upstream omits one.
	w, h, poster := eng.probeAndPosterVideo(context.Background(), remuxRel, "")
	if w != 160 || h != 284 {
		t.Fatalf("expected 160x284 probed dimensions, got %dx%d", w, h)
	}
	if !strings.HasSuffix(poster, ".jpg") {
		t.Fatalf("expected generated JPEG poster URL, got %q", poster)
	}
}

func TestViralShotDirectionHonorsCutConfidenceAndManualEdits(t *testing.T) {
	// Keep in sync with measuredViralShots in frontend/src/lib/viralDirection.ts.
	cuts := []float64{0, 2.48, 2.52, 5.46, 5.56, 6.65, 10}
	scores := []float64{0, .15, .87, .75, .45, .10}
	a := &videoanalysis.AnalysisResult{Video: videoanalysis.VideoInfo{Duration: 10}}
	for i, score := range scores {
		sh := videoanalysis.Shot{Index: i + 1, Start: cuts[i], End: cuts[i+1], Duration: cuts[i+1] - cuts[i], BoundaryScore: score, TransitionIn: "cut"}
		if i == 4 {
			sh.TransitionIn = "zoom"
		}
		a.Shots = append(a.Shots, videoanalysis.ShotReport{Shot: sh})
	}
	a.Blueprint = videoanalysis.BuildBlueprint(a.Video, a.Shots, nil)
	const auto = "Reference style only: cut timing and rhythm, framing and camera movement."
	got := viralShotDirection(auto, a, 10)
	if got != auto+"\nShot 1 [0-3s]\nShot 2 [3-6s]\nShot 3 [6-10s]: push in." {
		t.Fatalf("wrong measured cut projection: %s", got)
	}
	if got := viralShotDirection("Reference style only: cut timing and rhythm.", a, 5); !strings.HasSuffix(got, "[3-5s]") || strings.Contains(got, "push in") {
		t.Fatalf("duration or camera selection ignored: %s", got)
	}
	for _, manual := range []string{"Reference style only: opening hook structure.", testVideoDirection} {
		if got := viralShotDirection(manual, a, 5); got != manual {
			t.Fatalf("manual timeline or deselected pacing was overwritten: %s", got)
		}
	}
}

func TestViralSourceTimelineCoversLateShots(t *testing.T) {
	shots := make([]videoanalysis.ShotReport, 72)
	for i := range shots {
		shots[i].Shot = videoanalysis.Shot{Index: i + 1, Start: float64(i), End: float64(i + 1), Duration: 1, TransitionIn: "cut"}
	}
	shots[71].TransitionIn = "whip"
	a := &videoanalysis.AnalysisResult{Video: videoanalysis.VideoInfo{Duration: 72}, Shots: shots}
	a.Blueprint = videoanalysis.BuildBlueprint(a.Video, shots, nil)
	summary := viralSourceTimeline(a)
	if !strings.Contains(summary, "0.00-2.00s") || !strings.Contains(summary, "70.00-72.00s") || !strings.Contains(summary, "shot 72: camera=whip_pan") || strings.Count(summary, "- Source ") != 36 {
		t.Fatalf("dense source timeline dropped last shot or exceeded context bound: %s", summary)
	}
}

func TestViralContactSheetCoversShortGestures(t *testing.T) {
	shots := []videoanalysis.ShotReport{
		{Shot: videoanalysis.Shot{Start: 0, End: 5.533}},
		{Shot: videoanalysis.Shot{Start: 5.533, End: 6.533}},
		{Shot: videoanalysis.Shot{Start: 6.533, End: 8}},
	}
	times := viralFrameTimes(8, shots)
	if len(times) != 9 {
		t.Fatal(times)
	}
	for _, sh := range shots {
		count := 0
		for _, ts := range times {
			if ts >= sh.Start && ts < sh.End {
				count++
			}
		}
		if count < 2 {
			t.Fatalf("only %d views for %.3f–%.3f in %v", count, sh.Start, sh.End, times)
		}
	}
}

func TestViralContactSheetLongTail(t *testing.T) {
	if !videoanalysis.Available() {
		t.Skip("requires ffmpeg and ffprobe")
	}
	path := filepath.Join(t.TempDir(), "tail.mp4")
	// The old six-cell sheet hit its minimum fps before this blue closing shot.
	err := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-f", "lavfi", "-i",
		"color=c=red:s=80x96:d=90:r=6,drawbox=x=0:y=0:w=iw:h=ih:color=blue:t=fill:enable='gte(t,89)'",
		"-c:v", "libx264", "-preset", "ultrafast", path).Run()
	if err != nil {
		t.Fatal(err)
	}
	a, err := videoanalysis.AnalyzeVideo(t.Context(), path, videoanalysis.AnalyzeOptions{})
	if err != nil {
		t.Fatal(err)
	}
	times := viralFrameTimes(a.Video.Duration, a.Shots)
	if len(times) != 9 || times[0] > 0.5 || times[8] < 89 {
		t.Fatalf("wrong sheet timestamps %v", times)
	}
	measureViralMotion(t.Context(), path, a, times)
	if len(a.Shots) < 2 || a.Shots[len(a.Shots)-1].Motion == nil {
		t.Fatalf("motion not sampled for closing shot: %d", len(a.Shots))
	}
	uri, err := buildVideoContactSheet(t.Context(), path, a.Video.Duration, times...)
	if err != nil {
		t.Fatal(err)
	}
	sheet, err := jpeg.Decode(base64.NewDecoder(base64.StdEncoding, strings.NewReader(strings.TrimPrefix(uri, "data:image/jpeg;base64,"))))
	if err != nil {
		t.Fatal(err)
	}
	w, h := sheet.Bounds().Dx(), sheet.Bounds().Dy()
	r, _, b, _ := sheet.At(w/6, h/6).RGBA()
	rEnd, _, bEnd, _ := sheet.At(w*5/6, h*5/6).RGBA()
	if r <= b || bEnd <= rEnd {
		t.Fatalf("missing opening red or closing blue frame (%d,%d), (%d,%d)", r, b, rEnd, bEnd)
	}
}

func TestPrepareR2VVideoRefUsesNativeSpeedOpening(t *testing.T) {
	if !videoanalysis.Available() {
		t.Skip("requires ffmpeg and ffprobe")
	}
	video, err := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error",
		"-f", "lavfi", "-i", "color=c=red:s=90x160:d=45:r=30,drawbox=x=0:y=0:w=iw:h=ih:color=blue:t=fill:enable='gte(t,6)',drawbox=x=0:y=0:w=iw:h=ih:color=lime:t=fill:enable='gte(t,12)'",
		"-f", "lavfi", "-i", "sine=frequency=440:duration=45",
		"-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "-").Output()
	if err != nil {
		t.Fatal(err)
	}
	store := storage.New(t.TempDir(), 8<<20)
	sf, err := store.SaveBytes(video, "mp4", "video/mp4", "long.mp4", "imports")
	if err != nil {
		t.Fatal(err)
	}
	const base = "https://creator.example.com"
	eng := &Engine{Storage: store, Cfg: &config.Config{AppURL: base}}
	pub, seconds, err := eng.prepareR2VVideoRef(t.Context(), resolvedRef{URL: sf.URL}, "minimax-h3-v2", 10, nil, videoSources{"product", "presenter"}.motionGuide(""))
	if err != nil || seconds != 10 || pub == base+sf.URL {
		t.Fatalf("expected a 10s opening, got %s duration %.2fs (%v)", pub, seconds, err)
	}
	local, _, err := store.EnsureLocalMedia(t.Context(), strings.TrimPrefix(pub, base))
	if err != nil {
		t.Fatal(err)
	}
	info, err := videoanalysis.Probe(t.Context(), local)
	if err != nil || info.Width*16 != info.Height*9 || !info.HasAudio || !isStandardFaststartMP4(local) {
		t.Fatalf("wrong delivered media: %+v, err=%v", info, err)
	}
	frames, _, _, _, err := videoanalysis.DecodeRGBFrames(t.Context(), local, info, videoanalysis.DecodeOptions{TargetWidth: 18, MaxFrames: 500})
	if err != nil || len(frames) != 300 {
		t.Fatalf("expected 300 frames, got %d, err=%v", len(frames), err)
	}
	if frames[175].Pix[0] < 200 || frames[186].Pix[2] < 200 || frames[299].Pix[2] < 200 {
		t.Fatal("expected a cut at 6s and no green closing scene")
	}
	pcm, err := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-i", local, "-map", "0:a:0", "-ac", "1", "-ar", "8000", "-f", "s16le", "-").Output()
	if p := videoanalysis.MeasureAudio(pcm, 0, 10); err != nil || p.PitchHz == nil || p.PitchHz.Median != 440 {
		t.Fatalf("expected original 440Hz audio, got %+v (%v)", p, err)
	}
	capped := withVideoCatalog(t.Context(), []rustai.ModelInfo{{Code: "short", Modality: "video", MaxReferenceVideoSeconds: 5}})
	if _, got, err := eng.prepareR2VVideoRef(capped, resolvedRef{URL: sf.URL}, "short", 10, nil, videoSources{"product"}.motionGuide("")); err != nil || got != 5 {
		t.Fatalf("ignored the account model's shorter reference limit: %.3f (%v)", got, err)
	}
	if _, _, err := eng.prepareR2VVideoRef(t.Context(), resolvedRef{URL: "/storage/missing.mp4"}, "minimax-h3-v2", 10, nil, videoSources{"product"}.motionGuide("")); err != errFullReferenceVideo {
		t.Fatalf("unreadable source must fail before submission: %v", err)
	}
}

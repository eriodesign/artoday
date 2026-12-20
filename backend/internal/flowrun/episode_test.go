package flowrun

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestEpisodeBounds(t *testing.T) {
	good := episodePlan{Ratio: "9:16", Language: "zh", Shots: []episodeShot{{Seconds: 10}, {Seconds: 10}}}
	for _, change := range []func(*episodePlan){
		func(p *episodePlan) { p.Language = "bogus" },
		func(p *episodePlan) { p.Shots[0].Audio = "unknown" },
		func(p *episodePlan) { p.Shots[0].Audio = "dialogue"; p.Voices = map[string]string{"a": "zf_xiaobei"} },
		func(p *episodePlan) { p.Ratio = "x" },
		func(p *episodePlan) { p.Shots = p.Shots[:1] },
		func(p *episodePlan) { p.Shots = make([]episodeShot, 451) },
		func(p *episodePlan) { p.Shots[0].Seconds = 16 },
		func(p *episodePlan) { p.Shots[1].Subtitle = strings.Repeat("字", 301) },
		func(p *episodePlan) {
			p.Shots = make([]episodeShot, 241)
			for i := range p.Shots {
				p.Shots[i].Seconds = 15
			}
		},
	} {
		plan := good
		plan.Shots = append([]episodeShot(nil), good.Shots...)
		change(&plan)
		if _, err := parseEpisode(plan); err == nil {
			t.Fatal("invalid timeline accepted")
		}
	}
}

func TestEpisodeRender(t *testing.T) {
	if !CanJoinVideo() {
		t.Skip("FFmpeg unavailable")
	}
	dir := t.TempDir()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	n, d := 2, 4
	if os.Getenv("DRAMA_LONG_TEST") == "1" {
		n, d = 180, 10
	}
	files := []string{filepath.Join(dir, "talk.mp4"), filepath.Join(dir, "silent.mp4")}
	for i, path := range files {
		args := []string{"-loglevel", "error", "-f", "lavfi", "-i", "color=" + []string{"blue", "red"}[i] + ":s=128x96:r=24"}
		if i == 0 {
			args = append(args, "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100")
		}
		if b, err := exec.CommandContext(ctx, "ffmpeg", append(args, "-t", fmt.Sprint(d), "-c:v", "libx264", path)...).CombinedOutput(); err != nil {
			t.Fatalf("%v %s", err, b)
		}
	}
	var paths []string
	draft := episodePlan{Ratio: "9:16", Language: "zh"}
	for i := 0; i < n; i++ {
		paths = append(paths, files[i%2])
		draft.Shots = append(draft.Shots, episodeShot{Seconds: d, Subtitle: []string{"回家吧。", ""}[i%2]})
	}
	p, err := parseEpisode(draft)
	if err != nil {
		t.Fatal(err)
	}
	if err = normalizeTake(ctx, files[0], filepath.Join(dir, "invalid.mkv"), 720, 1280, d+1, dubTrack{}); err == nil {
		t.Fatal("duration mismatch accepted")
	}
	// A take normalized earlier as a cutaway must still be checked as dialogue.
	check := p
	check.Shots = append([]episodeShot(nil), p.Shots[:2]...)
	check.Shots[1].Audio = "dialogue"
	if _, err = renderEpisode(ctx, t.TempDir(), check, []string{files[1], files[1]}, nil); err == nil || !strings.Contains(err.Error(), "2 · 对白镜头没有声音") {
		t.Fatalf("accepted missing dialogue track: %v", err)
	}
	silent := filepath.Join(dir, "empty.mp4")
	if err = exec.CommandContext(ctx, "ffmpeg", "-v", "error", "-i", files[0], "-c:v", "copy", "-af", "volume=0", silent).Run(); err != nil {
		t.Fatal(err)
	}
	if err = normalizeTake(ctx, silent, filepath.Join(dir, "empty.mkv"), 128, 96, d, dubTrack{requireAudio: true}); err == nil || !strings.Contains(err.Error(), "对白镜头没有声音") {
		t.Fatalf("accepted silent dialogue: %v", err)
	}
	p.Shots[0].Audio = "dialogue"
	out, err := renderEpisode(ctx, dir, p, paths, nil)
	if err != nil {
		t.Fatal(err)
	}
	b, err := exec.CommandContext(ctx, "ffprobe", "-v", "error", "-show_entries", "stream=codec_name,width,height,duration,nb_frames:stream_tags=language:format=duration", "-of", "json", out).Output()
	if err != nil {
		t.Fatal(err)
	}
	t.Log(string(b))
	var m struct {
		Streams []struct {
			Codec         string `json:"codec_name"`
			Width, Height int
			Frames        string `json:"nb_frames"`
		}
	}
	if json.Unmarshal(b, &m) != nil || len(m.Streams) != 3 || m.Streams[0].Codec != "h264" || m.Streams[0].Width != 720 || m.Streams[0].Height != 1280 || m.Streams[0].Frames != fmt.Sprint(30*n*d) || m.Streams[1].Codec != "aac" || m.Streams[2].Codec != "mov_text" {
		t.Fatalf("unexpected film: %s", b)
	}
}

// Exercise the exact frontend graph through the queue, ownership checks and asset store.
func TestEpisodeQueuedExport(t *testing.T) {
	if !CanJoinVideo() {
		t.Skip("FFmpeg unavailable")
	}
	env := newEnv(t)
	env.svc.Runner.Tool = env.svc.callTool
	path := filepath.Join(t.TempDir(), "source.mp4")
	if b, err := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=green:s=144x256:r=25:d=10", "-c:v", "libx264", path).CombinedOutput(); err != nil {
		t.Fatalf("%v %s", err, b)
	}
	file, err := env.svc.Storage.SaveFilm(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = env.db.Exec("INSERT INTO ai_assets (user_id,type,source,filename,mime_type,file_size,url) VALUES (?,'video','upload',?,'video/mp4',?,?)", env.uid, file.Filename, file.FileSize, file.URL); err != nil {
		t.Fatal(err)
	}
	count := 2
	if os.Getenv("DRAMA_LONG_TEST") == "1" {
		count = 180
	}
	var shots []map[string]any
	var clips []Value
	for i := 0; i < count; i++ {
		shots = append(shots, map[string]any{"seconds": 10, "subtitle": fmt.Sprintf("Line %d", i+1)})
		clips = append(clips, Value{Kind: "video", URL: file.URL})
	}
	node := Node{Ref: "join", Tool: "concat_video", Args: map[string]any{"drama_timeline": map[string]any{"ratio": "16:9", "language": "en", "shots": shots}}, Inputs: []Input{{Arg: "clips", From: "slot:clips", Multi: true}}}
	g := Graph{Version: 1, Slots: []Slot{{Key: "clips", Kind: "video", List: true}}, Nodes: []Node{node}, Outputs: map[string]string{"final": "node:join"}}
	req := &CreateRequest{ProjectID: 1, AppID: "drama-master", Title: "Episode", Graph: g, Bindings: map[string][]Value{"clips": clips}}
	id, est, err := env.svc.Create(context.Background(), env.uid, req)
	if err != nil || est.TotalUSD != 0 || est.Items != 1 {
		t.Fatalf("create %v %+v", err, est)
	}
	if !env.svc.Wait(id, 2*time.Minute) {
		t.Fatal("queue timeout")
	}
	if status, _ := env.status(id); status != "done" {
		var msg string
		env.db.QueryRow("SELECT error FROM ai_flow_run_items WHERE run_id=?", id).Scan(&msg)
		t.Fatal(status, msg)
	}
	var url string
	var seconds int
	err = env.db.QueryRow("SELECT url,duration FROM ai_assets WHERE user_id=? AND type='video' AND source='ai_generated' AND project_id=1", env.uid).Scan(&url, &seconds)
	if err != nil || seconds != count*10 || !strings.HasSuffix(url, ".mp4") {
		t.Fatalf("missing film %v %s %d", err, url, seconds)
	}
	t.Logf("verified queued render: %d clips, %d s", count, seconds)
}

func TestDialogueJobs(t *testing.T) {
	base := func() episodePlan {
		return episodePlan{Language: "zh", Ratio: "16:9", Shots: []episodeShot{
			{Seconds: 5, Audio: "dialogue", Sync: &dialogueSync{"a", 4, "left"}},
			{Seconds: 5},
			{Seconds: 5, Audio: "dialogue", Sync: &dialogueSync{"b", 3, "auto"}},
			{Seconds: 5, Audio: "dialogue", Sync: &dialogueSync{"a", 4, "off"}},
		}}
	}
	p, err := parseEpisode(base())
	if err != nil {
		t.Fatal(err)
	}
	jobs, err := p.dialogueJobs()
	if err != nil || len(jobs) != 3 || jobs[0].Reference != 4 || jobs[1].File != "0002.mkv" || jobs[2].Face != "off" {
		t.Fatal(jobs, err)
	}
	for name, mutate := range map[string]func(*episodePlan){
		"other actor":       func(p *episodePlan) { p.Shots[0].Sync.Reference = 3 },
		"ambient reference": func(p *episodePlan) { p.Shots[0].Sync.Reference = 2 },
		"out of bounds":     func(p *episodePlan) { p.Shots[0].Sync.Reference = 5 },
		"missing face":      func(p *episodePlan) { p.Shots[0].Sync.Face = "" },
		"split voice":       func(p *episodePlan) { p.Shots[0].Sync.Reference = 1 },
		"partial":           func(p *episodePlan) { p.Shots[0].Sync = nil },
		"mute":              func(p *episodePlan) { p.Shots[0].Audio = "mute" },
		"dub":               func(p *episodePlan) { p.Voices = map[string]string{"a": "zf_xiaobei"} },
	} {
		t.Run(name, func(t *testing.T) {
			p := base()
			mutate(&p)
			if _, err := parseEpisode(p); err == nil {
				t.Fatal("accepted invalid sync configuration")
			}
		})
	}
}

func TestVoiceSamplesOutsideTimeline(t *testing.T) {
	p := episodePlan{Ratio: "9:16", Language: "zh", SampleSeconds: []int{5}, Shots: []episodeShot{
		{Seconds: 4, Audio: "dialogue", Sync: &dialogueSync{"a", 3, "auto"}},
		{Seconds: 6, Audio: "dialogue", Sync: &dialogueSync{"a", 3, "off"}},
	}}
	got, err := parseEpisode(p)
	if err != nil || got.seconds != 10 {
		t.Fatalf("sample extended timeline: %+v / %v", got, err)
	}
	jobs, err := got.dialogueJobs()
	if err != nil || len(jobs) != 2 || jobs[0].Sample != "sample-0003.mkv" || jobs[1].Sample != jobs[0].Sample {
		t.Fatalf("unresolved samples: %+v / %v", jobs, err)
	}
	for _, bad := range [][]int{nil, {3}, {16}, {4, 5}, {4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4}} {
		p.SampleSeconds = bad
		if _, err := parseEpisode(p); err == nil {
			t.Errorf("accepted missing, invalid or unused sample: %v", bad)
		}
	}
	p.SampleSeconds = []int{5}
	p.Shots[1].Sync.Role = "b"
	if _, err := parseEpisode(p); err == nil {
		t.Error("two characters cannot share a sample")
	}
}

func TestEpisodeReadingsAndProgramMix(t *testing.T) {
	input := func() episodePlan {
		return episodePlan{
			Language: "zh", Ratio: "9:16",
			GuideVoices: map[string]string{"a": "zm_yunxi", "b": "zm_yunjian"},
			Mix:         &episodeMix{Clean: true, Music: &episodeBed{URL: "/storage/music.mp3", Level: 40}},
			Shots: []episodeShot{
				{Seconds: 5, Audio: "dialogue", Sync: &dialogueSync{"a", 1, "auto"}, Subtitle: "102室", Reading: "一零二室"},
				{Seconds: 4, Audio: "dialogue", Sync: &dialogueSync{"b", 2, "off"}, Reading: "你。你是？"},
			},
		}
	}
	p, err := parseEpisode(input())
	if err != nil {
		t.Fatal(err)
	}
	g, err := p.guides()
	if err != nil || g.Shots[0].Line != "一零二室" || p.Shots[0].Subtitle != "102室" || g.Shots[1].Speaker != "b" {
		t.Fatal("readings lost", err)
	}
	for name, change := range map[string]func(*episodePlan){
		"duplicate guide":        func(p *episodePlan) { p.GuideVoices["a"] = p.GuideVoices["b"] },
		"missing guide":          func(p *episodePlan) { delete(p.GuideVoices, "b") },
		"missing reading":        func(p *episodePlan) { p.Shots[1].Reading = " " },
		"original audio overlap": func(p *episodePlan) { p.Mix.Clean = false },
		"external audio":         func(p *episodePlan) { p.Mix.Music.URL = "https://example.org/score.wav" },
		"invalid level":          func(p *episodePlan) { p.Mix.Music.Level = 101 },
		"invalid type":           func(p *episodePlan) { p.Mix.Music.URL = "/storage/score.mp4" },
	} {
		bad := input()
		change(&bad)
		if _, err := parseEpisode(bad); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
}

func TestContinuousProgramMix(t *testing.T) {
	if !CanJoinVideo() {
		t.Skip("ffmpeg unavailable")
	}
	dir := t.TempDir()
	wav := filepath.Join(dir, "bed.wav")
	if out, err := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=330:duration=1", wav).CombinedOutput(); err != nil {
		t.Fatal(err, string(out))
	}
	for _, music := range []int{0, 40} {
		m := &episodeMix{Music: &episodeBed{path: wav, format: "wav", Level: music}, Effects: &episodeBed{path: wav, format: "wav", Level: 65}}
		args, mapping, err := m.filter([]string{"-v", "error", "-f", "lavfi", "-i", "anullsrc=sample_rate=48000:channel_layout=stereo:d=2"}, 1, 2)
		if err != nil {
			t.Fatal(err)
		}
		out, err := exec.Command("ffmpeg", append(args, "-map", mapping, "-ac", "1", "-f", "s16le", "-")...).Output()
		if err != nil || len(out) != 2*48000*2 {
			t.Fatal("unexpected program duration", len(out), err)
		}
		// The one-second bed must be audible and end without looping.
		hasSound := false
		for j, v := range out {
			if v != 0 && j < 48000*2 {
				hasSound = true
			}
			if v != 0 && j > 48000*3 {
				t.Fatal("bed restarted")
			}
		}
		if !hasSound {
			t.Fatal("silent mix")
		}
	}
}

func TestTwelveCastAndAudioSamples(t *testing.T) {
	// 5 distinct characters (e.g. heroine, hero, sidekick, father, narrator) must all be accepted.
	shots := make([]episodeShot, 5)
	samples := map[string]string{}
	for i := 0; i < 5; i++ {
		role := fmt.Sprintf("role_%d", i+1)
		samples[role] = fmt.Sprintf("/storage/voice_%d.wav", i+1)
		shots[i] = episodeShot{Seconds: 5, Audio: "dialogue", Sync: &dialogueSync{Role: role, Reference: 0, Face: "auto"}}
	}
	p, err := parseEpisode(episodePlan{Ratio: "9:16", Language: "zh", AudioSamples: samples, Shots: shots})
	if err != nil {
		t.Fatalf("5-cast audio_samples rejected: %v", err)
	}
	jobs, err := p.dialogueJobs()
	if err != nil || len(jobs) != 5 || jobs[0].Sample != "sample-audio-0001.wav" || jobs[4].Sample != "sample-audio-0005.wav" {
		t.Fatalf("unexpected audio sample jobs: %+v / %v", jobs, err)
	}
	// Private path or mismatched reference must be rejected.
	bad := p
	bad.AudioSamples = map[string]string{"role_1": "/storage/private/talents/1/a.wav"}
	if _, err := parseEpisode(bad); err == nil {
		t.Fatal("accepted private audio sample")
	}
	bad2 := p
	bad2.Shots = append([]episodeShot(nil), shots...)
	bad2.Shots[0].Sync = &dialogueSync{Role: "role_1", Reference: 1, Face: "auto"}
	if _, err := parseEpisode(bad2); err == nil {
		t.Fatal("accepted mixed video reference and audio_sample for same role")
	}
}

func TestMultiCueSeamlessCrossfadeAndLoop(t *testing.T) {
	if !CanJoinVideo() {
		t.Skip("ffmpeg unavailable")
	}
	dir := t.TempDir()
	cueA := filepath.Join(dir, "cue_a.wav")
	cueB := filepath.Join(dir, "cue_b.wav")
	amb := filepath.Join(dir, "amb.wav")
	// 3.5s cueA looped across 0..5.0s (triggers crossfaded loop!) + 4.0s cueB J-Cut at 3.5..8.0s
	if out, err := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=330:duration=3.5", cueA).CombinedOutput(); err != nil {
		t.Fatal(err, string(out))
	}
	if out, err := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=520:duration=4.5", cueB).CombinedOutput(); err != nil {
		t.Fatal(err, string(out))
	}
	if out, err := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=110:duration=2.0", amb).CombinedOutput(); err != nil {
		t.Fatal(err, string(out))
	}

	m := &episodeMix{
		SmoothDuck: true,
		Loudnorm:   true,
		MusicCues: []episodeCue{
			{URL: "/storage/a.wav", Start: 0, End: 5.0, Level: 55, Loop: true, FadeIn: 0.2, FadeOut: 1.5, path: cueA, format: "wav", dur: 3.5},
			{URL: "/storage/b.wav", Start: 3.5, End: 8.0, Level: 55, Loop: false, FadeIn: 1.5, FadeOut: 0.8, path: cueB, format: "wav", dur: 4.5},
		},
		AmbienceCues: []episodeCue{
			{URL: "/storage/amb.wav", Start: 0, End: 8.0, Level: 25, Loop: true, FadeIn: 0.2, FadeOut: 0.5, path: amb, format: "wav", dur: 2.0},
		},
		SfxCues: []episodeCue{
			{URL: "/storage/amb.wav", Start: 3.8, End: 4.8, Level: 50, path: amb, format: "wav", dur: 2.0},
		},
	}
	if err := m.validate(); err != nil {
		t.Fatalf("multi-cue mix rejected: %v", err)
	}
	args, mapping, err := m.filter([]string{"-v", "error", "-f", "lavfi", "-i", "anullsrc=sample_rate=48000:channel_layout=stereo:d=8"}, 1, 8)
	if err != nil {
		t.Fatalf("filter build failed: %v", err)
	}
	out, err := exec.Command("ffmpeg", append(args, "-map", mapping, "-ac", "1", "-f", "s16le", "-")...).Output()
	if err != nil || len(out) != 8*48000*2 {
		t.Fatalf("unexpected rendered mix size=%d err=%v", len(out), err)
	}
	// Check every 1-second window across the 8-second timeline (including the loop seam at 3.5s
	// and the crossfade transition across 3.5..5.0s) has continuous audible energy.
	for sec := 0; sec < 8; sec++ {
		start := sec * 48000 * 2
		end := (sec + 1) * 48000 * 2
		var peak int
		for i := start; i < end; i += 2 {
			sample := int(int16(uint16(out[i]) | uint16(out[i+1])<<8))
			if sample < 0 {
				sample = -sample
			}
			if sample > peak {
				peak = sample
			}
		}
		if peak < 100 {
			t.Fatalf("audio dropped out in second %d (peak=%d)", sec, peak)
		}
	}
}

func TestEpisodeTransitionsAndDelayedLoopedCue(t *testing.T) {
	if !CanJoinVideo() {
		t.Skip("FFmpeg unavailable")
	}
	dir := t.TempDir()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()

	// Create 3 color clips (4s each = 12s total) + 1 looped BGM cue starting at t=5s..12s (3.5s source so acrossfade loop activates!).
	clips := []string{filepath.Join(dir, "c0.mp4"), filepath.Join(dir, "c1.mp4"), filepath.Join(dir, "c2.mp4")}
	colors := []string{"blue", "red", "green"}
	for i, path := range clips {
		if b, err := exec.CommandContext(ctx, "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color="+colors[i]+":s=320x180:r=24:d=4", "-c:v", "libx264", path).CombinedOutput(); err != nil {
			t.Fatalf("clip %d: %v %s", i, err, b)
		}
	}
	bgm := filepath.Join(dir, "bgm.wav")
	if b, err := exec.CommandContext(ctx, "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=3.5", bgm).CombinedOutput(); err != nil {
		t.Fatalf("bgm: %v %s", err, b)
	}

	p, err := parseEpisode(episodePlan{
		Ratio:    "16:9",
		Language: "zh",
		Mix: &episodeMix{
			Loudnorm:   false,
			SmoothDuck: true,
			MusicCues: []episodeCue{
				{URL: "/storage/delayed.wav", Start: 5.0, End: 12.0, Level: 55, Loop: true, FadeIn: 0.3, FadeOut: 0.3, path: bgm, format: "wav", dur: 3.5},
			},
		},
		Shots: []episodeShot{
			{Seconds: 4, Subtitle: "第一场"},
			{Seconds: 4, Subtitle: "第二场叠化", Transition: "dissolve", TransitionMs: 500},
			{Seconds: 4, Subtitle: "第三场黑场", Transition: "fade_black", TransitionMs: 700},
		},
	})
	if err != nil {
		t.Fatalf("parseEpisode failed: %v", err)
	}
	p.Mix.MusicCues[0].path = bgm
	p.Mix.MusicCues[0].dur = 3.5

	out, err := renderEpisode(ctx, dir, p, clips, nil)
	if err != nil {
		t.Fatalf("renderEpisode with transitions failed: %v", err)
	}

	// Verify exact 12s duration and 360 video frames (zero timeline drift across dissolve + fade_black).
	b, err := exec.CommandContext(ctx, "ffprobe", "-v", "error", "-show_entries", "stream=codec_type,nb_frames,duration", "-of", "json", out).Output()
	if err != nil {
		t.Fatalf("ffprobe: %v", err)
	}
	var info struct {
		Streams []struct {
			Kind     string `json:"codec_type"`
			Frames   string `json:"nb_frames"`
			Duration string
		}
	}
	if json.Unmarshal(b, &info) != nil || len(info.Streams) != 3 {
		t.Fatalf("unexpected streams: %s", b)
	}
	if info.Streams[0].Frames != "360" {
		t.Fatalf("expected 360 video frames (12s @ 30fps), got %s (%s)", info.Streams[0].Frames, b)
	}

	// Verify delayed looped BGM cue is silent before t=5s and audible across t=6..11s (proves FFmpeg adelay PTS fix).
	pcm, err := exec.CommandContext(ctx, "ffmpeg", "-v", "error", "-i", out, "-vn", "-ar", "48000", "-ac", "1", "-f", "s16le", "-").Output()
	if err != nil {
		t.Fatalf("extract pcm: %v", err)
	}
	peakIn := func(startSec, endSec int) int {
		peak := 0
		for i := startSec * 48000 * 2; i < endSec*48000*2 && i+1 < len(pcm); i += 2 {
			v := int(int16(uint16(pcm[i]) | uint16(pcm[i+1])<<8))
			if v < 0 {
				v = -v
			}
			if v > peak {
				peak = v
			}
		}
		return peak
	}
	if pre := peakIn(0, 4); pre > 50 {
		t.Fatalf("delayed music leaked into t=0..4s (peak=%d)", pre)
	}
	for sec := 6; sec < 11; sec++ {
		if got := peakIn(sec, sec+1); got < 500 {
			t.Fatalf("delayed looped music silent at t=%d..%ds (peak=%d)", sec, sec+1, got)
		}
	}
}

func TestEpisodeMultiShotConcatThenDissolve(t *testing.T) {
	if !CanJoinVideo() {
		t.Skip("FFmpeg unavailable")
	}
	dir := t.TempDir()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()

	// Exact 2-scene x 3-shot = 6-shot topology: concat -> concat -> 600ms dissolve -> concat -> concat.
	colors := []string{"blue", "navy", "blue", "red", "maroon", "red"}
	clips := make([]string, len(colors))
	for i, c := range colors {
		p := filepath.Join(dir, fmt.Sprintf("s%d.mp4", i))
		clips[i] = p
		if b, err := exec.CommandContext(ctx, "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color="+c+":s=320x180:r=24:d=4", "-c:v", "libx264", p).CombinedOutput(); err != nil {
			t.Fatalf("clip %d: %v %s", i, err, b)
		}
	}
	p, err := parseEpisode(episodePlan{
		Ratio:    "16:9",
		Language: "zh",
		Shots: []episodeShot{
			{Seconds: 4},
			{Seconds: 4},
			{Seconds: 4},
			{Seconds: 4, Transition: "dissolve", TransitionMs: 600},
			{Seconds: 4},
			{Seconds: 4},
		},
	})
	if err != nil {
		t.Fatalf("parseEpisode: %v", err)
	}
	out, err := renderEpisode(ctx, dir, p, clips, nil)
	if err != nil {
		t.Fatalf("renderEpisode 6-shot concat+dissolve failed: %v", err)
	}
	b, err := exec.CommandContext(ctx, "ffprobe", "-v", "error", "-show_entries", "stream=codec_type,nb_frames,duration", "-of", "json", out).Output()
	if err != nil {
		t.Fatalf("ffprobe: %v", err)
	}
	var info struct {
		Streams []struct {
			Kind   string `json:"codec_type"`
			Frames string `json:"nb_frames"`
		}
	}
	if json.Unmarshal(b, &info) != nil || len(info.Streams) < 2 {
		t.Fatalf("unexpected streams: %s", b)
	}
	if info.Streams[0].Frames != "720" {
		t.Fatalf("expected 720 video frames (24s @ 30fps), got %s (%s)", info.Streams[0].Frames, b)
	}
}

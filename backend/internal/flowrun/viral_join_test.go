package flowrun

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"creator-backend/internal/agent"
	"creator-backend/internal/rustai"
	"creator-backend/internal/storage"
)

// Same input order as the workspace. Every window has its own analysis prompt,
// and both cast members (when selected) are shared across all windows.
func normalSpeedGraph(lengths []float64, supporting bool) Graph {
	g := Graph{Version: 1, Slots: []Slot{{Key: "ref_video", Kind: "video"}, {Key: "product", Kind: "image"}},
		Outputs: map[string]string{"final": "node:join", "blueprint": "node:plan0"}}
	roles := "product,presenter"
	images := []Input{{Arg: "reference_images", From: "slot:product", Multi: true}}
	addTalent := func(ref string, id int) {
		g.Nodes = append(g.Nodes, Node{Ref: ref, Tool: "talent_pack", Args: map[string]any{"talent_id": id, "max_views": 1}})
		images = append(images, Input{Arg: "reference_images", From: "node:" + ref, Multi: true})
	}
	addTalent("talent", 1)
	if supporting {
		roles += ",supporting"
		addTalent("supporting", 2)
	}
	join := Node{Ref: "join", Tool: "concat_video", Args: map[string]any{"viral_durations": lengths}}
	var elapsed float64
	for i, sec := range lengths {
		suffix := strconv.Itoa(i)
		duration := min(15, max(4, int(math.Ceil(sec))))
		plan := Node{Ref: "plan" + suffix, Tool: "analyze_video", TextKey: "brief",
			Args:   map[string]any{"reference_start": elapsed, "reference_end": elapsed + sec, "reference_roles": roles, "duration": strconv.Itoa(duration), "mode": "r2v"},
			Inputs: append([]Input{{Arg: "video", From: "slot:ref_video"}}, images...)}
		render := Node{Ref: "video" + suffix, Tool: "generate_video", TextKey: "prompt",
			Args:   map[string]any{"reference_start": elapsed, "reference_end": elapsed + sec, "reference_roles": roles, "duration": duration, "model": "test-r2v"},
			Inputs: append([]Input{{Arg: "reference_videos", From: "slot:ref_video", Multi: true}}, images...)}
		render.Inputs = append(render.Inputs, Input{Arg: "prompt_in", From: "node:" + plan.Ref, Pick: "video_prompt"})
		join.Inputs = append(join.Inputs, Input{Arg: "clips", From: "node:" + render.Ref, Multi: true})
		g.Nodes = append(g.Nodes, plan, render)
		elapsed += sec
	}
	g.Nodes = append(g.Nodes, join)
	return g
}

func TestViralJoinGraphAndQuote(t *testing.T) {
	if !CanJoinVideo() {
		t.Skip("FFmpeg unavailable")
	}
	g := normalSpeedGraph([]float64{9.4, 11.1, 5.967, 8.333}, false)
	if err := g.Validate(AllowedTool); err != nil {
		t.Fatal(err)
	}
	if err := g.checkVideoSources(nil, nil); err != nil {
		t.Fatal(err)
	}
	for _, override := range []map[string]map[string]any{
		{"video0": {"reference_start": "missing"}},
		{"plan2": {"reference_end": 30}},
		{"video2": {"duration": 5}},
		{"join": {"viral_durations": []float64{3}}},
		{"join": {"drama_timeline": nil}},
	} {
		if g.checkVideoSources(nil, override) == nil {
			t.Fatalf("accepted inconsistent row override: %v", override)
		}
	}
	// Charge for the generated and supplied seconds of each window exactly once.
	catalog := []rustai.ModelInfo{{Code: "test-r2v", Modality: "video", BillReferenceVideo: true, MaxReferenceVideoSeconds: 15,
		Pricing: rustai.Pricing{PerSecond: map[string]float64{"720p": 0.1}}}}
	eng := &agent.Engine{}
	estimate := estimateRows(&g, []map[string][]Value{{}}, 1, func(n *Node) (float64, float64) {
		if n.Tool == "generate_video" {
			return eng.EstimateWithCatalog(nil, n.Tool, n.Args, catalog), 1
		}
		return toolCost(n)
	}, nil)
	if math.Abs(estimate.TotalUSD-(2*37*0.1+5*0.01)) > 1e-6 {
		t.Fatalf("wrong estimate %+v", estimate)
	}
	g.node("join").Inputs[0].From = "slot:ref_video"
	if g.checkVideoSources(nil, nil) == nil {
		t.Fatal("a supplied video cannot stand in for a generated clip")
	}
}

func TestViralJoinLimits(t *testing.T) {
	for _, bad := range []any{nil, "2", []any{"4"}, []float64{1.99}, []float64{15.16}, []float64{math.NaN()}, []float64{2, 2, 2, 2, 2, 2, 2, 2, 2}} {
		if _, err := viralDurations(bad, 1); err == nil {
			t.Fatalf("accepted %v", bad)
		}
	}
	if _, err := viralDurations([]any{2., 15.15}, 2); err != nil {
		t.Fatal(err)
	}
}

// Isolate the asset ownership check and registration from the user's database.
// SQL connections are never opened to a real server.
type filmAssets struct {
	driver.Connector
	driver.Conn
	allowed map[string]bool
	sources map[string]bool
	saved   string
	poster  string
}

func (a *filmAssets) Connect(context.Context) (driver.Conn, error) { return a, nil }
func (a *filmAssets) Driver() driver.Driver                        { return nil }
func (a *filmAssets) Close() error                                 { return nil }
func (a *filmAssets) QueryContext(_ context.Context, query string, args []driver.NamedValue) (driver.Rows, error) {
	if len(args) == 2 && args[1].Value == int64(73) && strings.Contains(query, "FROM ai_talents") {
		return &filmAssetRow{values: []driver.Value{"Cast", "", "ai", "active"}}, nil
	}
	if len(args) == 2 && args[0].Value == int64(73) && strings.Contains(query, "FROM ai_assets") &&
		(args[1].Value == "/storage/product.png" || args[1].Value == "/storage/source.mp4" || a.sources[args[1].Value.(string)]) {
		return &filmAssetRow{values: []driver.Value{int64(1)}}, nil
	}
	if !strings.Contains(query, "source='ai_generated'") || !strings.Contains(query, "COALESCE(project_id,0)=?") ||
		len(args) != 3 || args[0].Value != int64(73) || !a.allowed[args[1].Value.(string)] || args[2].Value != int64(0) {
		return nil, sql.ErrNoRows
	}
	return &filmAssetRow{values: []driver.Value{int64(1)}}, nil
}
func (a *filmAssets) ExecContext(_ context.Context, query string, args []driver.NamedValue) (driver.Result, error) {
	if !strings.Contains(query, "INSERT INTO ai_assets") || !strings.Contains(query, "NULLIF(?,0)") || args[0].Value != int64(73) || args[1].Value != int64(0) {
		return nil, errors.New("unexpected saved film owner")
	}
	a.saved = args[len(args)-1].Value.(string)
	var metadata map[string]string
	if len(args) != 9 || !strings.Contains(query, "metadata_json") ||
		json.Unmarshal([]byte(fmt.Sprint(args[len(args)-2].Value)), &metadata) != nil {
		return nil, errors.New("missing film poster metadata")
	}
	a.poster = metadata["poster_url"]
	return driver.RowsAffected(1), nil
}

type filmAssetRow struct{ values []driver.Value }

func (r *filmAssetRow) Columns() []string { return make([]string, len(r.values)) }
func (*filmAssetRow) Close() error        { return nil }
func (r *filmAssetRow) Next(out []driver.Value) error {
	if r.values == nil {
		return io.EOF
	}
	copy(out, r.values)
	r.values = nil
	return nil
}

func TestViralJoinRenderAndResume(t *testing.T) {
	if !CanJoinVideo() {
		t.Skip("FFmpeg unavailable")
	}
	ctx := context.WithValue(context.Background(), ctxUser{}, int64(73))
	store := storage.New(t.TempDir(), 20<<20)
	assets := &filmAssets{allowed: map[string]bool{}}
	db := sql.OpenDB(assets)
	defer db.Close()
	s := NewService(db, &agent.Engine{DB: db}, store)
	s.KeyFunc = func(context.Context, int64) string { return "" }
	run := func(args ...string) []byte {
		t.Helper()
		b, err := exec.CommandContext(ctx, "ffmpeg", append([]string{"-nostdin", "-v", "error"}, args...)...).CombinedOutput()
		if err != nil {
			t.Fatalf("%s: %v", b, err)
		}
		return b
	}
	for i, color := range []string{"red", "blue"} {
		file := color + ".mp4"
		args := []string{"-f", "lavfi", "-i", "color=" + color + ":s=160x90:r=30"}
		if i == 0 {
			args = append(args, "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100", "-c:a", "aac")
		}
		run(append(args, "-t", "4", "-c:v", "libx264", filepath.Join(store.BaseDir, file))...)
		assets.allowed["/storage/"+file] = true
	}
	ref := agent.Reference{Kind: "video", URL: "/storage/red.mp4"}
	if _, _, err := s.videoPath(ctx, 99, ref, true); err == nil {
		t.Fatal("other owner")
	}
	if _, _, err := s.videoPath(context.WithValue(ctx, ctxProject{}, int64(44)), 73, ref, true); err == nil {
		t.Fatal("other project")
	}
	if _, err := s.callTool(ctx, "concat_video", nil, []agent.Reference{ref, ref}, nil); err == nil {
		t.Fatal("legacy join must still require a project")
	}
	if _, err := s.callTool(ctx, "concat_video", map[string]any{"viral_durations": []float64{5}}, []agent.Reference{ref}, nil); err == nil {
		t.Fatal("large gap cannot be padded")
	}

	// Only paid generation is stubbed. The real runner, asset checks, encoder,
	// duration verification, final selection and retry logic run end to end.
	inputs := map[string][]Value{"product": {{Kind: "image", URL: "/storage/product.png"}}, "ref_video": {{Kind: "video", URL: "/storage/source.mp4"}}}
	s.Runner.Tool = func(ctx context.Context, tool string, args map[string]any, refs []agent.Reference, progress func(string, int)) (map[string]any, error) {
		switch tool {
		case "talent_pack":
			return map[string]any{"images": []string{fmt.Sprintf("/storage/%v.png", args["talent_id"])}}, nil
		case "analyze_video":
			return map[string]any{"kind": "text", "text": "summary", "product_garment": false, "video_prompt": fmt.Sprint(args["reference_start"])}, nil
		case "generate_video":
			if args["prompt"] != fmt.Sprint(args["reference_start"]) || refs[0].URL != "/storage/source.mp4" {
				return nil, errors.New("wrong interval or clip")
			}
			name := "red"
			if numArg(args["reference_start"]) > 0 {
				name = "blue"
			}
			return map[string]any{"kind": "video", "url": "/storage/" + name + ".mp4"}, nil
		default:
			return s.callTool(ctx, tool, args, refs, progress)
		}
	}
	for _, lengths := range [][]float64{{2.417}, {2.417, 4.15}} {
		g := normalSpeedGraph(lengths, len(lengths) == 1)
		if len(lengths) == 1 {
			g.node("join").Args["fps"] = 24
		}
		if err := g.Validate(AllowedTool); err != nil {
			t.Fatal(err)
		}
		if err := g.checkVideoSources(nil, nil); err != nil {
			t.Fatal(err)
		}
		req := CreateRequest{AppID: "viral-video", Graph: g, Bindings: inputs, DryRun: true}
		if id, est, err := s.Create(ctx, 73, &req); err != nil || id != 0 || est.Items != 1 || est.TotalUSD <= 0 {
			t.Fatalf("dry run: id=%d estimate=%+v err=%v", id, est, err)
		}
		req.ItemOverrides = []map[string]map[string]any{{"join": {"viral_durations": []float64{16}}}}
		if _, _, err := s.Create(ctx, 73, &req); !errors.Is(err, errViralLengths) {
			t.Fatalf("invalid override not rejected during estimate: %v", err)
		}
		rows, err := g.Items(inputs)
		if err != nil || len(rows) != 1 {
			t.Fatalf("items: %v %v", rows, err)
		}
		result := s.Runner.RunItem(ctx, &g, rows[0], nil, nil, Hooks{})
		if result.Status != "done" || len(result.Final) != 1 || assets.saved == "" || result.Final[0].URL != assets.saved {
			t.Fatalf("join failed: %+v", result)
		}
		if assets.poster == "" || result.Final[0].Poster != assets.poster || result.Steps["join"].Result["poster_url"] != assets.poster {
			t.Fatalf("poster missing from film or asset: %v %v", assets.poster, result.Final)
		}
		poster, _, err := store.EnsureLocalMedia(ctx, assets.poster)
		if err != nil {
			t.Fatal(err)
		}
		pixel := run("-i", poster, "-frames:v", "1", "-vf", "crop=2:2", "-pix_fmt", "rgb24", "-f", "rawvideo", "-")
		if len(pixel) != 12 || pixel[0] < 200 {
			t.Fatalf("poster is not the opening clip: %v", pixel)
		}
		path, _, err := store.EnsureLocalMedia(ctx, assets.saved)
		if err != nil {
			t.Fatal(err)
		}
		clip, err := probeClip(ctx, path)
		target := lengths[0]
		if len(lengths) > 1 {
			target += lengths[1]
		}
		if len(lengths) == 1 && math.Abs(clip.seconds-58./24) > .0001 {
			t.Fatalf("wrong 24fps clock: %.6f", clip.seconds)
		}
		if err != nil || !clip.audio || math.Abs(clip.seconds-target) > 1./30 {
			t.Fatalf("%+v, %v", clip, err)
		}
		if len(lengths) > 1 {
			for i, at := range []string{"2.3", "2.6", "6.5"} {
				pixel := run("-ss", at, "-i", path, "-frames:v", "1", "-vf", "crop=2:2", "-pix_fmt", "rgb24", "-f", "rawvideo", "-")
				if len(pixel) != 12 || pixel[min(i, 1)*2] < 200 {
					t.Fatalf("wrong frame at %s: %v", at, pixel)
				}
				pcm := run("-ss", at, "-i", path, "-t", "0.03", "-ac", "1", "-f", "s16le", "-")
				var peak byte
				for j := 1; j < len(pcm); j += 2 {
					if pcm[j] > peak {
						peak = pcm[j]
					}
				}
				if len(pcm) == 0 || (peak > 0) != (i == 0) {
					t.Fatalf("wrong audio at %s", at)
				}
			}
		}
		prior := result.Steps
		delete(prior, "join")
		var ran []string
		again := s.Runner.RunItem(ctx, &g, rows[0], prior, nil, Hooks{Before: func(_ context.Context, n *Node) error { ran = append(ran, n.Tool); return nil }})
		if again.Status != "done" || strings.Join(ran, ",") != "concat_video" {
			t.Fatalf("rerendered other clips: %v %v", ran, again.Error)
		}
	}
}

func TestViralJoinKeepsSpokenTailInSync(t *testing.T) {
	if !CanJoinVideo() {
		t.Skip("FFmpeg unavailable")
	}
	ctx := context.Background()
	dir := t.TempDir()
	run := func(args ...string) []byte {
		t.Helper()
		b, err := exec.CommandContext(ctx, "ffmpeg", append([]string{"-nostdin", "-v", "error"}, args...)...).CombinedOutput()
		if err != nil {
			t.Fatalf("%s: %v", b, err)
		}
		return b
	}
	// A 710 Hz tone and a blue frame mark a final word entirely after the cut.
	// The rest of the AAC stream has low-level noise rather than digital silence.
	src := filepath.Join(dir, "source.mp4")
	run("-f", "lavfi", "-i", "color=red:s=160x90:r=30:d=5",
		"-f", "lavfi", "-i", "sine=frequency=710:sample_rate=48000:duration=5",
		"-vf", "drawbox=color=blue:t=fill:enable='between(t,3.55,3.9)'",
		"-af", "volume=0.08:enable='not(between(t,3.55,3.9))'", "-c:v", "libx264", "-c:a", "aac", src)
	clip, err := probeClip(ctx, src)
	if err != nil {
		t.Fatal(err)
	}
	if keep, err := fitSpokenTail(ctx, clip, 4.1); err != nil || keep != 4.1 {
		t.Fatalf("quiet padding must be trimmed at normal speed: %v %v", keep, err)
	}
	for _, length := range []float64{4, 5} {
		clip.seconds = length
		keep, err := fitSpokenTail(ctx, clip, 3.5)
		if err != nil || keep < 3.9 || keep > 3.5*maxSpokenRate+1e-6 {
			t.Fatalf("wrong retained time for %vs: %v %v", length, keep, err)
		}
		out := filepath.Join(dir, fmt.Sprintf("film-%.0f.mp4", length))
		args, _, _ := timedJoinArgs([]clipInfo{clip}, out, []timedCut{{frames: 105, keep: keep}}, 30)
		run(args...)
		if c, err := probeClip(ctx, out); err != nil || c.seconds != 3.5 || !c.audio {
			t.Fatalf("invalid output: %+v %v", c, err)
		}
		at := fmt.Sprintf("%.6f", 3.66*3.5/keep)
		pixel := run("-ss", at, "-i", out, "-frames:v", "1", "-vf", "crop=2:2", "-pix_fmt", "rgb24", "-f", "rawvideo", "-")
		if len(pixel) != 12 || pixel[2] < 200 {
			t.Fatalf("video did not retain final action at %ss: %v", at, pixel)
		}
		pcm := run("-ss", at, "-i", out, "-t", "0.1", "-ac", "1", "-ar", "8000", "-f", "s16le", "-")
		var previous, peak, cycles int
		for i := 0; i+1 < len(pcm); i += 2 {
			v := int(int16(binary.LittleEndian.Uint16(pcm[i:])))
			if previous < 0 && v >= 0 {
				cycles++
			}
			peak = max(peak, v)
			previous = v
		}
		if peak < 1000 || cycles < 69 || cycles > 73 {
			t.Fatalf("final sound was cut or pitch changed: peak=%d freq=%dHz", peak, cycles*10)
		}
	}
}

func TestViralJoinContinuousMusicLimitsTempoAndFades(t *testing.T) {
	if !CanJoinVideo() {
		t.Skip("FFmpeg unavailable")
	}
	dir := t.TempDir()
	run := func(args ...string) []byte {
		t.Helper()
		b, err := exec.CommandContext(t.Context(), "ffmpeg", append([]string{"-nostdin", "-v", "error"}, args...)...).CombinedOutput()
		if err != nil {
			t.Fatalf("%s: %v", b, err)
		}
		return b
	}
	// Two sustained notes plus a rhythmic pulse, all well above the gate.
	// Blue indicates the expected retained tail, green the excess footage.
	src := filepath.Join(dir, "music.mp4")
	run("-f", "lavfi", "-i", "color=red:s=160x90:r=30:d=4",
		"-f", "lavfi", "-i", "aevalsrc=0.15*sin(2*PI*330*t)+0.1*sin(2*PI*440*t)+0.08*sin(2*PI*110*t)*cos(2*PI*2*t):s=48000:d=4",
		"-vf", "drawbox=color=blue:t=fill:enable='gte(t,2.04)',drawbox=color=green:t=fill:enable='gte(t,2.3)'",
		"-c:v", "libx264", "-c:a", "aac", src)
	c, err := probeClip(t.Context(), src)
	if err != nil {
		t.Fatal(err)
	}
	keep, err := fitSpokenTail(t.Context(), c, 2)
	if err != nil || math.Abs(keep-2.24) > 1e-6 {
		t.Fatalf("4 s of background audio forced excessive acceleration: keep=%v err=%v", keep, err)
	}
	out := filepath.Join(dir, "film.mp4")
	args, _, _ := timedJoinArgs([]clipInfo{c}, out, []timedCut{{frames: 60, keep: keep}}, 30)
	run(args...)
	if film, err := probeClip(t.Context(), out); err != nil || film.seconds != 2 || !film.audio {
		t.Fatalf("wrong film clock: %+v %v", film, err)
	}
	pixel := run("-ss", "1.9", "-i", out, "-frames:v", "1", "-vf", "crop=2:2", "-pix_fmt", "rgb24", "-f", "rawvideo", "-")
	if len(pixel) != 12 || pixel[2] < 200 {
		t.Fatalf("video and audio must use the same crop and speed: %v", pixel)
	}
	pcm := run("-i", out, "-ac", "1", "-ar", "48000", "-f", "s16le", "-")
	if len(pcm) < 2*48000*2 {
		t.Fatal("audio ended early")
	}
	rms := func(startMS, endMS int) float64 {
		var energy float64
		for n := startMS * 48; n < endMS*48; n++ {
			v := float64(int16(binary.LittleEndian.Uint16(pcm[n*2:])))
			energy += v * v
		}
		return math.Sqrt(energy / float64((endMS-startMS)*48))
	}
	before, tail := rms(1900, 1940), rms(1980, 1995)
	if before < 1000 || tail >= before*.55 {
		t.Fatalf("missing light fade on cut audio: before=%.1f tail=%.1f", before, tail)
	}
}

func TestViralOmissionValidation(t *testing.T) {
	lengths := []float64{5.125, 9.958}
	for _, v := range []any{[]any{nil}, []any{nil, 0}, []any{nil, map[string]any{"start": 0, "end": 1}}, []any{nil, takeOmission{3, 2}}, []any{takeOmission{2, 2.01}, nil}} {
		if _, err := viralOmissions(v, lengths); err == nil {
			t.Fatalf("invalid edit accepted: %v", v)
		}
	}
	for _, e := range []takeOmission{{1, 4}, {1, 10}, {1, 11}} {
		if _, err := e.split(10, 300, 30); err == nil {
			t.Errorf("invalid cut: %v", e)
		}
	}
	if !CanJoinVideo() {
		t.Skip("FFmpeg unavailable")
	}
	// Keep both sides, excise the centre, then slow the two tracks together.
	ctx := context.Background()
	dir := t.TempDir()
	src, out := filepath.Join(dir, "take.mp4"), filepath.Join(dir, "joined.mp4")
	run := func(args ...string) []byte {
		t.Helper()
		b, err := exec.Command("ffmpeg", append([]string{"-nostdin", "-v", "error"}, args...)...).CombinedOutput()
		if err != nil {
			t.Fatalf("%s: %v", b, err)
		}
		return b
	}
	run("-f", "lavfi", "-i", "color=red:s=160x90:r=30:d=5", "-f", "lavfi", "-i", "sine=frequency=640:sample_rate=48000:duration=5",
		"-vf", "drawbox=color=green:t=fill:enable='gte(t,2)',drawbox=color=blue:t=fill:enable='gte(t,3)'",
		"-af", "volume=0:enable='not(between(t,2.1,2.9))'", "-c:v", "libx264", "-c:a", "aac", src)
	e, err := viralOmissions([]any{nil, takeOmission{2, 3}}, lengths)
	if err != nil || e[0] != nil {
		t.Fatal("invalid take selection")
	}
	parts, err := e[1].split(5, 150, 30)
	if err != nil || parts[0].frames != 75 || parts[1].frames != 75 {
		t.Fatalf("bad split %v: %v", parts, err)
	}
	c, err := probeClip(ctx, src)
	if err != nil {
		t.Fatal(err)
	}
	c.seconds = 2
	args, _, _ := timedJoinArgs([]clipInfo{c, c}, out, parts, 30)
	run(args...)
	if c, err := probeClip(ctx, out); err != nil || !c.audio || c.seconds != 5 {
		t.Fatalf("invalid join %v: %v", c, err)
	}
	for i, at := range []string{"2.3", "2.7"} {
		px := run("-ss", at, "-i", out, "-frames:v", "1", "-vf", "crop=2:2", "-pix_fmt", "rgb24", "-f", "rawvideo", "-")
		if len(px) != 12 || px[i*2] < 200 {
			t.Fatalf("wrong frame at %s: %v", at, px)
		}
	}
	pcm := run("-i", out, "-ac", "1", "-ar", "8000", "-f", "s16le", "-")
	for i := 0; i+1 < len(pcm); i += 2 {
		if math.Abs(float64(int16(binary.LittleEndian.Uint16(pcm[i:])))) > 50 {
			t.Fatal("removed audio still present")
		}
	}
}

func TestViralShotJoinValidationAndRender(t *testing.T) {
	for _, bad := range []any{nil, "1", []any{"0.8"}, []float64{0.49}, []float64{15.16}, []float64{math.NaN()}, []float64{1, 1, 1, 1, 1, 1, 1, 1, 1}} {
		if _, err := viralShotDurations(bad, 1); err == nil {
			t.Fatalf("accepted invalid viral_shot_durations %v", bad)
		}
	}
	if _, err := viralShotDurations([]any{0.5, 1.5, 15.15}, 3); err != nil {
		t.Fatalf("rejected valid viral_shot_durations: %v", err)
	}
	if !CanJoinVideo() {
		t.Skip("FFmpeg unavailable")
	}
	lengths := []float64{0.8, 1.5, 1.2}
	g := Graph{
		Version: 1,
		Slots: []Slot{
			{Key: "frame_1", Kind: "image"},
			{Key: "frame_2", Kind: "image"},
			{Key: "frame_3", Kind: "image"},
		},
		Outputs: map[string]string{"final": "node:join"},
	}
	join := Node{Ref: "join", Tool: "concat_video", Args: map[string]any{"viral_shot_durations": lengths, "fps": 30}}
	for i := range lengths {
		n := strconv.Itoa(i + 1)
		v := Node{
			Ref:  "video" + n,
			Tool: "generate_video",
			Args: map[string]any{"model": "test-i2v", "duration": 4, "prompt": "smooth camera push"},
			Inputs: []Input{
				{Arg: "first_frame", From: "slot:frame_" + n},
			},
		}
		join.Inputs = append(join.Inputs, Input{Arg: "clips", From: "node:" + v.Ref, Multi: true})
		g.Nodes = append(g.Nodes, v)
	}
	g.Nodes = append(g.Nodes, join)

	if err := g.Validate(AllowedTool); err != nil {
		t.Fatal(err)
	}
	if err := g.checkVideoSources(nil, nil); err != nil {
		t.Fatalf("valid shot join rejected: %v", err)
	}
	for _, override := range []map[string]map[string]any{
		{"join": {"viral_shot_durations": []float64{0.3, 1.5, 1.2}}},
		{"join": {"viral_durations": []float64{2, 2, 2}}},
		{"join": {"drama_timeline": nil}},
		{"video1": {"duration": 3}},
	} {
		if g.checkVideoSources(nil, override) == nil {
			t.Fatalf("accepted invalid shot join override: %v", override)
		}
	}

	// Render exact fast-cut shots through callTool("concat_video") with viral_shot_durations.
	dir := t.TempDir()
	st := storage.New(dir, 50<<20)
	var refs []agent.Reference
	allowed := map[string]bool{}
	for i, color := range []string{"red", "green", "blue"} {
		tmp := filepath.Join(dir, fmt.Sprintf("shot%d.mp4", i+1))
		if out, err := exec.Command("ffmpeg", "-nostdin", "-v", "error",
			"-f", "lavfi", "-i", fmt.Sprintf("color=%s:s=180x320:r=30:d=4", color),
			"-f", "lavfi", "-i", fmt.Sprintf("sine=frequency=%d:sample_rate=48000:duration=4", 300+i*120),
			"-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", tmp).CombinedOutput(); err != nil {
			t.Fatalf("ffmpeg shot %d: %v %s", i+1, err, out)
		}
		sf, err := st.SaveVideoFile(context.Background(), tmp, "generated", fmt.Sprintf("shot%d.mp4", i+1))
		if err != nil {
			t.Fatal(err)
		}
		allowed[sf.URL] = true
		refs = append(refs, agent.Reference{Kind: "video", URL: sf.URL})
	}
	sources := map[string]bool{}
	db := sql.OpenDB(&filmAssets{allowed: allowed, sources: sources})
	defer db.Close()
	svc := &Service{DB: db, Storage: st}
	ctx := context.WithValue(context.Background(), ctxUser{}, int64(73))
	out, err := svc.callTool(ctx, "concat_video", map[string]any{"viral_shot_durations": lengths, "fps": 30}, refs, nil)
	if err != nil {
		t.Fatalf("callTool concat_video viral_shot_durations error: %v", err)
	}
	gotDur, _ := out["duration"].(float64)
	if math.Abs(gotDur-3.5) > 0.05 {
		t.Fatalf("expected exact joined duration ~3.5s, got %v (%+v)", gotDur, out)
	}

	// Verify audio_mode="mute" strips per-clip audio cleanly into silence.
	muteOut, err := svc.callTool(ctx, "concat_video", map[string]any{"viral_shot_durations": lengths, "fps": 30, "audio_mode": "mute"}, refs, nil)
	if err != nil {
		t.Fatalf("callTool concat_video audio_mode=mute error: %v", err)
	}
	mutePath, _, err := st.EnsureLocalMedia(ctx, muteOut["url"].(string))
	if err != nil {
		t.Fatal(err)
	}
	pcmMute, err := exec.Command("ffmpeg", "-nostdin", "-v", "error", "-i", mutePath, "-ac", "1", "-ar", "8000", "-f", "s16le", "-").Output()
	if err != nil || len(pcmMute) == 0 {
		t.Fatalf("mute audio decode failed: %v", err)
	}
	for i := 0; i+1 < len(pcmMute); i += 2 {
		if math.Abs(float64(int16(binary.LittleEndian.Uint16(pcmMute[i:])))) > 50 {
			t.Fatal("expected silent track for audio_mode=mute")
		}
	}

	// Verify audio_mode="source" replaces disjoint clip tones with one continuous audio_source track.
	srcTmp := filepath.Join(dir, "ref_bgm.mp4")
	if outB, err := exec.Command("ffmpeg", "-nostdin", "-v", "error",
		"-f", "lavfi", "-i", "color=black:s=180x320:r=30:d=5",
		"-f", "lavfi", "-i", "sine=frequency=880:sample_rate=48000:duration=5",
		"-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", srcTmp).CombinedOutput(); err != nil {
		t.Fatalf("ffmpeg ref_bgm: %v %s", err, outB)
	}
	sfBGM, err := st.SaveVideoFile(context.Background(), srcTmp, "imports", "ref_bgm.mp4")
	if err != nil {
		t.Fatal(err)
	}
	sources[sfBGM.URL] = true
	refsWithBGM := make([]agent.Reference, 0, len(refs)+1)
	clipIDs := make([]string, 0, len(refs))
	for i, r := range refs {
		r.ID = fmt.Sprintf("clip_%d", i)
		clipIDs = append(clipIDs, r.ID)
		refsWithBGM = append(refsWithBGM, r)
	}
	refsWithBGM = append(refsWithBGM, agent.Reference{ID: "bgm_ref", Kind: "video", URL: sfBGM.URL})
	srcOut, err := svc.callTool(ctx, "concat_video", map[string]any{
		"viral_shot_durations": lengths,
		"fps":                  30,
		"audio_mode":           "source",
		"clips":                clipIDs,
		"audio_source":         "bgm_ref",
	}, refsWithBGM, nil)
	if err != nil {
		t.Fatalf("callTool concat_video audio_mode=source error: %v", err)
	}
	srcDur, _ := srcOut["duration"].(float64)
	if math.Abs(srcDur-3.5) > 0.05 {
		t.Fatalf("expected source-audio duration ~3.5s, got %v", srcDur)
	}

	// Verify Keyframe-Guided R2V shot-remake graph validation (approved keyframes + ref_video segments + audio_source).
	r2vGraph := Graph{
		Version: 1,
		Slots: []Slot{
			{Key: "ref_video", Kind: "video"},
			{Key: "frame_1", Kind: "image"},
			{Key: "frame_2", Kind: "image"},
		},
		Nodes: []Node{
			{
				Ref: "seg1", Tool: "generate_video",
				Args: map[string]any{"model": "sx-minimax-h3-v2", "duration": 6, "reference_start": 0.0, "reference_end": 5.5, "prompt": "seg 1"},
				Inputs: []Input{
					{Arg: "reference_videos", From: "slot:ref_video", Multi: true},
					{Arg: "reference_images", From: "slot:frame_1", Multi: true},
				},
			},
			{
				Ref: "seg2", Tool: "generate_video",
				Args: map[string]any{"model": "sx-minimax-h3-v2", "duration": 5, "reference_start": 5.5, "reference_end": 10.0, "prompt": "seg 2"},
				Inputs: []Input{
					{Arg: "reference_videos", From: "slot:ref_video", Multi: true},
					{Arg: "reference_images", From: "slot:frame_2", Multi: true},
				},
			},
			{
				Ref: "join", Tool: "concat_video",
				Args: map[string]any{"viral_shot_durations": []float64{5.5, 4.5}, "fps": 30, "audio_mode": "source"},
				Inputs: []Input{
					{Arg: "clips", From: "node:seg1", Multi: true},
					{Arg: "clips", From: "node:seg2", Multi: true},
					{Arg: "audio_source", From: "slot:ref_video"},
				},
			},
		},
		Outputs: map[string]string{"final": "node:join"},
	}
	if err := r2vGraph.Validate(AllowedTool); err != nil {
		t.Fatalf("keyframe-guided R2V graph failed Validate: %v", err)
	}
	if err := r2vGraph.checkVideoSources(nil, nil); err != nil {
		t.Fatalf("keyframe-guided R2V graph failed checkVideoSources: %v", err)
	}
	for _, bad := range []map[string]map[string]any{
		{"join": {"audio_mode": "bogus"}},
		{"seg2": {"reference_start": 6.0}},
	} {
		if r2vGraph.checkVideoSources(nil, bad) == nil {
			t.Fatalf("accepted invalid R2V override: %v", bad)
		}
	}

	// Verify raw Direct V2V Edit graph allows 0 reference images (text-only edit) while non-raw still rejects it.
	rawEditGraph := Graph{
		Version: 1,
		Slots:   []Slot{{Key: "ref_video", Kind: "video"}},
		Nodes: []Node{
			{
				Ref: "edit1", Tool: "generate_video",
				Args:   map[string]any{"model": "argolink-video-wan-3", "duration": 12, "raw": true, "reference_start": 0.0, "reference_end": 11.1, "prompt": "Change background to sunset beach."},
				Inputs: []Input{{Arg: "reference_videos", From: "slot:ref_video", Multi: true}},
			},
			{
				Ref: "join", Tool: "concat_video",
				Args: map[string]any{"viral_shot_durations": []float64{11.1}, "fps": 30, "audio_mode": "source"},
				Inputs: []Input{
					{Arg: "clips", From: "node:edit1", Multi: true},
					{Arg: "audio_source", From: "slot:ref_video"},
				},
			},
		},
		Outputs: map[string]string{"final": "node:join"},
	}
	if err := rawEditGraph.Validate(AllowedTool); err != nil {
		t.Fatalf("raw direct edit graph failed Validate: %v", err)
	}
	if err := rawEditGraph.checkVideoSources(nil, nil); err != nil {
		t.Fatalf("raw direct edit graph failed checkVideoSources: %v", err)
	}
	if rawEditGraph.checkVideoSources(nil, map[string]map[string]any{"edit1": {"raw": false}}) == nil {
		t.Fatal("non-raw R2V clip with 0 reference images must still be rejected")
	}
}

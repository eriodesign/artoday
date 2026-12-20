package flowrun

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"creator-backend/internal/agent"
	"creator-backend/internal/storage"
	"creator-backend/internal/videoanalysis"
)

func autoEditFixture() (*runRow, map[string][]Value) {
	g := normalSpeedGraph([]float64{3}, false)
	g.node("plan0").Args["reference_intent"] = "shots"
	meta := map[string]any{"viral_video": map[string]any{"supports_r2v": true, "controls": map[string]any{"style": []any{"action", "camera", "pace"}, "followSource": true}}}
	return &runRow{appID: "viral-video", uid: 73, graph: g, meta: meta}, map[string][]Value{"ref_video": {{Kind: "video", URL: "/storage/source.mp4"}}}
}

func TestAutoEditRespectsOriginalAndIntent(t *testing.T) {
	svc := &Service{}
	rr, in := autoEditFixture()
	settings := rr.meta["viral_video"].(map[string]any)["controls"].(map[string]any)
	control := func() (viralEdit, bool) {
		ctx := svc.withViralEdit(context.Background(), rr, in)
		edit, ok := ctx.Value(alignmentKey{}).(viralEdit)
		return edit, ok
	}
	if edit, ok := control(); !ok || edit.manual || edit.single || !edit.motion || edit.source != "/storage/source.mp4" {
		t.Fatalf("missing edit: %+v", edit)
	}
	settings["customShots"] = true
	if edit, _ := control(); !edit.manual {
		t.Fatal("ignored manual timing")
	}
	settings["styleOnly"] = true
	if _, ok := control(); ok {
		t.Fatal("style-only must not retime")
	}
	settings["styleOnly"] = false
	settings["style"] = []string{"camera", "action"}
	if _, ok := control(); ok {
		t.Fatal("disabled pace")
	}
	settings["style"] = []string{"pace"}
	if edit, ok := control(); !ok || edit.checkWind || edit.motion {
		t.Fatal("disabled motion")
	}
	rr.appID = "other"
	if _, ok := control(); ok {
		t.Fatal("another app")
	}
	rr.appID = "viral-video"
	rr.graph.node("plan0").Inputs[0].From = "slot:other"
	if _, ok := control(); ok {
		t.Fatal("wrong source")
	}
	rr.graph.node("plan0").Inputs[0].From = "slot:ref_video"
	rr.graph.Outputs["final"] = "node:video0"
	if edit, ok := control(); !ok || !edit.single {
		t.Fatal("missing fixed-length render")
	}
	rr.meta["viral_stage"] = "render"
	rr.meta["preview_id"] = "invalid"
	if _, ok := control(); ok {
		t.Fatal("unverified preview linked")
	}
}

func TestAutoEditLegacyFollowSource(t *testing.T) {
	svc := &Service{}
	rr, inputs := autoEditFixture()
	args := rr.graph.node("plan0").Args
	delete(args, "reference_intent")
	video := rr.meta["viral_video"].(map[string]any)
	controls := video["controls"].(map[string]any)
	check := func(reason string, want bool) {
		t.Helper()
		ctx := svc.withViralEdit(t.Context(), rr, inputs)
		_, enabled := ctx.Value(alignmentKey{}).(viralEdit)
		if enabled != want {
			t.Errorf("%s: alignment enabled = %t, want %t", reason, enabled, want)
		}
	}
	check("legacy R2V with measured intervals", true)
	if _, exists := args["reference_intent"]; exists {
		t.Fatal("modified saved graph")
	}
	args["reference_intent"] = "style"
	check("explicit style", false)
	delete(args, "reference_intent")
	controls["styleOnly"] = true
	check("style-only form", false)
	controls["styleOnly"] = false
	delete(controls, "followSource")
	check("no timing opt-in", false)
	controls["followSource"] = true
	video["supports_r2v"] = false
	check("unsupported model", false)
	video["supports_r2v"] = true
	args["mode"] = "first_frame"
	check("opening frame", false)
	args["mode"] = "r2v"
	delete(args, "reference_end")
	check("incomplete interval", false)
}

func TestAutoEditPlannerEvidenceScopedToTake(t *testing.T) {
	rr, in := autoEditFixture()
	ctx := (&Service{}).withViralEdit(context.Background(), rr, in)
	ctx = withViralObservations(ctx, map[string]*Step{
		"a": {Tool: "analyze_video", Args: map[string]any{"reference_start": 0.}, Result: map[string]any{"wind_occlusions": []any{map[string]any{"start": .2, "end": .6}}}},
		"b": {Tool: "analyze_video", Args: map[string]any{"reference_start": 4.51}, Result: map[string]any{"wind_occlusions": []any{}}},
		"c": {Tool: "generate_video", Args: map[string]any{"reference_start": 8.}, Result: map[string]any{"wind_occlusions": []any{true}}},
	})
	observed := ctx.Value(alignmentKey{}).(viralEdit).observations
	if len(observed) != 2 || !observed[0] || observed[4510] {
		t.Fatal(observed)
	}
}

// Real demux and encode. Source cuts at 1s, generated take at 1.5s.
// The yellow bar marks screen-left and the tone spans the trimmed picture.
func TestAutoEditRespectCutsBackgroundAndSound(t *testing.T) {
	if !CanJoinVideo() {
		t.Skip("ffmpeg unavailable")
	}
	store := storage.New(t.TempDir(), 20<<20)
	ctx := context.WithValue(context.Background(), ctxUser{}, int64(73))
	ff := func(args ...string) []byte {
		t.Helper()
		b, e := exec.CommandContext(ctx, "ffmpeg", append([]string{"-v", "error", "-nostdin"}, args...)...).CombinedOutput()
		if e != nil {
			t.Fatalf("%s: %v", b, e)
		}
		return b
	}
	testFile := func(name, seconds string) {
		ff("-f", "lavfi", "-i", "color=blue:s=160x90:r=30:d=4,drawbox=color=red:t=fill:enable='lt(t,"+seconds+")',drawbox=x=0:y=0:w=25:h=90:color=yellow:t=fill",
			"-f", "lavfi", "-i", "sine=f=660:r=48000:d=4", "-c:v", "libx264", "-c:a", "aac", filepath.Join(store.BaseDir, name))
	}
	testFile("source.mp4", "1")
	testFile("take.mp4", "1.5")
	db := sql.OpenDB(&filmAssets{allowed: map[string]bool{"/storage/take.mp4": true}})
	defer db.Close()
	svc := NewService(db, &agent.Engine{DB: db}, store)
	raw := []agent.Reference{{Kind: "video", URL: "/storage/take.mp4"}}
	rr, in := autoEditFixture()
	t.Run("review actual file after alignment", func(t *testing.T) {
		row, inputs := autoEditFixture()
		row.graph = normalSpeedGraph([]float64{4}, false)
		ff("-f", "lavfi", "-i", "color=white:s=100x100,drawbox=x=20:y=20:w=60:h=60:color=blue:t=fill",
			"-frames:v", "1", filepath.Join(store.BaseDir, "product.png"))
		inputs["product"] = []Value{{Kind: "image", URL: "/storage/product.png"}}
		steps := map[string]*Step{"plan0": {Tool: "analyze_video", Result: map[string]any{"product_garment": true}}}
		edit := withViralObservations(svc.withViralEdit(ctx, row, inputs), steps)
		out, err := svc.joinVideo(edit, 73, raw, []float64{4}, nil, 30, nil)
		if err != nil {
			t.Fatal(err)
		}
		review, ok := out["viral_review"].(videoanalysis.EditReview)
		if !ok || review.Status != "attention" || len(review.Shots) != 2 ||
			review.Shots[0].Color != "weak" || review.Shots[1].Color != "visible" ||
			!slices.Equal(review.Issues, []string{"product_color_partial", "product_color_change"}) ||
			review.ColorChange == nil || review.ColorChange.Before != 29./30 || review.ColorChange.After != 1 {
			t.Fatalf("check should measure the edited output: %+v", review)
		}
	})
	join := func(runCtx context.Context) (string, alignmentReport) {
		t.Helper()
		out, err := svc.joinVideo(runCtx, 73, raw, []float64{3}, nil, 30, nil)
		if err != nil {
			t.Fatal(err)
		}
		p, e := store.DiskPathFromURL(out["url"].(string))
		if e != nil {
			t.Fatal(e)
		}
		r, _ := out["auto_alignment"].(alignmentReport)
		return p, r
	}
	normal, _ := join(ctx)
	edit := svc.withViralEdit(ctx, rr, in)
	result, r := join(edit)
	if r.Status != "aligned" || r.Cuts != 1 || r.Opposite || r.WindMissing {
		t.Fatalf("report: %+v", r)
	}
	report, err := videoanalysis.AnalyzeVideo(ctx, result, videoanalysis.AnalyzeOptions{})
	if err != nil || len(report.Shots) != 2 || report.Shots[1].StartFrame != 30 || report.Shots[1].EndFrame != 90 {
		t.Fatalf("wrong result: %+v %v", report, err)
	}
	for _, at := range []string{"0.5", "1.2", "2.7"} {
		frame := ff("-ss", at, "-i", result, "-frames:v", "1", "-pix_fmt", "gray", "-f", "rawvideo", "-")
		if len(frame) != 160*90 || frame[10] < 180 || frame[149] > 145 {
			t.Fatal("background moved at " + at)
		}
	}
	sound := func(p string) []byte { return ff("-i", p, "-vn", "-c:a", "copy", "-f", "adts", "-") }
	if a, b := sound(normal), sound(result); len(a) == 0 || !bytes.Equal(a, b) {
		t.Fatal("picture edit changed continuous sound")
	}
	rr.graph.Outputs["final"] = "node:video0"
	once := svc.withViralEdit(ctx, rr, in)
	single := map[string]any{"url": raw[0].URL, "remote_url": "old", "cost_usd": .88, "model": "video/test"}
	var updates []string
	svc.alignSingle(once, 73, single, 3, func(text string, pct int) {
		if pct < 94 || pct >= 100 {
			t.Errorf("unexpected single alignment milestone %d", pct)
		}
		updates = append(updates, text)
	})
	if !strings.Contains(strings.Join(updates, "\n"), "已编码 90/90 帧") {
		t.Errorf("missing single alignment frames: %v", updates)
	}
	if single["url"] == raw[0].URL || single["remote_url"] != nil || single["cost_usd"] != .88 || single["model"] != "video/test" {
		t.Fatal(single)
	}
	b, _ := json.Marshal(single["auto_alignment"])
	if !strings.Contains(string(b), `"cuts":1`) {
		t.Fatal(string(b))
	}
	manual := context.WithValue(ctx, alignmentKey{}, viralEdit{source: "/storage/source.mp4", manual: true})
	if _, r = join(manual); r.Status != "manual" {
		t.Fatal("manual edit replaced")
	}
	denied := context.WithValue(ctx, alignmentKey{}, viralEdit{source: "/storage/take.mp4"})
	if _, r = join(denied); r.Status != "fallback" {
		t.Fatal("unverified source reused")
	}
	// If the generator missed the cut, never fabricate a cut by mirroring.
	ff("-y", "-f", "lavfi", "-i", "color=blue:s=160x90:r=30:d=4", "-c:v", "libx264", filepath.Join(store.BaseDir, "take.mp4"))
	if _, r = join(edit); r.Status != "fallback" {
		t.Fatalf("missing boundary: %+v", r)
	}
}

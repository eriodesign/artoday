package flowrun

import (
	"context"
	"errors"
	"math"
	"strings"
	"testing"

	"creator-backend/internal/agent"
	"creator-backend/internal/videoanalysis"
)

func TestDirectorEvidenceRetakeTargets(t *testing.T) {
	req := automaticRelay()
	g := &req.Graph
	r := testDirectorReview(false)
	r.Issues = []string{"speech_missing"}
	e := &directorAutoEdit{Speech: "attention", Fault: 2}
	for _, issue := range []string{"speech_extra", "speech_missing"} {
		r.Issues = []string{issue}
		c := repairTarget(g, r, e)
		if c.take != 2 || c.ref != "video1" || !strings.Contains(c.direction, "exactly once") || !strings.Contains(c.direction, "6.00 seconds") {
			t.Fatal(c)
		}
	}
	for _, tc := range []struct {
		speech   string
		repaired bool
		fault    int
		issues   []string
	}{
		{"attention", false, 1, []string{"speech_extra"}}, // linked successor
		{"attention", false, 0, []string{"speech_missing"}},
		{"attention", false, 3, []string{"speech_missing"}},
		{"unavailable", false, 2, []string{"speech_missing"}},
		{"attention", false, 2, []string{"speech_unverified", "speech_extra"}},
		{"attention", false, 2, []string{"speech_repeat", "speech_extra"}},
		{"attention", true, 2, []string{"speech_missing"}},
		{"repaired", false, 2, []string{"speech_missing"}},
		{"attention", false, 2, nil},
	} {
		r.Issues = tc.issues
		if c := repairTarget(g, r, &directorAutoEdit{Fault: tc.fault, Speech: tc.speech, Repaired: tc.repaired}); c.ref != "" {
			t.Fatalf("unsupported retake %+v %+v", tc, c)
		}
	}
	r.Issues = []string{"speech_missing"}
	for _, mode := range []string{"source", "mute"} {
		g.node("join").Args["audio_mode"] = mode
		if c := repairTarget(g, r, e); c.ref != "" {
			t.Fatal("generated voice is not in this mix")
		}
	}
	delete(g.node("join").Args, "audio_mode")
	r.Shots[0].BlankAt = new(float64)
	*r.Shots[0].BlankAt = 9
	if c := repairTarget(g, r, e); !strings.Contains(c.direction, "blank") {
		t.Fatal("blank should win", c)
	}
}

func TestDirectorEvidenceRetakeActionCoordinates(t *testing.T) {
	req := automaticRelay()
	r := testDirectorReview(false)
	g := &req.Graph
	observed := 8.8
	for _, status := range []string{"missing", "different", "drift"} {
		e := &directorAutoEdit{Actions: []gestureCheck{
			{Action: "turn_right", Status: "missing", Start: 2, End: 2.8}, // linked previous
			{Action: "turn_left", Status: status, Start: 7.2, End: 7.8, Observed: &observed, Evidence: "never insert this"},
		}}
		c := repairTarget(g, r, e)
		if c.ref != "video1" || c.take != 2 || !strings.Contains(c.direction, "1.20 to 1.80") || !strings.Contains(c.direction, "screen left") || strings.Contains(c.direction, "never insert this") {
			t.Fatalf("wrong %s prompt: %+v", status, c)
		}
	}
	for _, event := range []gestureCheck{
		{Action: "hand_over_head", Status: "unclear", Start: 6, End: 8},
		{Action: "unknown instruction", Status: "missing", Start: 6, End: 8},
		{Action: "turn_left", Status: "missing", Start: 11, End: 13},
		{Action: "turn_left", Status: "missing", Start: 6, End: math.NaN()},
		{Action: "turn_left", Status: "drift", Start: 6, End: 8},
		{Action: "look_down", Status: "drift", Start: 6, End: 8, Observed: new(float64)},
	} {
		if c := repairTarget(g, r, &directorAutoEdit{Actions: []gestureCheck{event}}); c.ref != "" {
			t.Fatalf("untrusted action %+v", event)
		}
	}
}

func TestDirectorEvidenceRetakeKeepsOnlyPairedPrimary(t *testing.T) {
	req := automaticRelay()
	req.Graph.node("join").Args[continuousAt] = []float64{}
	s := &Service{Runner: &Runner{Tool: previewTool}}
	ctx := context.WithValue(t.Context(), alignmentKey{}, viralEdit{director: true})
	base := s.Runner.RunItem(ctx, &req.Graph, req.Bindings, nil, nil, Hooks{})
	if base.Status != "done" {
		t.Fatal(base.Status, base.Error)
	}
	base.Steps["plan0"].Result["script"] = "other line"
	base.Steps["plan1"].Result["script"] = "approved line"
	ctx = context.WithValue(ctx, backupKey{}, map[string]directorBackup{"video0": {url: "stale", script: "stale"}, "video1": {url: "other", script: "other"}})
	calls := 0
	s.Runner.Tool = func(ctx context.Context, name string, args map[string]any, refs []agent.Reference, _ func(string, int)) (map[string]any, error) {
		calls++
		if name == "generate_video" && calls == 1 && strings.HasSuffix(args["prompt"].(string), "new direction") {
			return map[string]any{"kind": "video", "url": "/storage/alternate.mp4"}, nil
		}
		if name == "concat_video" && calls == 2 {
			edit, _ := ctx.Value(alignmentKey{}).(viralEdit)
			wanted := directorBackup{url: "/storage/clip6.mp4", script: "approved line"}
			if len(edit.reels) != 2 || edit.reels[0].backup.url != "" || edit.reels[1].backup != wanted ||
				len(refs) != 2 || refs[0].URL != "/storage/clip0.mp4" || refs[1].URL != "/storage/alternate.mp4" {
				return nil, errors.New("wrong primary backup or active inputs")
			}
			return map[string]any{"kind": "video", "url": "/storage/selected.mp4"}, nil
		}
		return nil, errors.New("unexpected renderer")
	}
	c := directorChoice{ref: "video1", take: 2, direction: "new direction"}
	if got := s.tryDirectorCandidate(ctx, &req.Graph, req.Bindings, base, c, Hooks{}, func(context.Context) bool { return true }); got == nil || got.Status != "done" || calls != 2 {
		t.Fatalf("unexpected trial %+v calls=%d", got, calls)
	}
	if base.Steps["video1"].Outputs[0].URL != "/storage/clip6.mp4" {
		t.Fatal("overwrote approved take")
	}
	s.tryDirectorCandidate(ctx, &req.Graph, req.Bindings, base, c, Hooks{}, func(context.Context) bool { return false })
	if calls != 2 {
		t.Fatal("ignored cancellation")
	}
	delete(base.Steps["plan1"].Result, "script")
	if b := primaryRetakeBackup(&req.Graph, base.Steps, c.ref)[c.ref]; b.url != "/storage/clip6.mp4" || b.script != "" {
		t.Fatal("lost silent picture or borrowed wrong script", b)
	}
	base.Steps["video1"].Result["url"] = "other"
	if b := primaryRetakeBackup(&req.Graph, base.Steps, c.ref); len(b) != 0 {
		t.Fatal("unrelated primary was reused", b)
	}
}

func evidenceMovie(url string, review videoanalysis.EditReview, edit *directorAutoEdit, speech string) *ItemResult {
	m := scoreMovie("original", review, alignmentReport{})
	m.Speech = speech
	st := &Step{Ref: "join", Tool: "concat_video", Status: "done", Outputs: []Value{{Kind: "video", URL: url}}, Result: map[string]any{
		"url": url, "viral_review": review, directorKey: directorReport{Selected: "original", Candidates: []directorScore{m}, AutoEdit: edit},
	}}
	return &ItemResult{Status: "needs_review", Steps: map[string]*Step{"join": st}, Final: st.Outputs}
}

func TestDirectorEvidenceRetakeSelection(t *testing.T) {
	previous := testDirectorReview(false)
	previous.Issues = []string{"speech_missing"}
	old := evidenceMovie("old", previous, &directorAutoEdit{Speech: "attention", Fault: 2}, "measured")
	for _, state := range []string{"verified", "repaired", "attention", "unavailable", "none"} {
		got := evidenceMovie("new", testDirectorReview(false), &directorAutoEdit{Speech: state, Repaired: state == "repaired"}, "changed")
		if preferDirectorCandidate(old, got, "join") != (state == "verified" || state == "repaired") {
			t.Fatalf("invalid speech choice %s", state)
		}
	}
	actions := func(a, b string) *directorAutoEdit {
		return &directorAutoEdit{Speech: "verified", Actions: []gestureCheck{{Action: "turn_left", Start: 7, End: 8, Status: a}, {Action: "hand_over_head", Start: 9, End: 10, Status: b}}}
	}
	r := testDirectorReview(false)
	r.Issues = []string{"action_missing"}
	old = evidenceMovie("old", r, actions("missing", "missing"), "measured")
	fixed := actions("match", "missing")
	if !preferDirectorCandidate(old, evidenceMovie("new", r, fixed, "preserved"), "join") {
		t.Fatal("one of two misses was fixed")
	}
	if preferDirectorCandidate(old, evidenceMovie("new", r, actions("missing", "missing"), "preserved"), "join") {
		t.Fatal("tie replaced original")
	}
	if preferDirectorCandidate(old, evidenceMovie("new", r, nil, "preserved"), "join") {
		t.Fatal("lost evidence")
	}
	for _, mutate := range []func(*videoanalysis.EditReview){
		func(v *videoanalysis.EditReview) { v.Seams[0].Jump = true },
		func(v *videoanalysis.EditReview) { v.Shots[0].BlankAt = new(float64) },
		func(v *videoanalysis.EditReview) { v.Metrics["structure"]-- },
	} {
		next := testDirectorReview(false)
		mutate(&next)
		if preferDirectorCandidate(old, evidenceMovie("new", next, fixed, "preserved"), "join") {
			t.Fatal("regression beat the original")
		}
	}
}

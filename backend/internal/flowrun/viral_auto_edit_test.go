package flowrun

import (
	"context"
	"strings"
	"testing"
)

func TestDirectorReelsStayWithOriginalPlan(t *testing.T) {
	g := normalSpeedGraph([]float64{6, 6}, false)
	g.node("join").Args[directorKey] = true
	old := &Step{Ref: "plan1", Tool: "analyze_video", Status: "done", Result: map[string]any{"script": "Only one original sentence."}}
	render := &Step{Ref: "video1", Tool: "generate_video", Status: "done", Outputs: []Value{{Kind: "video", URL: "/storage/old.mp4"}}}
	next := &Step{Ref: "plan1", Tool: "analyze_video", Status: "done", Result: map[string]any{"script": "A new plan."}, Args: map[string]any{"direction": "Spoken words (verbatim): exact."}}
	steps := []*Step{old, render, next}
	prior := directorBackups(&g, steps)
	if len(prior) != 1 || prior["video1"].script != old.Result["script"] {
		t.Fatal("old words paired with new performance")
	}
	ctx := context.WithValue(t.Context(), alignmentKey{}, viralEdit{director: true})
	ctx = context.WithValue(ctx, backupKey{}, prior)
	ctx = withDirectorReels(ctx, &g, map[string]*Step{"plan1": next}, map[string]takeContinuation{"video1": {previous: "video0"}})
	r := ctx.Value(alignmentKey{}).(viralEdit).reels
	if len(r) != 2 || r[0].script != "" || r[0].linked || !r[1].linked || !r[1].locked || r[1].backup != prior["video1"] || r[1].script != "A new plan." {
		t.Fatalf("bad timeline: %+v", r)
	}
	for _, tool := range []string{"generate_image", "talent_pack"} {
		if len(directorBackups(&g, append(steps, &Step{Tool: tool, Status: "done"}))) != 0 {
			t.Fatal("borrowed from earlier cast")
		}
	}
}

func TestDirectorRepeatedEndingMustBeRedundant(t *testing.T) {
	earlier := "Here are the new clips I picked up. See how they stay in place."
	for _, s := range []string{"Here are the new clips I picked up.", "See how they stay in place. Here are the new clips."} {
		if !redundantEnding(earlier, s) {
			t.Fatal(s)
		}
	}
	for _, s := range []string{"New clips.", "Here are the new clips I picked up for $9.", "Here are the new clips I picked up. They are not heavy.", "Here are the new clips I picked up. Waterproof too."} {
		if redundantEnding(earlier, s) {
			t.Fatalf("dropped distinct words: %s", s)
		}
	}
	if priorLandmark([]string{"at", "my", "hips"}, "knees") || !priorLandmark([]string{"falls", "to", "her", "knees"}, "knee") {
		t.Fatal("unrelated length claim")
	}
}

func TestDirectorSemanticComparisonRequiresPairedActions(t *testing.T) {
	a := []gestureCheck{{Start: 1, End: 2, Action: "turn_right", Status: "match"}, {Start: 3, End: 4, Action: "look_down", Status: "missing"}}
	b := append([]gestureCheck(nil), a...)
	b[1].Status = "match"
	if g, ok := gestureGain(a, b); !ok || g <= 0 {
		t.Fatal("missed real correction")
	}
	b[0].Status = "drift"
	if _, ok := gestureGain(a, b); ok {
		t.Fatal("lost verified turn")
	}
	if _, ok := seamGestureGain(a, b); ok {
		t.Fatal("jump repair lost verified turn")
	}
	b[0] = a[0]
	b[1].End += .2
	if _, ok := gestureGain(a, b); ok {
		t.Fatal("switched reference")
	}
	if _, ok := gestureGain(a, nil); ok {
		t.Fatal("missing evidence")
	}
	a[0].Action = "look_down"
	b = append([]gestureCheck(nil), a...)
	b[0].Status, b[1].Status = "missing", "match"
	if _, ok := seamGestureGain(a, b); !ok {
		t.Fatal("equal coverage failed at broken seam")
	}
}

func TestDirectorOpeningStopsAtFirstMovedLine(t *testing.T) {
	audio := []directorAudioRange{{Take: 1, At: 0, Until: 1}, {Take: 1, At: 1, Until: 2.5}, {Take: 1, At: 4, Until: 5}, {Take: 2, At: 5, Until: 6}}
	if openingFrames(audio, 30) != 75 {
		t.Fatal("resynthesized native opening")
	}
	audio[0].Backup = true
	if openingFrames(audio, 30) != 0 {
		t.Fatal("wrong sound source")
	}
}

func TestDirectorUncertainGestureDoesNotPass(t *testing.T) {
	m := &directorSelection{report: directorReport{Selected: "original", Candidates: []directorScore{{Method: "original"}}}}
	a := &directorAutoEdit{Actions: []gestureCheck{{Status: "unclear"}, {Status: "unclear"}, {Status: "drift"}}}
	recordActionIssues(m, a)
	if m.review.Status != "attention" || len(m.review.Issues) != 2 || len(m.report.Candidates[0].Issues) != 2 {
		t.Fatal("lost or duplicated defects")
	}
}

func TestDirectorCueWindowsUseOnlyLocalVisibleActions(t *testing.T) {
	events := []gestureEvent{
		{action: "turn_right", start: 1, end: 3},
		{action: "turn_left", start: 8, end: 12},
		{action: "unknown free text", start: 10, end: 12},
		{action: "look_down", start: 13, end: 18},
		{action: "approach", start: 19, end: 26},
	}
	s := directorMovementCues(events, 2, 4)
	if strings.Contains(s, "right") || strings.Contains(s, "free text") || !strings.Contains(s, "0.0–0.4s continue to turn the face toward screen left") || !strings.Contains(s, "0.6–1.6s lower the chin") || !strings.Contains(s, "1.8–2.0s bring the face") {
		t.Fatalf("incorrect window %s", s)
	}
	if directorMovementCues(events, 6, 9) != "" {
		t.Fatal("borrowed cues from an earlier take")
	}
}

func TestDirectorRespectsRenderedMiniMaxOverride(t *testing.T) {
	g := normalSpeedGraph([]float64{8}, false)
	g.node("join").Args[directorKey] = true
	ctx := context.WithValue(t.Context(), alignmentKey{}, viralEdit{director: true})
	done := map[string]*Step{"video0": {Tool: "generate_video", Args: map[string]any{"model": "sx-minimax-h3-v2"}}}
	edit := withDirectorReels(ctx, &g, done, nil).Value(alignmentKey{}).(viralEdit)
	if !edit.native {
		t.Fatal("MiniMax override should retain the original performance")
	}
}

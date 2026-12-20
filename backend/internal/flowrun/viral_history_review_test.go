package flowrun

import (
	"context"
	"testing"
)

func TestSavedReviewBoundToActualFilm(t *testing.T) {
	s := &Service{}
	for _, tc := range []string{"valid", "legacy", "different film", "wrong step", "edited", "custom shots", "lost source", "unrelated slot", "missing classification", "wrong app", "style"} {
		t.Run(tc, func(t *testing.T) {
			rr, inputs := autoEditFixture()
			inputs["product"] = []Value{{Kind: "image", URL: "/storage/product.png"}}
			controls := rr.meta["viral_video"].(map[string]any)["controls"].(map[string]any)
			plan := rr.graph.node("plan0")
			join := &Step{Ref: "join", Tool: "concat_video", Status: "done", Args: map[string]any{}, Result: map[string]any{"url": "film.mp4"}, Outputs: []Value{{Kind: "video", URL: "film.mp4"}}}
			done := map[string]*Step{"join": join, "plan0": {Tool: "analyze_video", Status: "done", Result: map[string]any{"product_garment": true}}}
			want, garment := false, false
			switch tc {
			case "valid":
				want, garment = true, true
			case "legacy":
				delete(plan.Args, "reference_intent")
				want, garment = true, true
			case "different film":
				join.Outputs[0].URL = "different.mp4"
			case "wrong step":
				join.Tool = "generate_video"
			case "edited":
				join.Args["viral_omit"] = []any{map[string]any{"start": 1, "end": 2}}
			case "custom shots":
				controls["customShots"] = true
			case "lost source":
				delete(inputs, "ref_video")
			case "unrelated slot":
				plan.Inputs[1].From = "slot:outfit"
				want = true
			case "missing classification":
				delete(done["plan0"].Result, "product_garment")
				want = true
			case "wrong app":
				rr.appID = "other"
			case "style":
				controls["styleOnly"] = true
			}
			e, ok := s.savedVideoEdit(t.Context(), rr, inputs, done, "film.mp4")
			if ok != want || garment != e.garment {
				t.Fatalf("edit %+v, ok %v", e, ok)
			}
		})
	}
}

func TestReviewNeverInvokesRetryOrLosesPaidOutput(t *testing.T) {
	r := Runner{}
	g := Graph{Nodes: []Node{{Ref: "join", Tool: "concat_video"}}, Outputs: map[string]string{"final": "node:join"}}
	for _, status := range []string{"attention", "unverified"} {
		prior := map[string]*Step{"join": {Tool: "concat_video", Status: "done", Outputs: []Value{{Kind: "video", URL: "film.mp4"}}, Result: map[string]any{"viral_review": map[string]any{"status": status}}}}
		res := r.RunItem(t.Context(), &g, nil, prior, nil, Hooks{Before: func(context.Context, *Node) error { t.Fatal("automatic rerun"); return nil }})
		if (res.Status == "needs_review") != (status == "attention") || len(res.Final) != 1 || res.Final[0].URL != "film.mp4" || res.Cost != 0 {
			t.Fatal(res)
		}
	}
}

func TestReviewClockKeepsManualTiming(t *testing.T) {
	rr, inputs := autoEditFixture()
	controls := rr.meta["viral_video"].(map[string]any)["controls"].(map[string]any)
	controls["customShots"] = true
	for _, length := range []float64{2, 4} {
		controls["shots"] = []any{map[string]any{"seconds": 1}, map[string]any{"seconds": length}}
		ctx := (&Service{}).withViralEdit(t.Context(), rr, inputs)
		edit := ctx.Value(alignmentKey{}).(viralEdit)
		if !edit.manual || edit.review != (length == 2) {
			t.Fatalf("unexpected edit %+v", edit)
		}
	}
}

func TestTakeJoinsFollowRenderedClock(t *testing.T) {
	// Rounding each 2.02s take separately would drop a frame by the
	// second join. The encoder rounds cumulative times instead.
	seams := takeJoins([]float64{2.02, 2.02, 3}, 24)
	if len(seams) != 2 || seams[0] != 2 || seams[1] != 97./24 {
		t.Fatalf("wrong delivery clock %v", seams)
	}
	rr, inputs := autoEditFixture()
	rr.graph = normalSpeedGraph([]float64{2.02, 2.02, 3}, false)
	join := &Step{Ref: "join", Tool: "concat_video", Status: "done", Result: map[string]any{"url": "film.mp4"}, Outputs: []Value{{Kind: "video", URL: "film.mp4"}},
		Args: map[string]any{"viral_durations": []float64{2.125, 2.875, 2.04}, "fps": 24}}
	review := func() viralEdit {
		e, ok := (&Service{}).savedVideoEdit(t.Context(), rr, inputs, map[string]*Step{"join": join}, "film.mp4")
		if !ok {
			t.Fatal("actual completed join was not reviewable")
		}
		return e
	}
	if e := review(); len(e.joins) != 2 || e.joins[0] != 2.125 || e.joins[1] != 5 {
		t.Fatalf("used proposed boundaries instead of actual step args: %+v", e)
	}
	delete(join.Args, "viral_durations")
	if e := review(); len(e.joins) != 0 {
		t.Fatalf("fabricated seams without effective args %+v", e)
	}
}

func TestShotRenderReviewUsesVerifiedR2VSource(t *testing.T) {
	if !CanJoinVideo() {
		t.Skip("FFmpeg unavailable")
	}
	for _, scenario := range []string{"packed R2V", "style", "I2V soundtrack", "wrong source", "missing input", "different clock", "wrong interval", "wrong mode"} {
		t.Run(scenario, func(t *testing.T) {
			rr, inputs := autoEditFixture()
			lengths := []float64{5.125, 6.875, 3.083}
			rr.graph = normalSpeedGraph(lengths, false)
			node := rr.graph.node("join")
			node.Args = map[string]any{"viral_shot_durations": lengths, "fps": 24, "audio_mode": "source"}
			node.Inputs = append(node.Inputs, Input{Arg: "audio_source", From: "slot:ref_video"})
			rr.meta["viral_stage"] = "shot_render"
			controls := map[string]any{"followSource": false}
			rr.meta["viral_video"] = map[string]any{"controls": controls, "supports_r2v": false}
			remake := map[string]any{"render_mode": "r2v", "shots": []map[string]float64{{"seconds": 1.833}, {"seconds": 2.25}, {"seconds": 1.042}, {"seconds": 6.875}, {"seconds": 3.083}}}
			rr.meta["viral_shot_remake"] = remake
			switch scenario {
			case "style":
				controls["styleOnly"] = true
			case "I2V soundtrack":
				for i := range rr.graph.Nodes {
					if rr.graph.Nodes[i].Tool == "generate_video" {
						rr.graph.Nodes[i].Inputs = []Input{{Arg: "first_frame", From: "slot:frame_1"}}
					}
				}
			case "wrong source":
				for i := range rr.graph.Nodes {
					if rr.graph.Nodes[i].Tool == "generate_video" {
						rr.graph.Nodes[i].Inputs[0].From = "slot:another"
					}
				}
			case "missing input":
				delete(inputs, "ref_video")
			case "different clock":
				remake["shots"] = []map[string]float64{{"seconds": 10}}
			case "wrong interval":
				rr.graph.node("video1").Args["reference_start"] = 6
			case "wrong mode":
				remake["render_mode"] = "i2v"
			}
			s := &Service{}
			join := &Step{Ref: "join", Tool: "concat_video", Status: "done", Args: node.Args, Result: map[string]any{"url": "film.mp4"}, Outputs: []Value{{Kind: "video", URL: "film.mp4"}}}
			e, ok := s.savedVideoEdit(t.Context(), rr, inputs, map[string]*Step{"join": join}, "film.mp4")
			if ok != (scenario == "packed R2V") {
				t.Fatalf("review eligibility %v", ok)
			}
			if ok && (!e.manual || !e.review || len(e.joins) != 2 || e.joins[0] != 5.125 || e.joins[1] != 12) {
				t.Fatalf("must retain packed takes and exact timings: %+v", e)
			}
		})
	}
}

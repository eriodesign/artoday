package flowrun

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"sync/atomic"
	"testing"
	"time"

	"creator-backend/internal/agent"
	"creator-backend/internal/billing"
	"creator-backend/internal/rustai"
)

func previewRequest() CreateRequest {
	g := normalSpeedGraph([]float64{6, 6}, false)
	g.Nodes[0] = Node{Ref: "look", Tool: "generate_image", Args: map[string]any{"count": 1, "reference_roles": "product", "prompt": "Wear this garment."},
		Inputs: []Input{{From: "slot:product", Arg: "reference_images", Multi: true}}}
	for _, ref := range []string{"plan0", "video0", "plan1", "video1"} {
		n := g.node(ref)
		n.Args["reference_roles"] = "product,look"
		n.Inputs[2].From = "node:look"
	}
	g.node("join").Args[previewFirst] = true
	return CreateRequest{AppID: "viral-video", Graph: g, Bindings: map[string][]Value{
		"product":   {{Kind: "image", URL: "/storage/dress.png"}},
		"ref_video": {{Kind: "video", URL: "/storage/source.mp4"}},
	}}
}

func TestViralPreviewSingleProductWithGeneratedLook(t *testing.T) {
	if !CanJoinVideo() {
		t.Skip("FFmpeg unavailable")
	}
	// The web form supplies only one photograph. The second image is a
	// dependency shared by both planners and both MiniMax renders.
	req := previewRequest()
	g := &req.Graph
	const model = "sx-minimax-h3-v2"
	catalog := []rustai.ModelInfo{{Code: model, Modality: "video", MaxRefs: 2, MaxReferenceVideos: 1, MaxReferenceVideoSeconds: 10}}
	g.node("join").Args["viral_durations"] = []float64{8, 6.567}
	for i, window := range [][2]float64{{0, 8}, {8, 14.567}} {
		for _, prefix := range []string{"plan", "video"} {
			n := g.node(prefix + strconv.Itoa(i))
			n.Args["reference_start"], n.Args["reference_end"] = window[0], window[1]
			if prefix == "video" {
				n.Args["model"], n.Args["duration"] = model, 8
			} else {
				n.Args["target_model"], n.Args["duration"] = model, "8"
			}
		}
	}
	if err := g.Validate(AllowedTool); err != nil {
		t.Fatal(err)
	}
	if err := req.checkViralPreview(1); err != nil {
		t.Fatal(err)
	}
	if err := g.checkVideoSources(catalog, nil); err != nil {
		t.Fatal(err)
	}
	video := g.node("video1")
	video.Inputs[2].From = "slot:product"
	if req.checkViralPreview(1) == nil || !errors.Is(g.checkVideoSources(catalog, nil), agent.ErrVideoSourceOrder) {
		t.Fatal("accepted the product wired twice instead of the generated look")
	}
}

func TestViralPreviewScope(t *testing.T) {
	req := previewRequest()
	if req.checkViralPreview(1) != nil || req.checkViralPreview(2) == nil {
		t.Fatal("expected a single preview item")
	}
	for name, mutate := range map[string]func(*CreateRequest){
		"work":            func(req *CreateRequest) { req.WorkID = 1 },
		"other app":       func(req *CreateRequest) { req.AppID = "other" },
		"one clip":        func(req *CreateRequest) { req.Graph.node("join").Inputs = req.Graph.node("join").Inputs[:1] },
		"no look":         func(req *CreateRequest) { req.Graph.node("plan1").Inputs[2].From = "slot:product" },
		"not garment":     func(req *CreateRequest) { req.Graph.node("video1").Args["reference_roles"] = "product,presenter" },
		"auto retry":      func(req *CreateRequest) { req.Graph.node("video0").Retry = &Retry{From: "video0"} },
		"forged approval": func(req *CreateRequest) { req.Graph.node("join").Args[approveFirst] = "yes" },
		"override approval": func(req *CreateRequest) {
			req.ItemOverrides = []map[string]map[string]any{{"join": {approveFirst: "yes"}}}
		},
		"override preview": func(req *CreateRequest) {
			req.ItemOverrides = []map[string]map[string]any{{"join": {previewFirst: false}}}
		},
	} {
		t.Run(name, func(t *testing.T) {
			req := previewRequest()
			mutate(&req)
			if req.checkViralPreview(1) == nil {
				t.Fatal("invalid preview accepted")
			}
		})
	}
}

func previewTool(_ context.Context, tool string, args map[string]any, refs []agent.Reference, _ func(string, int)) (map[string]any, error) {
	switch tool {
	case "generate_image":
		return map[string]any{"kind": "image", "images": []string{"/storage/look.png"}, "cost_usd": .02}, nil
	case "analyze_video":
		return map[string]any{"kind": "text", "product_garment": true, "look_matches_product": true, "video_prompt": "Wear this garment.", "cost_usd": .01}, nil
	case "generate_video":
		return map[string]any{"kind": "video", "url": fmt.Sprintf("/storage/clip%.0f.mp4", numArg(args["reference_start"])), "cost_usd": .1}, nil
	case "concat_video":
		if len(refs) != 2 || refs[0].URL != "/storage/clip0.mp4" || refs[1].URL != "/storage/clip6.mp4" {
			return nil, errors.New("wrong join order")
		}
		return map[string]any{"kind": "video", "url": "/storage/film.mp4"}, nil
	}
	return nil, errors.New("unexpected step")
}

func TestViralPreviewCoordinator(t *testing.T) {
	req := previewRequest()
	g := &req.Graph
	// If the join order differs from graph order the first source window wins.
	g.Nodes[2], g.Nodes[4] = g.Nodes[4], g.Nodes[2]
	r := Runner{Tool: previewTool}
	paused := r.RunItem(t.Context(), g, req.Bindings, nil, nil, Hooks{Before: func(_ context.Context, n *Node) error {
		if n.Ref == "video1" || n.Ref == "join" {
			t.Fatal("reserved or submitted a later take before confirmation")
		}
		return nil
	}})
	if paused.Status != "needs_review" || len(paused.Final) != 0 || len(paused.Steps) != 4 || paused.Steps["video0"] == nil {
		t.Fatalf("not paused after first clip: %+v", paused)
	}
	key := paused.QA["viral_preview"].(map[string]any)
	if key["ref"] != "video0" || key["join"] != "join" {
		t.Fatal(key)
	}
	restored := r.RunItem(t.Context(), g, req.Bindings, paused.Steps, nil, Hooks{Before: func(context.Context, *Node) error { t.Fatal("resumed without approval"); return nil }})
	if restored.Status != "needs_review" {
		t.Fatal(restored.Status)
	}
	approval := map[string]map[string]any{"join": {approveFirst: key["token"]}}
	done := r.RunItem(t.Context(), g, req.Bindings, paused.Steps, approval, Hooks{Before: func(_ context.Context, n *Node) error {
		if n.Ref != "video1" && n.Ref != "join" {
			t.Fatalf("recharged %s", n.Ref)
		}
		return nil
	}})
	if done.Status != "done" || len(done.Final) != 1 || done.Final[0].URL != "/storage/film.mp4" || done.QA != nil {
		t.Fatal(done)
	}
	for _, mutate := range []func(){
		func() { paused.Steps["video0"].Outputs[0].URL = "/storage/replacement.mp4" },
		func() { paused.Steps["video0"].Outputs[0].URL = "/storage/clip0.mp4"; delete(paused.Steps, "look") },
		func() { delete(paused.Steps, "video0") },
	} {
		mutate()
		bad := r.RunItem(t.Context(), g, req.Bindings, paused.Steps, approval, Hooks{Before: func(context.Context, *Node) error { t.Fatal("charged stale approval"); return nil }})
		if bad.Status != "failed" {
			t.Fatal(bad)
		}
	}
}

func TestViralPreviewStopOnFailures(t *testing.T) {
	req := previewRequest()
	for _, failure := range []string{"analysis", "first render", "missing output"} {
		t.Run(failure, func(t *testing.T) {
			r := Runner{Tool: func(ctx context.Context, tool string, args map[string]any, refs []agent.Reference, progress func(string, int)) (map[string]any, error) {
				if failure == "analysis" && tool == "analyze_video" && numArg(args["reference_start"]) != 0 {
					return nil, agent.ErrVideoLook
				}
				if tool == "generate_video" {
					if failure == "first render" {
						return nil, errors.New("provider offline")
					}
					if failure == "missing output" {
						return map[string]any{"kind": "video"}, nil
					}
				}
				return previewTool(ctx, tool, args, refs, progress)
			}}
			res := r.RunItem(t.Context(), &req.Graph, req.Bindings, nil, nil, Hooks{Before: func(_ context.Context, n *Node) error {
				if n.Ref == "join" || n.Ref == "video1" || failure == "analysis" && n.Tool == "generate_video" {
					t.Fatalf("unexpected call to %s", n.Ref)
				}
				return nil
			}})
			if res.Status != "failed" || res.QA != nil || len(res.Final) != 0 {
				t.Fatalf("failure offered for approval: %+v", res)
			}
		})
	}
}

func TestViralPreviewBillingAndConfirmation(t *testing.T) {
	if !CanJoinVideo() {
		t.Skip("FFmpeg unavailable")
	}
	ctx := t.Context()
	env, bill := creditsEnv(t, 5000)
	svc := env.svc
	svc.KeyFunc = func(context.Context, int64) string { return "offline" }
	svc.Runner.Tool = previewTool
	bill.Mode = billing.ModeEnforce
	req := previewRequest()
	req.Bindings["product"][0] = env.photo(0)
	clip := env.photo(1)
	clip.Kind = "video"
	req.Bindings["ref_video"][0] = clip
	req.DryRun = true
	_, estimate, err := svc.Create(ctx, env.uid, &req)
	if err != nil || !estimate.ViralPreviewFirst || estimate.Credits <= 0 {
		t.Fatalf("invalid preview quote %+v %v", estimate, err)
	}
	req.DryRun = false
	id, _, err := svc.Create(ctx, env.uid, &req)
	if err != nil || !svc.Wait(id, 10*time.Second) {
		t.Fatalf("run %d failed: %v", id, err)
	}
	var itemID int64
	var qa, final []byte
	var status string
	if err = env.db.QueryRow("SELECT id,status,qa_json,final_json FROM ai_flow_run_items WHERE run_id=?", id).Scan(&itemID, &status, &qa, &final); err != nil {
		t.Fatal(err)
	}
	var checkpoint struct {
		Preview struct{ Ref, Join, Token string } `json:"viral_preview"`
	}
	if status != "needs_review" || string(final) != "null" || json.Unmarshal(qa, &checkpoint) != nil || checkpoint.Preview.Token == "" {
		t.Fatalf("bad checkpoint %q %s %s", status, final, qa)
	}
	token := checkpoint.Preview.Token
	key := strconv.FormatInt(id, 10)
	before := bill.RefTotals(ctx, env.uid, "flow_run", []string{key})[key]
	if before.Reserved != estimate.Credits || before.Charged <= 0 || before.Charged != env.stepCredits(id) || before.Held != 0 || before.Refunded <= 0 {
		t.Fatalf("preview totals %+v", before)
	}
	body := RerunRequest{From: "join", Overrides: map[string]map[string]any{"join": {approveFirst: token}}}
	quote, err := svc.RerunWithEstimate(ctx, env.uid, id, 0, body, true)
	if err != nil || quote <= 0 || quote >= estimate.Credits {
		t.Fatalf("bad remaining quote %v of %v: %v", quote, estimate.Credits, err)
	}
	if _, err = svc.RerunWithEstimate(ctx, env.uid+1, id, 0, body, true); !errors.Is(err, ErrNotFound) {
		t.Fatal("accepted another user")
	}
	if _, err = svc.RerunWithEstimate(ctx, env.uid, id, 0, body, false); err == nil {
		t.Fatal("missing maximum credits")
	}
	if err = svc.Resume(ctx, env.uid, id, 0); err == nil {
		t.Fatal("resume bypassed checkpoint")
	}
	low := quote - 1
	for _, bad := range []RerunRequest{
		{},
		{From: "join", MaxCredits: &quote},
		{From: "join", Overrides: body.Overrides, MaxCredits: &low},
		{From: "video1", Overrides: body.Overrides, MaxCredits: &quote},
		{From: "join", Overrides: map[string]map[string]any{"join": {approveFirst: "old"}}, MaxCredits: &quote},
		{From: "join", Overrides: map[string]map[string]any{"join": {approveFirst: token}, "video1": {"model": "other"}}, MaxCredits: &quote},
		{From: "join", Overrides: map[string]map[string]any{"join": {approveFirst: token, "fps": 30}}, MaxCredits: &quote},
	} {
		if _, err = svc.RerunWithEstimate(ctx, env.uid, id, 0, bad, false); err == nil {
			t.Fatalf("accepted %+v", bad)
		}
	}
	if got := bill.RefTotals(ctx, env.uid, "flow_run", []string{key})[key]; got.Reserved != before.Reserved || got.Charged != before.Charged || got.Held != 0 {
		t.Fatalf("quote/rejection altered billing %+v", got)
	}
	body.MaxCredits = &quote
	// Confirmation must not need an extra connection while holding a row lock.
	env.db.SetMaxOpenConns(1)
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	// A refused reservation must roll back the claim, leaving the same
	// checkpoint available for a later confirmation without redoing clip 1.
	if _, err = env.db.Exec("UPDATE users SET credits_balance=0 WHERE id=?", env.uid); err != nil {
		t.Fatal(err)
	}
	if _, err = svc.RerunWithEstimate(ctx, env.uid, id, 0, body, false); err == nil {
		t.Fatal("confirmed without funds")
	}
	if _, err = env.db.Exec("UPDATE users SET credits_balance=? WHERE id=?", 5000-before.Charged, env.uid); err != nil {
		t.Fatal(err)
	}
	if retry, err := svc.RerunWithEstimate(ctx, env.uid, id, 0, body, true); err != nil || retry != quote {
		t.Fatalf("lost confirmation after insufficient funds: %v", err)
	}
	var accepted atomic.Int32
	results := make(chan error, 2)
	for range 2 {
		go func() {
			_, err := svc.RerunWithEstimate(ctx, env.uid, id, 0, body, false)
			if err == nil {
				accepted.Add(1)
			}
			results <- err
		}()
	}
	a, b := <-results, <-results
	if accepted.Load() != 1 || !svc.Wait(id, 10*time.Second) {
		t.Fatalf("expected one continuation: %v / %v", a, b)
	}
	if _, err = svc.RerunWithEstimate(ctx, env.uid, id, 0, body, false); err == nil {
		t.Fatal("replayed approval")
	}
	if run, rows := env.status(id); run != "done" || rows["done"] != 1 {
		t.Fatalf("bad completion %s %v", run, rows)
	}
	steps := svc.AllSteps(ctx, itemID)
	if len(steps) != 6 || steps[4].Ref != "video1" || steps[5].Ref != "join" {
		t.Fatal("paid prerequisites reran")
	}
	after := bill.RefTotals(ctx, env.uid, "flow_run", []string{key})[key]
	if after.Reserved != before.Reserved+quote || after.Held != 0 || after.Charged != env.stepCredits(id) || after.Refunded+after.Charged != after.Reserved {
		t.Fatalf("bad totals %+v", after)
	}
}

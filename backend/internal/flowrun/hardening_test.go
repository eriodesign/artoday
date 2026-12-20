package flowrun

import (
	"context"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestGraphValidateRejectsExcessiveRetryAndGate(t *testing.T) {
	base := func(retryMax, gateMax int) Graph {
		g := Graph{
			Version: 1,
			Nodes: []Node{
				{Ref: "n1", Tool: "generate_image", Args: map[string]any{"prompt": "hi"}},
				{Ref: "n2", Tool: "qa_check", Inputs: []Input{{Arg: "image", From: "node:n1"}}},
			},
			Outputs: map[string]string{"final": "node:n1"},
		}
		if retryMax > 0 {
			g.Nodes[1].Retry = &Retry{From: "n1", Max: retryMax}
		}
		if gateMax > 0 {
			g.Nodes[1].Gate = &Gate{Min: 0.7, RerunFrom: "n1", Max: gateMax}
		}
		return g
	}
	allow := func(tool string) bool { return allowedTools[tool] }
	g1 := base(MaxRetry, 0)
	if err := g1.Validate(allow); err != nil {
		t.Fatalf("Retry.Max=%d should be valid: %v", MaxRetry, err)
	}
	g2 := base(MaxRetry+1, 0)
	if err := g2.Validate(allow); err == nil {
		t.Fatalf("Retry.Max=%d must be rejected", MaxRetry+1)
	}
	g3 := base(0, MaxGate)
	if err := g3.Validate(allow); err != nil {
		t.Fatalf("Gate.Max=%d should be valid: %v", MaxGate, err)
	}
	g4 := base(0, MaxGate+1)
	if err := g4.Validate(allow); err == nil {
		t.Fatalf("Gate.Max=%d must be rejected", MaxGate+1)
	}
}

func TestToolCostParsesStringVideoDurationAndAllowsStoryboard(t *testing.T) {
	if !allowedTools["storyboard"] || !allowedTools["split_layers"] {
		t.Fatal("storyboard and split_layers must be in allowedTools")
	}
	c5, _ := toolCost(&Node{Tool: "generate_video", Args: map[string]any{"duration": "5"}})
	c10, _ := toolCost(&Node{Tool: "generate_video", Args: map[string]any{"duration": "10"}})
	if c10 <= c5 {
		t.Fatalf("expected 10s string video duration cost (%.4f) > 5s (%.4f)", c10, c5)
	}
	if cs, _ := toolCost(&Node{Tool: "storyboard", Args: map[string]any{"shots": "4"}}); cs <= 0 {
		t.Fatalf("expected positive storyboard cost, got %.4f", cs)
	}
}

func TestServiceHardeningRefsCancelResumeRerun(t *testing.T) {
	env := newEnv(t)
	ctx := context.Background()

	// 1. Reject literal SSRF / foreign private URLs in Node.Args and ItemOverrides.
	badGraph := Graph{
		Version: 1,
		Nodes: []Node{
			{Ref: "n1", Tool: "edit_image", Args: map[string]any{"image_url": "http://127.0.0.1/secret.png", "instruction": "x"}},
		},
		Outputs: map[string]string{"final": "node:n1"},
	}
	if _, _, err := env.svc.Create(ctx, env.uid, &CreateRequest{Graph: badGraph}); err == nil {
		t.Fatal("expected literal loopback URL in node.Args to be rejected")
	}
	badPrivate := Graph{
		Version: 1,
		Nodes: []Node{
			{Ref: "n1", Tool: "edit_image", Args: map[string]any{"reference_images": []any{"/storage/private/other.png"}, "instruction": "x"}},
		},
		Outputs: map[string]string{"final": "node:n1"},
	}
	if _, _, err := env.svc.Create(ctx, env.uid, &CreateRequest{Graph: badPrivate}); err == nil {
		t.Fatal("expected foreign /storage/private URL in node.Args to be rejected")
	}
	goodGraph := Graph{
		Version: 1,
		Slots:   []Slot{{Key: "photo", Kind: "image"}},
		Nodes: []Node{
			{Ref: "n1", Tool: "edit_image", Args: map[string]any{"mode": "edit", "instruction": "ok"}, Inputs: []Input{{Arg: "image", From: "slot:photo"}}},
		},
		Outputs: map[string]string{"final": "node:n1"},
	}
	if _, _, err := env.svc.Create(ctx, env.uid, &CreateRequest{
		Graph:         goodGraph,
		Bindings:      map[string][]Value{"photo": {env.photo(0)}},
		ItemOverrides: []map[string]map[string]any{{"n1": {"reference_image": "http://169.254.169.254/latest/meta-data"}}},
	}); err == nil {
		t.Fatal("expected SSRF URL in ItemOverrides to be rejected")
	}

	// 2. Completed run must not be overwritten by Cancel or accepted by Resume; RerunItem must validate overrides.
	var finishedCount int32
	env.svc.OnRunFinished = func(int64, string) { atomic.AddInt32(&finishedCount, 1) }
	id := env.create(1, 0)
	if !env.svc.Wait(id, 20*time.Second) {
		t.Fatal("run did not finish")
	}
	beforeWebhook := atomic.LoadInt32(&finishedCount)
	if err := env.svc.Cancel(ctx, env.uid, id); err != nil {
		t.Fatalf("cancel done run returned unexpected error: %v", err)
	}
	if runStatus, _ := env.status(id); runStatus != "done" {
		t.Fatalf("cancel must not overwrite done run, got status=%s", runStatus)
	}
	if atomic.LoadInt32(&finishedCount) != beforeWebhook {
		t.Fatal("cancel on done run must not re-fire OnRunFinished")
	}
	if err := env.svc.Resume(ctx, env.uid, id, 0); err == nil {
		t.Fatal("resume on done run must fail")
	}
	if err := env.svc.RerunItem(ctx, env.uid, id, 0, "n4", map[string]map[string]any{
		"n4": {"image_url": "http://127.0.0.1:8080/internal"},
	}); err == nil {
		t.Fatal("RerunItem must reject SSRF URL in overrides")
	}

	if _, err := env.svc.RerunWithEstimate(ctx, env.uid, id, 0, RerunRequest{From: "n4"}, true); err != nil {
		t.Fatal(err)
	}
	limit := -1.
	if _, err := env.svc.RerunWithEstimate(ctx, env.uid, id, 0, RerunRequest{From: "n4", MaxCredits: &limit}, false); err == nil {
		t.Fatal("accepted a higher quote")
	}
	if runStatus, _ := env.status(id); runStatus != "done" {
		t.Fatal("estimate or rejected quote queued a task")
	}

	// 3. Resume must accept failed runs and requeue failed items.
	_, err := env.db.ExecContext(ctx, `UPDATE ai_flow_runs SET status='failed', error='boom' WHERE id=?`, id)
	if err != nil {
		t.Fatal(err)
	}
	_, err = env.db.ExecContext(ctx, `UPDATE ai_flow_run_items SET status='failed', error='boom' WHERE run_id=?`, id)
	if err != nil {
		t.Fatal(err)
	}
	if err := env.svc.Resume(ctx, env.uid, id, 0); err != nil {
		t.Fatalf("resume failed run should succeed: %v", err)
	}
	if !env.svc.Wait(id, 20*time.Second) {
		t.Fatal("resumed failed run did not finish")
	}
	if runStatus, items := env.status(id); runStatus != "done" || items["done"] != 1 {
		t.Fatalf("expected resumed failed run to complete, got status=%s items=%v", runStatus, items)
	}

	// 4. RerunItem must reject while run is actively executing.
	env.slow = 300 * time.Millisecond
	activeID := env.create(1, 0)
	time.Sleep(150 * time.Millisecond)
	err = env.svc.RerunItem(ctx, env.uid, activeID, 0, "n4", nil)
	if err == nil || !strings.Contains(err.Error(), "运行中") {
		t.Fatalf("expected RerunItem on active run to be rejected, got: %v", err)
	}
	_ = env.svc.Cancel(ctx, env.uid, activeID)
	env.svc.Wait(activeID, 5*time.Second)
}

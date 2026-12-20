package flowrun

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"creator-backend/internal/agent"
)

// Hold both model calls open. Finish the second first, and check what a
// polling client can see before the first one returns.
func TestIndependentStepsPublishEarlyAndFinishInGraphOrder(t *testing.T) {
	env := newEnv(t)
	started := make(chan string, 2)
	gate := map[string]chan struct{}{"left": make(chan struct{}), "right": make(chan struct{})}
	env.svc.Runner.Tool = func(ctx context.Context, tool string, args map[string]any, refs []agent.Reference, progress func(string, int)) (map[string]any, error) {
		ref := args["prompt"].(string)
		if ref == "left" {
			progress("绘制", 41)
		}
		started <- ref
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-gate[ref]:
		}
		return map[string]any{"images": []string{"/storage/" + ref + ".png"}, "cost_usd": 0.01}, nil
	}
	g := Graph{Version: 1, Outputs: map[string]string{"final": "node:left,node:right"}}
	for _, ref := range []string{"left", "right"} {
		g.Nodes = append(g.Nodes, Node{Tool: "generate_image", Ref: ref, Args: map[string]any{"prompt": ref}})
	}
	ctx := context.Background()
	id, _, err := env.svc.Create(ctx, env.uid, &CreateRequest{AppID: "test", Graph: g, Title: "parallel", Bindings: map[string][]Value{}})
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		select {
		case <-started:
		case <-time.After(4 * time.Second):
			t.Fatal("independent calls did not start together")
		}
	}
	live := env.svc.Live(id)[0]
	if len(live) != 2 || live["left"].Attempt != 1 || live["left"].Pct != 41 || live["right"].Ref != "right" {
		t.Fatalf("lost concurrent progress %+v", live)
	}
	var itemID int64
	if err = env.db.QueryRow("SELECT id FROM ai_flow_run_items WHERE run_id=?", id).Scan(&itemID); err != nil {
		t.Fatal(err)
	}
	close(gate["right"])
	deadline := time.Now().Add(4 * time.Second)
	for len(env.svc.Live(id)[0]) != 1 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	steps := env.svc.Steps(ctx, itemID)
	if len(steps) != 1 || steps[0].Ref != "right" || len(live) != 2 || env.svc.Live(id)[0]["left"].Pct != 41 {
		t.Fatalf("no early result or live map mutated: %+v", steps)
	}
	close(gate["left"])
	if !env.svc.Wait(id, 5*time.Second) {
		t.Fatal("timeout")
	}
	var b []byte
	var values []Value
	if err = env.db.QueryRow("SELECT final_json FROM ai_flow_run_items WHERE run_id=?", id).Scan(&b); err != nil {
		t.Fatal(err)
	}
	if json.Unmarshal(b, &values) != nil || len(values) != 2 || values[0].URL != "/storage/left.png" || values[1].URL != "/storage/right.png" || len(env.svc.Live(id)) != 0 {
		t.Fatalf("wrong order or leaked progress %s", b)
	}
}

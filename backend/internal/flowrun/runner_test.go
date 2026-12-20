package flowrun

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"creator-backend/internal/agent"
)

func TestFillTemplateMatchesFrontend(t *testing.T) {
	cases := []struct {
		tpl   string
		texts []string
		want  string
	}{
		{"A {1} and {2}", []string{"x", "y"}, "A x and y"},
		{"A {1} and {3}", []string{"x"}, "A x and {3}"},
		{"tail", []string{"a", "b"}, "a\nb\ntail"},
		{"", []string{"a"}, "a"},
		{"  ", nil, ""},
		{"only", nil, "only"},
	}
	for _, c := range cases {
		if got := FillTemplate(c.tpl, c.texts); got != c.want {
			t.Errorf("FillTemplate(%q, %q) = %q, want %q", c.tpl, c.texts, got, c.want)
		}
	}
}

func allowAll(string) bool { return true }

// Test the full swap graph from hair isolation and masking through filling, erosion, compositing and review.
func swapGraph() *Graph {
	return &Graph{
		Version: 1,
		Slots:   []Slot{{Key: "photo", Kind: "image", List: true}, {Key: "talent", Kind: "image", List: true}},
		Fanout:  []string{"photo"},
		Nodes: []Node{
			{Ref: "n1", Tool: "edit_image", Args: map[string]any{"mode": "edit", "raw": true, "instruction": "keep only"}, Inputs: []Input{{Arg: "image", From: "slot:photo"}}},
			{Ref: "n2", Tool: "key_mask", Inputs: []Input{{Arg: "image", From: "node:n1"}}},
			{Ref: "n3", Tool: "place_on_screen", Inputs: []Input{{Arg: "image", From: "slot:photo"}, {Arg: "mask", From: "node:n2"}}},
			{Ref: "n0", Tool: "prompt_template", Args: map[string]any{"template": "a calm woman"}},
			{Ref: "n4", Tool: "edit_image", TextKey: "instruction", Args: map[string]any{"mode": "edit", "raw": true, "instruction": "new model ({1}) wearing this hair"},
				Inputs: []Input{{Arg: "image", From: "node:n3"}, {Arg: "reference_images", Multi: true, From: "slot:photo"},
					{Arg: "reference_images", Multi: true, From: "slot:talent", Role: "character"}, {Arg: "prompt_in", From: "node:n0"}}},
			{Ref: "n5", Tool: "mask_adjust", Inputs: []Input{{Arg: "image", From: "node:n2"}}},
			{Ref: "n6", Tool: "composite", Args: map[string]any{"size": "overlay"}, Retry: &Retry{From: "n4", Max: 1},
				Inputs: []Input{{Arg: "base", From: "node:n4"}, {Arg: "overlay", From: "slot:photo"}, {Arg: "mask", From: "node:n5"}}},
			{Ref: "q1", Tool: "qa_check", Gate: &Gate{RerunFrom: "n4", Max: 1}, Inputs: []Input{{Arg: "image", From: "node:n6"}}},
		},
		Outputs: map[string]string{"final": "node:n6", "qa": "node:q1"},
	}
}

type fakeTools struct {
	mu    sync.Mutex
	calls []string
	args  map[string][]map[string]any
	refs  map[string][]agent.Reference
	// fail returns an error for the nth call of a tool (1-based), qaPass controls qa results per call
	fail   map[string]int
	qaPass []bool
	n      map[string]int
	delay  time.Duration
}

func (f *fakeTools) run(ctx context.Context, tool string, args map[string]any, refs []agent.Reference, progress func(string, int)) (map[string]any, error) {
	f.mu.Lock()
	if f.n == nil {
		f.n, f.args, f.refs = map[string]int{}, map[string][]map[string]any{}, map[string][]agent.Reference{}
	}
	f.n[tool]++
	call := f.n[tool]
	f.calls = append(f.calls, tool)
	f.args[tool] = append(f.args[tool], args)
	f.refs[tool] = append(f.refs[tool], refs...)
	failAt := f.fail[tool]
	f.mu.Unlock()
	progress("working", 50)
	if f.delay > 0 {
		select {
		case <-time.After(f.delay):
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	if failAt == call {
		return nil, errors.New("对齐度 0.20 低于阈值")
	}
	if tool == "qa_check" {
		pass := true
		if call-1 < len(f.qaPass) {
			pass = f.qaPass[call-1]
		}
		return map[string]any{"kind": "qa", "pass": pass, "overall": 8.0, "cost_usd": 0.01}, nil
	}
	url := fmt.Sprintf("/storage/generated/%s_%d.png", tool, call)
	return map[string]any{"kind": "image", "images": []string{url}, "remote_urls": []string{""}, "sizes": [][2]int{{600, 800}}, "cost_usd": 0.045}, nil
}

func items(t *testing.T, g *Graph, photos int) []map[string][]Value {
	t.Helper()
	bind := map[string][]Value{"talent": {{Kind: "image", URL: "/storage/private/talents/7/front.png", TalentID: 7, View: "front"}}}
	for i := 0; i < photos; i++ {
		bind["photo"] = append(bind["photo"], Value{Kind: "image", URL: fmt.Sprintf("/storage/uploads/p%d.jpg", i), Width: 600, Height: 800})
	}
	its, err := g.Items(bind)
	if err != nil {
		t.Fatal(err)
	}
	return its
}

func TestValidate(t *testing.T) {
	g := swapGraph()
	if err := g.Validate(allowAll); err != nil {
		t.Fatalf("valid graph rejected: %v", err)
	}
	if err := g.Validate(func(tool string) bool { return tool != "qa_check" }); err == nil {
		t.Fatal("tool allow-list should be enforced")
	}
	cyc := swapGraph()
	cyc.Nodes[0].Inputs = append(cyc.Nodes[0].Inputs, Input{Arg: "mask", From: "node:n6"})
	if err := cyc.Validate(allowAll); err == nil || !strings.Contains(err.Error(), "循环") {
		t.Fatalf("cycle should be rejected, got %v", err)
	}
	bad := swapGraph()
	bad.Nodes[1].Inputs[0].From = "slot:nope"
	if err := bad.Validate(allowAll); err == nil {
		t.Fatal("unknown slot should be rejected")
	}
	retry := swapGraph()
	retry.Nodes[6].Retry.From = "q1"
	if err := retry.Validate(allowAll); err == nil {
		t.Fatal("retry must start from an ancestor")
	}
}

func TestItemsZipAndLimits(t *testing.T) {
	g := swapGraph()
	its := items(t, g, 3)
	if len(its) != 3 || its[2]["photo"][0].URL != "/storage/uploads/p2.jpg" || len(its[1]["talent"]) != 1 {
		t.Fatalf("items should zip photos and share the talent: %+v", its)
	}
	bind := map[string][]Value{"photo": make([]Value, MaxItems+1)}
	if _, err := g.Items(bind); err == nil {
		t.Fatal("more than MaxItems should be refused")
	}
}

func TestRunItemFullChain(t *testing.T) {
	g := swapGraph()
	f := &fakeTools{}
	r := &Runner{Tool: f.run, Limiter: NewLimiter(2, 1)}
	var progressed atomic.Int32
	res := r.RunItem(context.Background(), g, items(t, g, 1)[0], nil, nil, Hooks{Progress: func(Progress) { progressed.Add(1) }})
	if res.Status != "done" {
		t.Fatalf("status %s: %s", res.Status, res.Error)
	}
	if f.n["edit_image"] != 2 || f.n["composite"] != 1 || f.n["qa_check"] != 1 {
		t.Fatalf("unexpected calls: %v", f.calls)
	}
	fill := f.args["edit_image"][1]
	if fill["instruction"] != "new model (a calm woman) wearing this hair" {
		t.Fatalf("text template not filled: %v", fill["instruction"])
	}
	if refs, _ := fill["reference_images"].([]string); len(refs) != 2 {
		t.Fatalf("fill should get photo + talent refs: %v", fill["reference_images"])
	}
	var talentRef *agent.Reference
	for i, ref := range f.refs["edit_image"] {
		if ref.TalentID == 7 {
			talentRef = &f.refs["edit_image"][i]
		}
	}
	if talentRef == nil || talentRef.Role != "character" || talentRef.View != "front" {
		t.Fatalf("talent identity should travel with the reference: %+v", talentRef)
	}
	comp := f.args["composite"][0]
	if comp["base"] == comp["overlay"] || comp["size"] != "overlay" {
		t.Fatalf("composite args wrong: %v", comp)
	}
	if len(res.Final) != 1 || !strings.Contains(res.Final[0].URL, "composite") || res.QA["pass"] != true {
		t.Fatalf("final / qa outputs wrong: %+v %+v", res.Final, res.QA)
	}
	if res.Cost < 0.13 || progressed.Load() == 0 {
		t.Fatalf("cost %.3f progress %d", res.Cost, progressed.Load())
	}
}

func TestRunItemRetriesFromFillOnAlignmentFailure(t *testing.T) {
	g := swapGraph()
	f := &fakeTools{fail: map[string]int{"composite": 1}}
	res := (&Runner{Tool: f.run}).RunItem(context.Background(), g, items(t, g, 1)[0], nil, nil, Hooks{})
	if res.Status != "done" {
		t.Fatalf("status %s: %s", res.Status, res.Error)
	}
	// Retry only inpainting. Expect one isolation edit and two fills, with the original mask reused.
	if f.n["edit_image"] != 3 || f.n["key_mask"] != 1 || f.n["composite"] != 2 {
		t.Fatalf("retry should rerun only from the fill step: %v", f.n)
	}
	if res.Steps["n4"].Attempt != 2 {
		t.Fatalf("fill attempt = %d", res.Steps["n4"].Attempt)
	}
}

func TestRunItemGateFlagsReviewAfterRetry(t *testing.T) {
	g := swapGraph()
	f := &fakeTools{qaPass: []bool{false, false}}
	res := (&Runner{Tool: f.run}).RunItem(context.Background(), g, items(t, g, 1)[0], nil, nil, Hooks{})
	if res.Status != "needs_review" || f.n["qa_check"] != 2 || f.n["edit_image"] != 3 {
		t.Fatalf("gate should rerun once then flag review: %s %v", res.Status, f.n)
	}
	f2 := &fakeTools{qaPass: []bool{false, true}}
	res2 := (&Runner{Tool: f2.run}).RunItem(context.Background(), g, items(t, g, 1)[0], nil, nil, Hooks{})
	if res2.Status != "done" {
		t.Fatalf("gate pass on retry should finish: %s", res2.Status)
	}
}

func TestRunItemResumesFromPriorSteps(t *testing.T) {
	g := swapGraph()
	f := &fakeTools{}
	first := (&Runner{Tool: f.run}).RunItem(context.Background(), g, items(t, g, 1)[0], nil, nil, Hooks{})
	// Rerunning inpainting invalidates n4 and its descendants.
	prior := map[string]*Step{}
	for ref, s := range first.Steps {
		if !g.descendants("n4")[ref] {
			prior[ref] = s
		}
	}
	f2 := &fakeTools{}
	res := (&Runner{Tool: f2.run}).RunItem(context.Background(), g, items(t, g, 1)[0], prior, map[string]map[string]any{"n4": {"instruction": "override {1}"}}, Hooks{})
	if res.Status != "done" || f2.n["edit_image"] != 1 || f2.n["key_mask"] != 0 {
		t.Fatalf("resume should only run n4 and downstream: %s %v", res.Status, f2.n)
	}
	if f2.args["edit_image"][0]["instruction"] != "override a calm woman" {
		t.Fatalf("override not applied: %v", f2.args["edit_image"][0]["instruction"])
	}
}

func TestRunItemStopsOnHookAndCancel(t *testing.T) {
	g := swapGraph()
	f := &fakeTools{}
	calls := 0
	res := (&Runner{Tool: f.run}).RunItem(context.Background(), g, items(t, g, 1)[0], nil, nil, Hooks{Before: func(ctx context.Context, n *Node) error {
		calls++
		if n.Ref == "n4" {
			return &ErrStop{Status: "budget", Reason: "超出预算"}
		}
		return nil
	}})
	if res.Status != "budget" || f.n["edit_image"] != 1 {
		t.Fatalf("budget stop: %s %v", res.Status, f.n)
	}
	ctx, cancel := context.WithCancel(context.Background())
	f2 := &fakeTools{delay: 200 * time.Millisecond}
	go func() { time.Sleep(50 * time.Millisecond); cancel() }()
	res2 := (&Runner{Tool: f2.run}).RunItem(ctx, g, items(t, g, 1)[0], nil, nil, Hooks{})
	if res2.Status != "cancelled" {
		t.Fatalf("cancel: %s %s", res2.Status, res2.Error)
	}
}

func TestPromptTemplateErrors(t *testing.T) {
	g := &Graph{Version: 1, Nodes: []Node{{Ref: "t", Tool: "prompt_template", Args: map[string]any{"template": "A {2}"}}}}
	res := (&Runner{Tool: (&fakeTools{}).run}).RunItem(context.Background(), g, nil, nil, nil, Hooks{})
	if res.Status != "failed" || !strings.Contains(res.Error, "{2}") {
		t.Fatalf("unfilled placeholder should fail: %s %s", res.Status, res.Error)
	}
}

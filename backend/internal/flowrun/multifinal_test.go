package flowrun

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/png"
	"strings"
	"testing"

	"creator-backend/internal/agent"
	"creator-backend/internal/config"
	"creator-backend/internal/rustai"
	"creator-backend/internal/storage"
)

func TestSliceAndPlanOnlyPricing(t *testing.T) {
	if !AllowedTool("slice_image") {
		t.Fatal("slice_image should be allowed in server flows")
	}
	if usd, _ := toolCost(&Node{Tool: "slice_image", Args: map[string]any{"mode": "auto"}}); usd != 0 {
		t.Fatalf("slice_image must be free, got %.3f", usd)
	}
	for _, tool := range []string{"detail_page", "compose_document"} {
		usd, sec := toolCost(&Node{Tool: tool, Args: map[string]any{"plan_only": true, "screens": 8.0, "count": 12.0}})
		if usd != 0.01 || sec != 15 {
			t.Errorf("%s plan_only should cost one planning call: $%.3f %.0fs", tool, usd, sec)
		}
	}
}

// Collect parallel node outputs in the order specified by outputs.final.
// Use demo mode without a database or paid calls.
func TestRunItemMultiNodeFinal(t *testing.T) {
	store := storage.New(t.TempDir(), 20<<20)
	eng := &agent.Engine{Cfg: &config.Config{AIProvider: "mock"}, Storage: store, RustAI: rustai.NewClient("", "")}
	cut := image.NewNRGBA(image.Rect(0, 0, 160, 320))
	for y := 40; y < 280; y++ {
		for x := 40; x < 120; x++ {
			cut.SetNRGBA(x, y, color.NRGBA{R: 30, G: 140, B: 200, A: 255})
		}
	}
	var buf bytes.Buffer
	_ = png.Encode(&buf, cut)
	sf, err := store.SaveBytes(buf.Bytes(), "png", "image/png", "product.png", "uploads")
	if err != nil {
		t.Fatal(err)
	}
	g := &Graph{
		Version: 1,
		Slots:   []Slot{{Key: "product", Kind: "image"}},
		Nodes: []Node{
			{Ref: "m1", Tool: "fit_canvas", Args: map[string]any{"width": 800.0, "height": 800.0},
				Inputs: []Input{{Arg: "image", From: "slot:product"}}},
			{Ref: "m2", Tool: "slice_image", Args: map[string]any{"count": 2.0},
				Inputs: []Input{{Arg: "image", From: "slot:product"}}},
			{Ref: "m3", Tool: "fit_canvas", Args: map[string]any{"width": 1000.0, "height": 1000.0, "background": "#F1F1EF"},
				Inputs: []Input{{Arg: "image", From: "slot:product"}}},
		},
		Outputs: map[string]string{"final": "node:m3, node:m2,node:m1"},
	}
	if err := g.Validate(AllowedTool); err != nil {
		t.Fatal(err)
	}
	tool := func(ctx context.Context, tool string, args map[string]any, refs []agent.Reference, progress func(string, int)) (map[string]any, error) {
		return eng.RunHeadless(ctx, 1, "", &agent.StreamRequest{References: refs}, tool, args, progress)
	}
	in := map[string][]Value{"product": {{Kind: "image", URL: sf.URL, Width: 160, Height: 320}}}
	res := (&Runner{Tool: tool, Limiter: NewLimiter(2, 1)}).RunItem(context.Background(), g, in, nil, nil, Hooks{})
	if res.Status != "done" {
		t.Fatalf("status %s: %s", res.Status, res.Error)
	}
	// Expect m3 (1000 square), two m2 tiles (160 square) and m1 (800 square), in that order.
	if len(res.Final) != 4 {
		t.Fatalf("final should combine all listed nodes: %+v", res.Final)
	}
	wantW := []int{1000, 160, 160, 800}
	for i, w := range wantW {
		if res.Final[i].Width != w || res.Final[i].URL == "" {
			t.Fatalf("final[%d] = %+v, want width %d", i, res.Final[i], w)
		}
	}
	if res.Final[1].URL != res.Steps["m2"].Outputs[0].URL || res.Final[3].URL != res.Steps["m1"].Outputs[0].URL {
		t.Fatal("final must reuse the steps' outputs in order")
	}

	// Keep the single-node form compatible.
	g.Outputs = map[string]string{"final": "node:m1"}
	res = (&Runner{Tool: tool, Limiter: NewLimiter(2, 1)}).RunItem(context.Background(), g, in, nil, nil, Hooks{})
	if len(res.Final) != 1 || res.Final[0].Width != 800 {
		t.Fatalf("single final: %+v", res.Final)
	}
}

func TestValidateOutputs(t *testing.T) {
	base := func(out map[string]string) *Graph {
		return &Graph{Version: 1, Slots: []Slot{{Key: "p", Kind: "image"}}, Nodes: []Node{
			{Ref: "a", Tool: "fit_canvas", Inputs: []Input{{Arg: "image", From: "slot:p"}}},
			{Ref: "b", Tool: "fit_canvas", Inputs: []Input{{Arg: "image", From: "slot:p"}}},
		}, Outputs: out}
	}
	if err := base(map[string]string{"final": "node:a,node:b", "qa": "node:b", "spec": "node:a"}).Validate(AllowedTool); err != nil {
		t.Fatalf("valid outputs rejected: %v", err)
	}
	for _, out := range []map[string]string{
		{"final": "node:a,node:zz"},
		{"final": "slot:p"},
		{"qa": "node:a,node:b"},
	} {
		if err := base(out).Validate(AllowedTool); err == nil || !strings.Contains(err.Error(), "流程输出") {
			t.Errorf("outputs %v should be rejected, got %v", out, err)
		}
	}
}

package flowrun

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/png"
	"math"
	"testing"

	"creator-backend/internal/agent"
	"creator-backend/internal/config"
	"creator-backend/internal/rustai"
	"creator-backend/internal/storage"
)

func TestEcommerceToolsAllowedAndPriced(t *testing.T) {
	for _, tool := range []string{"detail_page", "stitch_images", "fit_canvas"} {
		if !AllowedTool(tool) {
			t.Errorf("%s should be allowed in server flows", tool)
		}
	}
	usd, sec := toolCost(&Node{Tool: "detail_page", Args: map[string]any{"screens": 6.0}})
	if math.Abs(usd-(0.01+6*0.045)) > 1e-9 || sec != 12+2*85 {
		t.Fatalf("detail_page 6 screens: $%.3f %.0fs", usd, sec)
	}
	if usd, _ := toolCost(&Node{Tool: "detail_page", Args: map[string]any{}}); math.Abs(usd-(0.01+5*0.045)) > 1e-9 {
		t.Fatalf("detail_page default 5 screens: $%.3f", usd)
	}
	if usd, _ := toolCost(&Node{Tool: "detail_page", Args: map[string]any{"screens": 50.0}}); math.Abs(usd-(0.01+8*0.045)) > 1e-9 {
		t.Fatalf("detail_page screens clamp to 8: $%.3f", usd)
	}
	for _, tool := range []string{"stitch_images", "fit_canvas"} {
		if usd, _ := toolCost(&Node{Tool: tool}); usd != 0 {
			t.Errorf("%s must be free, got %.3f", tool, usd)
		}
	}
}

// Stitch the demo panels in order and produce a white-background shot from the same product offline.
func TestRunItemDetailPageChainInDemoMode(t *testing.T) {
	store := storage.New(t.TempDir(), 20<<20)
	eng := &agent.Engine{Cfg: &config.Config{AIProvider: "mock"}, Storage: store, RustAI: rustai.NewClient("", "")}
	cut := image.NewNRGBA(image.Rect(0, 0, 160, 160))
	for y := 30; y < 130; y++ {
		for x := 50; x < 110; x++ {
			cut.SetNRGBA(x, y, color.NRGBA{R: 200, G: 120, B: 20, A: 255})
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
			{Ref: "d", Tool: "detail_page", Args: map[string]any{"prompt": "保温杯，316 不锈钢", "screens": 3.0, "platform": "amazon"},
				Inputs: []Input{{Arg: "reference_images", Multi: true, From: "slot:product", Role: "product"}}},
			{Ref: "s", Tool: "stitch_images", Args: map[string]any{"gap": 20.0, "background": "#F1F1EF"},
				Inputs: []Input{{Arg: "images", Multi: true, From: "node:d", Pick: "images"}}},
			{Ref: "f", Tool: "fit_canvas", Args: map[string]any{"width": 1000.0, "height": 1000.0, "fill": 85.0, "align": "bottom"},
				Inputs: []Input{{Arg: "image", From: "slot:product"}}},
		},
		Outputs: map[string]string{"final": "node:s"},
	}
	if err := g.Validate(AllowedTool); err != nil {
		t.Fatal(err)
	}
	if est := EstimateGraph(g, 1, 1); math.Abs(est.PerItemUSD-(0.01+3*0.045)) > 1e-4 {
		t.Fatalf("estimate %.4f", est.PerItemUSD)
	}
	tool := func(ctx context.Context, tool string, args map[string]any, refs []agent.Reference, progress func(string, int)) (map[string]any, error) {
		return eng.RunHeadless(ctx, 1, "", &agent.StreamRequest{References: refs}, tool, args, progress)
	}
	in := map[string][]Value{"product": {{Kind: "image", URL: sf.URL, Width: 160, Height: 160}}}
	res := (&Runner{Tool: tool, Limiter: NewLimiter(2, 1)}).RunItem(context.Background(), g, in, nil, nil, Hooks{})
	if res.Status != "done" {
		t.Fatalf("status %s: %s", res.Status, res.Error)
	}
	d := res.Steps["d"]
	if len(d.Outputs) != 3 || d.Text == "" || d.Result["language"] != "English" {
		t.Fatalf("detail page step: outputs=%d text=%q lang=%v", len(d.Outputs), d.Text, d.Result["language"])
	}
	// Amazon defaults to English. Stack three 768×1024 demo panels with two 20 px gaps.
	if len(res.Final) != 1 || res.Final[0].Width != 768 || res.Final[0].Height != 3*1024+2*20 {
		t.Fatalf("stitched final: %+v", res.Final)
	}
	f := res.Steps["f"]
	if len(f.Outputs) != 1 || f.Outputs[0].Width != 1000 || f.Outputs[0].Height != 1000 || f.Cost != 0 {
		t.Fatalf("fit step: %+v", f.Outputs)
	}
}

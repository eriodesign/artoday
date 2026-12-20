package flowrun

import (
	"context"
	"math"
	"testing"

	"creator-backend/internal/agent"
	"creator-backend/internal/config"
	"creator-backend/internal/rustai"
	"creator-backend/internal/storage"
)

func TestComposeDocumentAllowedAndPriced(t *testing.T) {
	if !AllowedTool("compose_document") {
		t.Fatal("compose_document should be allowed in server flows")
	}
	for _, c := range []struct {
		args map[string]any
		usd  float64
		sec  float64
	}{
		{map[string]any{}, 0.01 + 6*0.045, 15 + 2*85},                            // Slides default to six pages.
		{map[string]any{"count": 50.0}, 0.01 + 12*0.045, 15 + 4*85},              // Maximum of 12
		{map[string]any{"format": "doc"}, 0.01 + 5*0.045, 15 + 2*85},             // Documents default to five sections.
		{map[string]any{"format": "doc", "count": 1.0}, 0.01 + 3*0.045, 15 + 85}, // Minimum of three
		{map[string]any{"count": 8.0, "with_images": false}, 0.01, 15},           // Outline only
	} {
		usd, sec := toolCost(&Node{Tool: "compose_document", Args: c.args})
		if math.Abs(usd-c.usd) > 1e-9 || sec != c.sec {
			t.Errorf("%v: $%.3f %.0fs, want $%.3f %.0fs", c.args, usd, sec, c.usd, c.sec)
		}
	}
}

// Feed the prompt from a text input and expose the illustrations and outline as separate outputs in an offline run.
func TestRunItemComposeDocumentInDemoMode(t *testing.T) {
	store := storage.New(t.TempDir(), 20<<20)
	eng := &agent.Engine{Cfg: &config.Config{AIProvider: "mock"}, Storage: store, RustAI: rustai.NewClient("", "")}
	g := &Graph{
		Version: 1,
		Slots:   []Slot{{Key: "brief", Kind: "text"}},
		Nodes: []Node{
			{Ref: "d", Tool: "compose_document", Args: map[string]any{"prompt": "主题：{1}", "count": 5.0},
				Inputs: []Input{{Arg: "texts", From: "slot:brief"}}},
		},
		Outputs: map[string]string{"final": "node:d"},
	}
	if err := g.Validate(AllowedTool); err != nil {
		t.Fatal(err)
	}
	tool := func(ctx context.Context, tool string, args map[string]any, refs []agent.Reference, progress func(string, int)) (map[string]any, error) {
		return eng.RunHeadless(ctx, 1, "", &agent.StreamRequest{References: refs}, tool, args, progress)
	}
	in := map[string][]Value{"brief": {{Kind: "text", Text: "假发品牌年度复盘"}}}
	res := (&Runner{Tool: tool, Limiter: NewLimiter(2, 1)}).RunItem(context.Background(), g, in, nil, nil, Hooks{})
	if res.Status != "done" {
		t.Fatalf("status %s: %s", res.Status, res.Error)
	}
	d := res.Steps["d"]
	// The five-page demo needs three images for the cover and the two illustrated layouts.
	if d.Args["prompt"] != "主题：假发品牌年度复盘" || len(d.Outputs) != 3 || d.Text == "" || d.Result["kind"] != "document" || d.Cost != 0 {
		t.Fatalf("step: prompt=%v outputs=%d text=%q kind=%v cost=%v", d.Args["prompt"], len(d.Outputs), d.Text, d.Result["kind"], d.Cost)
	}
	if d.Outputs[0].Width != 1024 || d.Outputs[0].Height != 576 || len(res.Final) != 3 {
		t.Fatalf("outputs: %+v final=%d", d.Outputs, len(res.Final))
	}
}

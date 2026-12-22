package flowrun

import (
	"fmt"
	"slices"
	"strings"
	"testing"
)

func detailWorkflow(stage string) CreateRequest {
	fields := map[string]any{"mainTitle": "Sample", "imageCount": 3.0, "resolution": "2K", "aspectRatio": "3:4", "styleId": "minimalist", "referenceRoles": []any{"layout"}}
	q := CreateRequest{AppID: "market:product_detail", Meta: map[string]any{"stage": stage, "workflow": "product_detail", "input": fields},
		Bindings: map[string][]Value{"primary_1": {{Kind: "image", URL: "/storage/p.png"}}, "reference_1": {{Kind: "image", URL: "/storage/r.png"}}}}
	refs := []string{"research", "direction", "plan"}
	for i, r := range refs {
		args := map[string]any{"market_app": "product_detail", "market_refs": []any{"primary", "layout"}, "question": "first", "market_stage": []string{"detail_research", "detail_direction", stage}[i], "screen_count": 3.0}
		links := []Input{{Arg: "image", From: "slot:primary_1"}, {Arg: "reference_images", From: "slot:reference_1", Multi: true}}
		if i > 0 {
			args["question"] = "前文：{1}\n用户要求：{1}"
			links = append(links, Input{Arg: "prompt_in", From: "node:" + refs[i-1], Pick: "text"})
		}
		if i == 2 {
			args["detail_review"] = true
			args["detail_shots"] = []any{"", "", ""}
		}
		q.Graph.Nodes = append(q.Graph.Nodes, Node{Ref: r, Tool: "analyze_image", TextKey: "question", Args: args, Inputs: links})
	}
	q.Graph.Outputs = map[string]string{"final": "node:plan"}
	if stage == "review" {
		return q
	}
	var out []string
	for i := 1; i <= 3; i++ {
		name := fmt.Sprintf("screen%d", i)
		args := map[string]any{"market_app": "product_detail", "market_refs": []any{"primary", "layout"}, "market_screen": float64(i), "prompt": "{1}\n【本次生成要求】\nrender"}
		links := []Input{{Arg: "reference_images", From: "slot:primary_1", Multi: true}, {Arg: "reference_images", From: "slot:reference_1", Multi: true}, {Arg: "prompt_in", From: "node:plan", Pick: "text"}}
		q.Graph.Nodes = append(q.Graph.Nodes, Node{Ref: name, Tool: "generate_image", TextKey: "prompt", Args: args, Inputs: links})
		out = append(out, "node:"+name)
	}
	q.Graph.Outputs["final"] = strings.Join(out, ",")
	return q
}

func TestProductDetailPasses(t *testing.T) {
	for _, stage := range []string{"review", "image"} {
		req := detailWorkflow(stage)
		if err := validateMarket(&req); err != nil {
			t.Fatal(err)
		}
		for i, from := range []string{"research", "direction"} {
			args, refs, _, err := buildArgs(&req.Graph.Nodes[i+1], req.Bindings, map[string]*Step{from: {Text: "prior $& {2}"}}, nil)
			if err != nil || len(refs) != 2 || args["question"] != "前文：prior $& {2}\n用户要求：{1}" {
				t.Fatalf("bad handoff %d: %v %v", i, args, err)
			}
		}
		// Previously saved one-pass graphs must still run and be quotable.
		req.Graph.Nodes = req.Graph.Nodes[2:]
		req.Graph.Nodes[0].Inputs = req.Graph.Nodes[0].Inputs[:2]
		delete(req.Graph.Nodes[0].Args, "detail_review")
		delete(req.Graph.Nodes[0].Args, "detail_shots")
		if err := validateMarket(&req); err != nil {
			t.Fatal(err)
		}
	}
}

func TestProductDetailRejectsMismatchedPasses(t *testing.T) {
	for name, change := range map[string]func(*CreateRequest){
		"unrequested duplicate": func(q *CreateRequest) { q.Graph.Nodes[2].Args["detail_shots"] = []any{"same", "same", ""} },
		"missing shot":          func(q *CreateRequest) { q.Graph.Nodes[2].Args["detail_shots"] = []any{"", ""} },
		"role":                  func(q *CreateRequest) { q.Graph.Nodes[1].Args["market_refs"] = []any{"primary", "lighting"} },
		"source":                func(q *CreateRequest) { q.Graph.Nodes[2].Inputs[0].From = "slot:reference_1" },
		"draft":                 func(q *CreateRequest) { q.Graph.Nodes[2].Inputs[2].From = "node:research" },
		"first":                 func(q *CreateRequest) { q.Graph.Nodes[1].Inputs = nil },
		"missing template":      func(q *CreateRequest) { q.Graph.Nodes[2].Args["question"] = "ignored" },
		"draft leak":            func(q *CreateRequest) { q.Graph.Nodes[3].Inputs[2].From = "node:direction" },
		"missing prompt":        func(q *CreateRequest) { q.Graph.Nodes[3].Args["prompt"] = "hidden" },
		"count":                 func(q *CreateRequest) { q.Graph.Nodes[1].Args["screen_count"] = 9.0 },
		"stage":                 func(q *CreateRequest) { q.Graph.Nodes[1].Args["market_stage"] = "image" },
		"double charge":         func(q *CreateRequest) { q.Graph.Nodes = append(q.Graph.Nodes, q.Graph.Nodes[0]) },
		"hidden retry":          func(q *CreateRequest) { q.Graph.Nodes[2].Retry = &Retry{From: "research", Max: 3} },
		"confirmation":          func(q *CreateRequest) { q.Meta["input"].(map[string]any)["confirmed"] = []any{"accepted"} },
		"final":                 func(q *CreateRequest) { q.Graph.Outputs["final"] = "node:plan" },
		"reordered output":      func(q *CreateRequest) { q.Graph.Nodes[3], q.Graph.Nodes[4] = q.Graph.Nodes[4], q.Graph.Nodes[3] },
		"render during review":  func(q *CreateRequest) { q.Meta["stage"] = "review"; q.Graph.Nodes[2].Args["market_stage"] = "review" },
	} {
		t.Run(name, func(t *testing.T) {
			q := detailWorkflow("image")
			change(&q)
			if validateMarket(&q) == nil {
				t.Fatal("accepted invalid graph")
			}
		})
	}
}

func TestDetailWordmarkAndTypeSpecimen(t *testing.T) {
	q := detailWorkflow("image")
	f := q.Meta["input"].(map[string]any)
	f["referenceRoles"] = []any{"typography", "wordmark"}
	q.Bindings["reference_2"] = []Value{{Kind: "image", URL: "/storage/brand.png"}}
	brand := Input{Arg: "reference_images", From: "slot:reference_2", Multi: true}
	for i := range q.Graph.Nodes {
		n := &q.Graph.Nodes[i]
		if i < 3 {
			n.Args["market_refs"] = []any{"primary", "typography", "wordmark"}
			n.Inputs = slices.Insert(n.Inputs, 2, brand)
		} else {
			n.Args["market_refs"] = []any{"primary", "wordmark"}
			n.Inputs[1] = brand
		}
	}
	if err := validateMarket(&q); err != nil {
		t.Fatal(err)
	}
	q.Graph.Nodes[3].Inputs[1].From = "slot:reference_1"
	if validateMarket(&q) == nil {
		t.Fatal("accepted type sample relabelled as artwork")
	}
	sizes := map[string]int{"primary": 1, "reference": 2}
	proof := q.Graph.Nodes[4]
	proof.Inputs = proof.Inputs[:2:2]
	if !validDetailProofSources([]Node{proof}, f, sizes, "first") {
		t.Fatal("rejected approved brand")
	}
	proof.Inputs = append(proof.Inputs, Input{Arg: "reference_images", From: "slot:anchor_1", Multi: true})
	proof.Args["market_refs"] = []any{"primary", "wordmark", "anchor"}
	if !validDetailProofSources([]Node{proof}, f, sizes, "rest") {
		t.Fatal("rejected proof anchor")
	}
	proof.Inputs[1].From = "slot:reference_1"
	if validDetailProofSources([]Node{proof}, f, sizes, "rest") {
		t.Fatal("allowed a specimen to replace the brand after approval")
	}
}

package flowrun

import (
	"context"
	"fmt"
	"testing"

	"creator-backend/internal/agent"
)

func TestMarketPromoPlacementOrder(t *testing.T) {
	f := map[string]any{"imageCount": 2.0, "aspectRatio": "auto", "resolution": "2K", "promoStage": "image",
		"multiPlacement": true, "placements": []any{"live", "store"}, "subTitle": "柔软亲肤"}
	req := CreateRequest{AppID: "market:promo_banner", Meta: map[string]any{"stage": "image", "workflow": "promo_banner", "input": f},
		Bindings: map[string][]Value{"primary_1": {{Kind: "image", URL: "/storage/coat.jpg"}}}}
	for i, ratio := range []string{"9:16", "2:1"} {
		req.Graph.Nodes = append(req.Graph.Nodes, Node{Ref: fmt.Sprintf("screen%d", i+1), Tool: "generate_image",
			Args:   map[string]any{"prompt": "商品广告", "aspect_ratio": ratio, "count": 1.0},
			Inputs: []Input{{Arg: "reference_images", From: "slot:primary_1", Multi: true}}})
	}
	if err := validateMarket(&req); err != nil {
		t.Fatal(err)
	}
	for _, keys := range [][]any{{"store", "live"}, {"live"}, {"live", "other"}, {"live", "live"}} {
		f["placements"] = keys
		if validateMarket(&req) == nil {
			t.Errorf("accepted mismatched placements %v", keys)
		}
	}
	f["placements"] = []any{"live", "store"}
	req.Graph.Nodes[1].Args["market_placement"] = "live"
	if validateMarket(&req) == nil {
		t.Fatal("accepted a stale placement argument")
	}
	req.Graph.Nodes[1].Args["market_placement"] = "store"
	req.Graph.Nodes[1].Args["aspect_ratio"] = "9:16"
	if validateMarket(&req) == nil {
		t.Fatal("accepted a vertical store banner")
	}
	f["multiPlacement"] = false
	if err := validateMarket(&req); err != nil {
		t.Fatalf("uniform ratio: %v", err)
	}
}

func TestMarketAnalysisUsesDeclaredStages(t *testing.T) {
	f := map[string]any{"imageCount": 1.0, "aspectRatio": "auto", "resolution": "2K", "promoStage": "selling_point"}
	req := CreateRequest{AppID: "market:promo_banner", Meta: map[string]any{"stage": "selling_point", "workflow": "promo_banner", "input": f},
		Bindings: map[string][]Value{"primary_1": {{Kind: "image", URL: "/storage/coat.jpg"}}},
		Graph:    Graph{Nodes: []Node{{Tool: "analyze_image"}}}}
	if err := validateMarket(&req); err != nil {
		t.Fatal(err)
	}
	req.Meta["stage"] = "analysis"
	f["mainTitle"] = "coat"
	if validateMarket(&req) == nil {
		t.Fatal("accepted mismatched stages")
	}
	req.Meta["stage"], f["promoStage"] = "product_analysis", "product_analysis"
	if validateMarket(&req) == nil {
		t.Fatal("accepted the stage of a different app")
	}
}

func TestMarketOutfitReferenceOrder(t *testing.T) {
	f := map[string]any{"imageCount": 1.0, "aspectRatio": "auto", "resolution": "2K", "editPreset": "outfit",
		"singleEditSubMode": "normal", "singleBatchAction": "custom", "singlePromptMode": "unified"}
	req := CreateRequest{AppID: "market:single", Meta: map[string]any{"stage": "image", "workflow": "single", "input": f},
		Bindings: map[string][]Value{
			"primary_1": {{Kind: "image", URL: "/storage/person.jpg"}},
			"aux_1":     {{Kind: "image", URL: "/storage/top.jpg"}},
			"aux_2":     {{Kind: "image", URL: "/storage/pants.jpg"}},
		}}
	req.Graph.Nodes = []Node{{Tool: "edit_image", Args: map[string]any{"instruction": "保留原姿势"}, Inputs: []Input{
		{Arg: "image", From: "slot:primary_1"},
		{Arg: "reference_images", From: "slot:aux_1", Multi: true},
		{Arg: "reference_images", From: "slot:aux_2", Multi: true},
	}}}
	if err := validateMarket(&req); err != nil {
		t.Fatal(err)
	}
	args := req.Graph.Nodes[0].Args
	f["modelId"], args["model"] = "sx-muse-image", "sx-muse-image"
	f["resolution"], args["resolution"] = "auto", "auto"
	if err := validateMarket(&req); err != nil {
		t.Fatal(err)
	}
	delete(f, "modelId")
	delete(args, "model")
	if validateMarket(&req) == nil {
		t.Fatal("accepted auto size without a compatible model")
	}
	f["resolution"] = "2K"
	delete(args, "resolution")
	args["mode"], args["raw"], args["market_app"] = "edit", true, "single"
	args["market_framing"], f["outfitFraming"] = "full", "upper"
	if validateMarket(&req) == nil {
		t.Fatal("accepted mismatched framing")
	}
	f["outfitFraming"] = "full"
	args["market_top_keep"], f["outfitTopKeep"] = 30.0, 30.0
	args["market_bottom_keep"], f["outfitBottomKeep"] = 73.0, 73.0
	if err := validateMarket(&req); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []any{nil, 12.5, 9.0, 101.0, 61.0} {
		args["market_top_keep"] = bad
		if validateMarket(&req) == nil {
			t.Fatalf("accepted invalid or inconsistent crop %v", bad)
		}
	}
	args["market_top_keep"] = 30.0
	inputs := req.Graph.Nodes[0].Inputs
	for _, index := range []int{0, 1} {
		inputs[index], inputs[2] = inputs[2], inputs[index]
		if validateMarket(&req) == nil {
			t.Fatal("accepted swapped outfit inputs")
		}
		inputs[index], inputs[2] = inputs[2], inputs[index]
	}
	delete(req.Bindings, "aux_2")
	if validateMarket(&req) == nil {
		t.Fatal("accepted a missing garment")
	}
}

func TestMarketValidation(t *testing.T) {
	f := map[string]any{"imageCount": 9.0, "aspectRatio": "3:4", "resolution": "2K", "mainTitle": "新品", "styleId": "minimalist"}
	req := CreateRequest{AppID: "market:product_detail", Meta: map[string]any{"stage": "image", "workflow": "product_detail", "input": f},
		Bindings: map[string][]Value{"primary_1": {{Kind: "image", URL: "/storage/test.png"}}}}
	for range 9 {
		req.Graph.Nodes = append(req.Graph.Nodes, Node{Tool: "generate_image", Args: map[string]any{"prompt": "封面", "count": 1.0}})
	}
	if err := validateMarket(&req); err != nil {
		t.Fatal(err)
	}
	for k, v := range map[string]any{"imageCount": 14.0, "styleId": "unknown", "mainTitle": "   ", "aspectRatio": "0:1", "resolution": "8K"} {
		old := f[k]
		f[k] = v
		if validateMarket(&req) == nil {
			t.Errorf("accepted %s=%v", k, v)
		}
		f[k] = old
	}
	req.Meta["stage"] = "review"
	if validateMarket(&req) == nil {
		t.Error("cannot generate images during copy review")
	}
	req.Meta["stage"] = "image"
	req.Graph.Nodes[0].Args["count"] = 2.0
	if validateMarket(&req) == nil {
		t.Error("unexpected duplicate screen")
	}
}

func TestMarketTextAndReview(t *testing.T) {
	f := map[string]any{"imageCount": 1.0, "aspectRatio": "1:1", "resolution": "2K", "targetPlatform": "taobao", "productMainMode": "auto", "productMainScreenPlanMode": "auto"}
	req := CreateRequest{AppID: "market:product_main", Meta: map[string]any{"stage": "review", "workflow": "product_main", "input": f}, Bindings: map[string][]Value{"primary_1": {{Kind: "image", URL: "/storage/test.png"}}}, Graph: Graph{Nodes: []Node{{Tool: "analyze_image"}}}}
	if err := validateMarket(&req); err != nil {
		t.Fatal(err)
	}
	f["cloneMode"] = "specified"
	if err := validateMarket(&req); err != nil {
		t.Fatalf("an unrelated copy mode changed the active app: %v", err)
	}
	f["productMainMode"] = "specified"
	if validateMarket(&req) == nil {
		t.Error("missing specified copy")
	}
}

func TestGarmentVisualRejectsMiswiredForm(t *testing.T) {
	f := map[string]any{"imageCount": 3.0, "aspectRatio": "3:4", "resolution": "2K", "modelSource": "upload", "garmentVisualClothingRefCount": 1.0, "garmentVisualModelRefCount": 1.0}
	req := CreateRequest{AppID: "market:garment_visual", Meta: map[string]any{"workflow": "garment_visual", "stage": "image", "input": f},
		Bindings: map[string][]Value{"primary_1": {{Kind: "image", URL: "/storage/coat.jpg"}}, "model_1": {{Kind: "image", URL: "/storage/portrait.jpg"}}}}
	for i, ref := range []string{"plan", "screen1", "screen2", "screen3"} {
		n := Node{Ref: ref, Tool: "generate_image", Args: map[string]any{"market_variant": "model_reference", "prompt": "拍摄", "market_screen": float64(i)}, Inputs: []Input{
			{Arg: "reference_images", From: "slot:primary_1", Multi: true},
			{Arg: "reference_images", From: "slot:model_1", Multi: true},
		}}
		roles := []any{"primary", "model"}
		if i == 0 {
			n.Tool = "analyze_image"
			n.Inputs[0] = Input{Arg: "image", From: "slot:primary_1"}
		}
		if i > 1 {
			roles = append(roles, "anchor")
			n.Inputs = append(n.Inputs, Input{Arg: "reference_images", Multi: true, From: "node:screen1"})
		}
		if i > 0 {
			n.Inputs = append(n.Inputs, Input{Arg: "prompt_in", From: "node:plan", Pick: "text"})
		}
		n.Args["market_refs"] = roles
		req.Graph.Nodes = append(req.Graph.Nodes, n)
	}
	if err := validateMarket(&req); err != nil {
		t.Fatal(err)
	}
	second := &req.Graph.Nodes[2]
	quote := rowQuoteNode(second, req.Bindings, nil)
	if len(quote.Args["reference_images"].([]string)) != 3 || second.Args["reference_images"] != nil {
		t.Fatal("anchor omitted from quote or quote mutated graph")
	}
	for i, wrong := range []string{"slot:model_1", "slot:primary_1", "node:screen3"} {
		old := second.Inputs[i].From
		second.Inputs[i].From = wrong
		if validateMarket(&req) == nil {
			t.Errorf("accepted incorrect source %s", wrong)
		}
		second.Inputs[i].From = old
	}
	f["modelSource"] = "generate"
	if validateMarket(&req) == nil {
		t.Error("accepted hidden model")
	}
	f["modelSource"] = "upload"
	f["garmentVisualModelRefCount"] = 2.0
	if validateMarket(&req) == nil {
		t.Error("accepted missing portrait")
	}
}

func TestMarketPerImageEdits(t *testing.T) {
	for id, spec := range marketSpecs {
		mode := spec.EditMode
		if mode == "" {
			continue
		}
		t.Run(id, func(t *testing.T) {
			f := map[string]any{"aspectRatio": "auto", "resolution": "4K", "imageCount": 2.0}
			fields := map[string]any{}
			instruction := "保留主体"
			for name, options := range spec.Enums {
				f[name], fields[name] = options[0], options[0]
			}
			if id == "label_retype" {
				f["sourceCopy"], fields["sourceCopy"] = "SOL", "SOL"
				f["replacementCopy"], fields["replacementCopy"] = "SUN", "SUN"
				instruction += "\n原文字：\"SOL\"\n替换为：\"SUN\""
			}
			if id == "material_study" {
				f["region"], fields["region"] = "椅面", "椅面"
				f["tint"], fields["tint"] = "#00Bbaa", "#00Bbaa"
				instruction += "\n目标部位：椅面\n参考色：#00Bbaa"
			}
			if id == "product_recolor" {
				f["targetColor"], fields["targetColor"] = "#94aB72", "#94aB72"
				instruction += "目标颜色：#94aB72"
			}
			req := CreateRequest{AppID: "market:" + id, Meta: map[string]any{"stage": "image", "workflow": id, "input": f}, Bindings: map[string][]Value{}}
			for _, i := range []string{"1", "2"} {
				key := "primary_" + i
				req.Bindings[key] = []Value{{Kind: "image", URL: "/storage/" + i + ".png"}}
				req.Graph.Nodes = append(req.Graph.Nodes, Node{Ref: "screen" + i, Tool: "edit_image",
					Args:   map[string]any{"mode": mode, "model": "", "instruction": instruction, "market_fields": fields, "count": 1.0, "raw": false, "market_app": id, "resolution": "4K", "market_refs": []any{"primary"}},
					Inputs: []Input{{Arg: "image", From: "slot:" + key}}})
			}
			if err := validateMarket(&req); err != nil {
				t.Fatal(err)
			}
			for _, ratio := range spec.Ratios {
				if ratio == "auto" {
					continue
				}
				f["aspectRatio"] = ratio
				for _, node := range req.Graph.Nodes {
					node.Args["aspect_ratio"] = ratio
				}
				if err := validateMarket(&req); err != nil {
					t.Fatal(ratio, err)
				}
				delete(req.Graph.Nodes[0].Args, "aspect_ratio")
				if validateMarket(&req) == nil {
					t.Fatal("accepted missing ratio")
				}
			}
			f["aspectRatio"] = "auto"
			for _, node := range req.Graph.Nodes {
				delete(node.Args, "aspect_ratio")
			}
			req.Graph.Version = 1
			req.Graph.Slots = []Slot{{Key: "primary_1", Kind: "image"}, {Key: "primary_2", Kind: "image"}}
			req.Graph.Outputs = map[string]string{"final": "node:screen1,node:screen2"}
			svc := &Service{KeyFunc: func(context.Context, int64) string { return "" }}
			ctx := context.Background()
			for _, dry := range []bool{true, false} {
				req.DryRun = dry
				if _, _, err := svc.Create(ctx, 1, &req); err != agent.ErrAppEngineUnavailable {
					t.Fatalf("missing platform key should stop quote and submission, dry=%v, got %v", dry, err)
				}
			}
			if _, err := svc.callTool(ctx, "edit_image", req.Graph.Nodes[0].Args, nil, nil); err != agent.ErrAppEngineUnavailable {
				t.Fatalf("queued edit with unavailable key was not blocked: %v", err)
			}
			svc.KeyFunc = func(context.Context, int64) string { return "configured" }
			if err := svc.checkAppEngine(ctx, 1, &req.Graph); err != nil {
				t.Fatal(err)
			}
			single := Graph{Nodes: req.Graph.Nodes[:1]}
			unit := EstimateGraph(&single, 1, 1).TotalUSD
			if total := EstimateGraph(&req.Graph, 1, 1).TotalUSD; unit <= 0 || total != 2*unit {
				t.Fatalf("expected one edit charge per source, got %v for one and %v for two", unit, total)
			}
			node := &req.Graph.Nodes[1]
			if id == "label_retype" || id == "material_study" {
				node.Args["instruction"] = "随意修改"
				if validateMarket(&req) == nil {
					t.Fatal("accepted stale instruction")
				}
				node.Args["instruction"] = instruction
				key, bad := "replacementCopy", "SOL"
				if id == "material_study" {
					key, bad = "tint", "#xyz987"
				}
				old := f[key]
				f[key], fields[key] = bad, bad
				if validateMarket(&req) == nil {
					t.Fatal("accepted invalid copy or color")
				}
				f[key], fields[key] = old, old
			}
			if mode == "edit" {
				for key := range spec.Enums {
					fields[key] = "not-the-submitted-value"
					if validateMarket(&req) == nil {
						t.Errorf("accepted node option differing from form: %s", key)
					}
					fields[key] = f[key]
				}
			}
			if id == "product_recolor" {
				for _, bad := range []any{"#FFF", "#xyz123", "red", nil, "#123456"} {
					f["targetColor"] = bad
					if validateMarket(&req) == nil {
						t.Errorf("accepted invalid or inconsistent color %v", bad)
					}
				}
				f["targetColor"] = "#94aB72"
				node.Args["instruction"] = "随意改色"
				if validateMarket(&req) == nil {
					t.Error("accepted missing color in instruction")
				}
				node.Args["instruction"] = instruction
			}
			for key, bad := range map[string]any{"mode": "inpaint", "reference_images": []any{"other"}, "market_app": "single", "raw": true, "resolution": "1K", "aspect_ratio": "1:1", "count": 2.0, "market_refs": []any{"model"}, "instruction": " "} {
				old, exists := node.Args[key]
				node.Args[key] = bad
				if validateMarket(&req) == nil {
					t.Errorf("accepted %s=%v", key, bad)
				}
				if exists {
					node.Args[key] = old
				} else {
					delete(node.Args, key)
				}
			}
			for key := range spec.Enums {
				old := f[key]
				f[key] = "unknown"
				if validateMarket(&req) == nil {
					t.Errorf("accepted unknown option %s", key)
				}
				f[key] = old
			}
			node.Inputs[0].From = "slot:primary_1"
			if validateMarket(&req) == nil {
				t.Error("accepted cross-wired batch")
			}
			node.Inputs[0].From = "slot:primary_2"
			delete(req.Bindings, "primary_2")
			if validateMarket(&req) == nil {
				t.Error("accepted missing source")
			}
		})
	}
}

func TestReviewedGarmentPhases(t *testing.T) {
	f := map[string]any{"imageCount": 3.0, "aspectRatio": "3:4", "resolution": "2K", "modelSource": "upload", "garmentVisualModelRefCount": 1.0, "garmentVisualClothingRefCount": 1.0, "referenceRoles": []any{"pose"}}
	req := CreateRequest{AppID: "market:garment_visual", Meta: map[string]any{"workflow": "garment_visual", "stage": "review", "input": f}, Bindings: map[string][]Value{}}
	for _, key := range []string{"primary_1", "model_1", "reference_1"} {
		req.Bindings[key] = []Value{{Kind: "image", URL: "/storage/" + key + ".jpg"}}
	}
	node := func(i int) Node {
		n := Node{Ref: fmt.Sprintf("screen%d", i), Tool: "generate_image", Args: map[string]any{"market_variant": "model_reference", "prompt": "逐屏已确认", "market_screen": float64(i)}}
		keys := []string{"primary_1", "model_1", "reference_1"}
		roles := []any{"primary", "model", "pose"}
		if i > 1 {
			keys = append(keys, "anchor_1")
			roles = append(roles, "anchor")
		}
		for _, k := range keys {
			n.Inputs = append(n.Inputs, Input{From: "slot:" + k, Arg: "reference_images", Multi: true})
		}
		if i == 0 {
			n.Tool = "analyze_image"
			n.Ref = "plan"
			n.Inputs[0].Arg = "image"
			n.Inputs[0].Multi = false
		}
		n.Args["market_refs"] = roles
		return n
	}
	req.Graph.Nodes = []Node{node(0)}
	if err := validateMarket(&req); err != nil {
		t.Fatal(err)
	}
	req.Meta["stage"] = "image"
	req.Meta["phase"] = "first"
	f["confirmed"] = []any{"a", "b", "c"}
	req.Graph.Nodes = []Node{node(1)}
	if err := validateMarket(&req); err != nil {
		t.Fatal(err)
	}
	req.Meta["phase"] = "rest"
	req.Graph.Nodes = []Node{node(2), node(3)}
	if validateMarket(&req) == nil {
		t.Fatal("missing anchor accepted")
	}
	req.Bindings["anchor_1"] = []Value{{Kind: "image", URL: "/storage/proof.jpg"}}
	if err := validateMarket(&req); err != nil {
		t.Fatal(err)
	}
	req.Graph.Nodes[0].Inputs[1].From = "slot:primary_1"
	if validateMarket(&req) == nil {
		t.Fatal("wrong identity accepted")
	}
	// A product-only screen starts at #2 in the rest phase, but it neither
	// needs nor accepts a model, pose or portrait from the proof.
	f["shots"] = []any{nil, map[string]any{"kind": "白底主图"}, nil}
	white := node(2)
	white.Args["market_variant"] = "default"
	white.Args["market_shot"] = "product_only"
	white.Args["market_refs"] = []any{"primary"}
	white.Inputs = white.Inputs[:1]
	req.Graph.Nodes = []Node{white, node(3)}
	if err := validateMarket(&req); err != nil {
		t.Fatal(err)
	}
	req.Graph.Nodes[0].Ref = "screen1"
	if validateMarket(&req) == nil {
		t.Fatal("re-numbered product shot accepted")
	}
	req.Graph.Nodes[0] = white
	req.Graph.Nodes[0].Inputs[0].From = "slot:model_1"
	if validateMarket(&req) == nil {
		t.Fatal("portrait in product-only shot accepted")
	}
}

func TestMarketOnePersonManyOutfits(t *testing.T) {
	f := map[string]any{"imageCount": 2.0, "aspectRatio": "3:4", "resolution": "2K", "editPreset": "outfit", "outfitMode": "compare", "outfitFraming": "full", "outfitScene": "studio", "singleEditSubMode": "normal", "singleBatchAction": "custom", "singlePromptMode": "unified"}
	req := CreateRequest{AppID: "market:single", Meta: map[string]any{"stage": "image", "workflow": "single", "input": f},
		Bindings: map[string][]Value{
			"primary_1": {{Kind: "image", URL: "/storage/person.jpg"}},
			"aux_1":     {{Kind: "image", URL: "/storage/suit.jpg"}},
			"aux_2":     {{Kind: "image", URL: "/storage/skirt.jpg"}},
		}}
	for i, ref := range []string{"screen1", "screen2"} {
		req.Graph.Nodes = append(req.Graph.Nodes, Node{Tool: "edit_image", Ref: ref, Args: map[string]any{"instruction": "试穿", "mode": "edit", "raw": true, "market_app": "single", "market_refs": []any{"primary", "aux"}, "market_framing": "full", "market_scene": "studio", "count": 1.0}, Inputs: []Input{
			{Arg: "image", From: "slot:primary_1"},
			{Arg: "reference_images", From: []string{"slot:aux_1", "slot:aux_2"}[i], Multi: true},
		}})
	}
	req.Graph.Outputs = map[string]string{"final": "node:screen1,node:screen2"}
	if err := validateMarket(&req); err != nil {
		t.Fatal(err)
	}
	fail := func(reason string) {
		t.Helper()
		if validateMarket(&req) == nil {
			t.Fatal("accepted " + reason)
		}
	}
	second := &req.Graph.Nodes[1]
	second.Inputs[1].From = "slot:aux_1"
	fail("wrong garment")
	second.Inputs[1].From = "slot:aux_2"
	second.Args["market_top_keep"] = 30.0
	fail("mixing two outfits")
	delete(second.Args, "market_top_keep")
	second.Args["market_scene"] = "street"
	fail("different scene")
	second.Args["market_scene"] = "studio"
	f["outfitFraming"] = "original"
	fail("scene overrides original")
	f["outfitFraming"] = "full"
	f["singleEditSubMode"] = "batch"
	fail("ambiguous batch")
	f["singleEditSubMode"] = "normal"
	req.Bindings["aux_2"][0].URL = "/storage/suit.jpg"
	fail("duplicate clothes")
	req.Bindings["aux_2"][0].URL = "/storage/skirt.jpg"
	req.Graph.Outputs["final"] = "node:screen2,node:screen1"
	fail("wrong output order")
}

func TestMarketCloneLayoutAndReferenceOrder(t *testing.T) {
	f := map[string]any{"imageCount": 2.0, "aspectRatio": "21:9", "resolution": "2K", "cloneMode": "amazon",
		"referenceStyle": "保留风格，替换主体", "outputLanguage": "日语", "autoStitchLongImage": true}
	req := CreateRequest{AppID: "market:clone_detail", Meta: map[string]any{"stage": "image", "workflow": "clone_detail", "input": f},
		Bindings: map[string][]Value{
			"primary_1": {{Kind: "image", URL: "/storage/item.jpg"}},
			"primary_2": {{Kind: "image", URL: "/storage/detail.jpg"}},
			"aux_1":     {{Kind: "image", URL: "/storage/first.jpg"}},
			"aux_2":     {{Kind: "image", URL: "/storage/second.jpg"}},
		}}
	for i := 1; i <= 2; i++ {
		req.Graph.Nodes = append(req.Graph.Nodes, Node{Ref: fmt.Sprintf("screen%d", i), Tool: "generate_image",
			Args: map[string]any{"prompt": "Amazon A+", "market_app": "clone_detail", "market_refs": []any{"aux", "primary", "primary"}},
			Inputs: []Input{
				{Arg: "reference_images", From: fmt.Sprintf("slot:aux_%d", i), Multi: true},
				{Arg: "reference_images", From: "slot:primary_1", Multi: true},
				{Arg: "reference_images", From: "slot:primary_2", Multi: true},
			}})
	}
	req.Graph.Nodes = append(req.Graph.Nodes, Node{Ref: "long", Tool: "stitch_images", Inputs: []Input{
		{Arg: "images", From: "node:screen1", Multi: true}, {Arg: "images", From: "node:screen2", Multi: true},
	}})
	if err := validateMarket(&req); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []struct {
		node, input int
		from        string
	}{{1, 0, "slot:aux_1"}, {1, 1, "slot:primary_2"}, {0, 0, "slot:primary_1"}, {2, 0, "node:screen2"}} {
		link := &req.Graph.Nodes[bad.node].Inputs[bad.input]
		good := link.From
		link.From = bad.from
		if validateMarket(&req) == nil {
			t.Errorf("accepted incorrect input %+v", bad)
		}
		link.From = good
	}
	req.Graph.Nodes[0].Args["market_refs"] = []any{"primary", "aux", "primary"}
	if validateMarket(&req) == nil {
		t.Fatal("accepted swapped layout and product roles")
	}
}

func TestMarketRejectsCrossedLayoutsAndHiddenPeople(t *testing.T) {
	ref := func(key string) Input { return Input{From: "slot:" + key, Arg: "reference_images", Multi: true} }
	planner := Input{From: "node:plan", Arg: "prompt_in"}
	sizes := map[string]int{"primary": 2, "reference": 2, "variant0": 1, "variant1": 1}
	poster := Node{Ref: "screen1", Tool: "generate_image", Args: map[string]any{
		"market_app": "product_poster", "market_layout": "reference", "market_refs": []any{"primary", "primary", "reference", "reference"},
	}, Inputs: []Input{ref("primary_1"), ref("primary_2"), ref("reference_1"), ref("reference_2")}}
	if !validLayoutShot(&poster, "product_poster", nil, sizes, 0) {
		t.Fatal("valid poster rejected")
	}
	poster.Inputs[2], poster.Inputs[3] = poster.Inputs[3], poster.Inputs[2]
	if validLayoutShot(&poster, "product_poster", nil, sizes, 0) {
		t.Fatal("secondary color reference took over the layout")
	}
	sku := Node{Ref: "screen3", Tool: "generate_image", Args: map[string]any{
		"market_app": "sku", "market_screen": 3.0, "market_layout": "anchor", "market_refs": []any{"anchor", "variant"},
	}, Inputs: []Input{{From: "node:screen1", Arg: "reference_images", Multi: true}, ref("variant1_1"), planner}}
	f := map[string]any{"skuBaseMode": "new", "skuKeepLayout": true}
	if !validLayoutShot(&sku, "sku", f, sizes, 2) {
		t.Fatal("valid SKU rejected")
	}
	sku.Inputs[1] = ref("variant0_1")
	if validLayoutShot(&sku, "sku", f, sizes, 2) {
		t.Fatal("same role but wrong variant accepted")
	}
	sku.Inputs[1] = ref("variant1_1")
	f["skuKeepLayout"] = false
	if validLayoutShot(&sku, "sku", f, sizes, 2) {
		t.Fatal("inactive master retained")
	}
	f = map[string]any{"productMainBindingEnabled": true, "referenceRoles": []any{"pose", "lighting"},
		"productMainSlotBindings": []any{nil, map[string]any{"primary": 2.0, "model": -1.0}}}
	item := Node{Args: map[string]any{"market_shot": "no_model", "market_refs": []any{"primary", "lighting"}}, Inputs: []Input{ref("primary_2"), ref("reference_2"), planner}}
	valid := func() bool { return validIsolatedShot(&item, f, marketSpecs["product_main"], 1, "", sizes) }
	if !valid() {
		t.Fatal("valid no-model shot rejected")
	}
	item.Inputs[1] = ref("reference_1")
	if valid() {
		t.Fatal("pose used as lighting")
	}
	item.Inputs[1] = ref("reference_2")
	item.Inputs[0] = ref("primary_1")
	if valid() {
		t.Fatal("wrong bound product accepted")
	}
}

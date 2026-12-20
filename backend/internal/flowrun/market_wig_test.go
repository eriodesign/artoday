package flowrun

import (
	"fmt"
	"strings"
	"testing"
)

func wigRequest(phase string) *CreateRequest {
	input := map[string]any{
		"imageCount": 3.0, "wardrobe": "reference", "texture": "twists", "wigNotes": "clavicle",
		"scenes": []any{"cafe", "street"}, "sceneNotes": map[string]any{"street": "red wall"},
		"aspectRatio": "3:4", "resolution": "2K", "modelId": "",
	}
	req := &CreateRequest{AppID: "market:wig_tryon", Meta: map[string]any{"stage": "image", "workflow": "wig_tryon", "input": input},
		Graph: Graph{Version: 1}, Bindings: map[string][]Value{}}
	if phase != "" {
		req.Meta["phase"] = phase
	}
	slots := []string{"primary_1", "model_1", "aux_1"}
	anchor := "anchor"
	if phase == "rest" {
		anchor = "anchor_1"
		slots = append(slots, anchor)
	}
	for _, key := range slots {
		req.Graph.Slots = append(req.Graph.Slots, Slot{Key: key, Kind: "image"})
		req.Bindings[key] = []Value{{Kind: "image", URL: "/storage/" + key + ".png"}}
	}
	var out []string
	for i, scene := range []string{"", "cafe", "street"} {
		if phase == "first" && i > 0 || phase == "rest" && i == 0 {
			continue
		}
		fields := map[string]any{"texture": "twists", "wigNotes": "clavicle"}
		n := Node{Ref: fmt.Sprintf("screen%d", i+1), Tool: "edit_image", TextKey: "instruction",
			Args: map[string]any{"mode": "edit", "raw": true, "model": "", "resolution": "2K", "aspect_ratio": "3:4",
				"instruction": "One portrait", "count": 1.0, "market_app": "wig_tryon", "market_fields": fields}}
		keys := []string{"primary_1", "model_1", "aux_1"}
		if i == 0 {
			fields["wardrobe"] = "reference"
		} else {
			keys = []string{anchor, "model_1", "primary_1"}
			fields["scenes"] = scene
			fields["sceneNotes"] = marketFields(input["sceneNotes"].(map[string]any)).text(scene)
		}
		roles := []any{}
		for j, key := range keys {
			link := Input{From: "slot:" + key, Arg: "reference_images", Multi: j > 0}
			if j == 0 {
				link.Arg = "image"
			}
			if key == "anchor" {
				link.From = "node:screen1"
			}
			n.Inputs = append(n.Inputs, link)
			roles = append(roles, key)
		}
		n.Args["market_refs"] = roles
		req.Graph.Nodes = append(req.Graph.Nodes, n)
		out = append(out, "node:"+n.Ref)
	}
	req.Graph.Outputs = map[string]string{"final": strings.Join(out, ",")}
	return req
}

func TestWigPhasesAndCosts(t *testing.T) {
	for phase, count := range map[string]int{"": 3, "first": 1, "rest": 2} {
		req := wigRequest(phase)
		if err := validateMarket(req); err != nil {
			t.Fatal(phase, err)
		}
		if err := req.Graph.Validate(AllowedTool); err != nil {
			t.Fatal(phase, err)
		}
		quote := estimateGraph(&req.Graph, 1, 1, func(*Node) (float64, float64) { return 0.01, 60 })
		if quote.TotalUSD != float64(count)/100 || quote.Minutes != map[string]float64{"": 2, "first": 1, "rest": 1}[phase] {
			t.Fatalf("phase %q, unexpected estimate %+v", phase, quote)
		}
	}
}

func TestWigStudioGaze(t *testing.T) {
	for _, phase := range []string{"first", "", "rest"} {
		for _, gaze := range []string{"casual", "candid", "direct", "unknown", ""} {
			req := wigRequest(phase)
			req.Meta["input"].(map[string]any)["studioGaze"] = gaze
			fields := req.Graph.Nodes[0].Args["market_fields"].(map[string]any)
			if phase != "rest" {
				fields["studioGaze"] = gaze
			}
			valid := gaze == "casual" || gaze == "candid" || gaze == "direct"
			if err := validateMarket(req); (err == nil) != valid {
				t.Fatalf("phase %q, gaze %q: %v", phase, gaze, err)
			}
			fields["studioGaze"] = "direct"
			if gaze == "candid" && validateMarket(req) == nil {
				t.Fatal("accepted unexpected direction on", phase)
			}
		}
	}
}

func TestWigRejectsMiswiredOrHiddenInputs(t *testing.T) {
	for name, change := range map[string]func(*CreateRequest){
		"chain":           func(r *CreateRequest) { r.Graph.Nodes[2].Inputs[0].From = "node:screen2" },
		"wrong face":      func(r *CreateRequest) { r.Graph.Nodes[0].Inputs[1].From = "slot:aux_1" },
		"swapped roles":   func(r *CreateRequest) { r.Graph.Nodes[1].Args["market_refs"] = []any{"anchor", "primary_1", "model_1"} },
		"concealed asset": func(r *CreateRequest) { r.Graph.Nodes[1].Args["reference_images"] = []any{"other"} },
		"hidden setting": func(r *CreateRequest) {
			r.Meta["input"].(map[string]any)["sceneNotes"] = map[string]any{"home": "unexpected"}
		},
		"duplicate scene":     func(r *CreateRequest) { r.Meta["input"].(map[string]any)["scenes"] = []any{"cafe", "cafe"} },
		"no product":          func(r *CreateRequest) { delete(r.Bindings, "primary_1") },
		"duplicate product":   func(r *CreateRequest) { r.Bindings["primary_1"] = r.Bindings["model_1"] },
		"mispriced":           func(r *CreateRequest) { r.Graph.Nodes[2].Args["count"] = 3.0 },
		"split without proof": func(r *CreateRequest) { r.Meta["phase"] = "rest" },
		"wrong frame":         func(r *CreateRequest) { r.Graph.Nodes[1].Args["market_fields"].(map[string]any)["scenes"] = "street" },
		"wrong output":        func(r *CreateRequest) { r.Graph.Outputs["final"] = "node:screen3" },
	} {
		r := wigRequest("")
		change(r)
		if validateMarket(r) == nil {
			t.Error("accepted", name)
		}
	}
}

func TestWigIndependentShotDirections(t *testing.T) {
	for _, phase := range []string{"", "first", "rest"} {
		r := wigRequest(phase)
		f := r.Meta["input"].(map[string]any)
		f["scenes"] = []any{"custom", "custom~2"}
		f["sceneNotes"] = map[string]any{}
		f["wigSetting"] = map[string]any{"custom": "lake", "custom~2": "station"}
		f["wigPose"] = map[string]any{"studio": "standing"}
		f["wigOutfit"] = map[string]any{"custom~2": "blue silk"}
		for _, node := range r.Graph.Nodes {
			fields := node.Args["market_fields"].(map[string]any)
			switch node.Ref {
			case "screen1":
				fields["wigPose"] = "standing"
			case "screen2":
				fields["scenes"], fields["wigSetting"] = "custom", "lake"
			case "screen3":
				fields["scenes"], fields["sceneNotes"] = "custom", ""
				fields["wigSetting"], fields["wigOutfit"] = "station", "blue silk"
			}
		}
		if err := validateMarket(r); err != nil {
			t.Fatal(phase, err)
		}
		for _, bad := range []any{nil, "hidden", map[string]any{"home": "hidden"}, map[string]any{"studio": "wrong"},
			map[string]any{"custom~2": strings.Repeat("蓝", 501)}, map[string]any{"custom~2": []any{}}} {
			f["wigOutfit"] = bad
			if validateMarket(r) == nil {
				t.Fatal("accepted invalid wardrobe", phase, bad)
			}
		}
		f["wigOutfit"] = map[string]any{"custom~2": "wrong"}
		if phase != "first" && validateMarket(r) == nil {
			t.Fatal("mismatched outfit", phase)
		}
	}
}

func TestWigImageBindings(t *testing.T) {
	build := func() *CreateRequest {
		r := wigRequest("")
		f := r.Meta["input"].(map[string]any)
		roles := map[string]any{}
		f["assetRoles"] = roles
		f["wigWardrobeNotes"] = "no scarf"
		r.Graph.Nodes[0].Args["market_fields"].(map[string]any)["wigWardrobeNotes"] = "no scarf"
		for i, scene := range []string{"studio", "cafe", "street"} {
			zone := "wigPose" + scene
			key := zone + "_1"
			r.Bindings[key] = []Value{{Kind: "image", URL: "/storage/one-pose.png"}}
			r.Graph.Slots = append(r.Graph.Slots, Slot{Key: key, Kind: "image"})
			n := &r.Graph.Nodes[i]
			n.Args["market_refs"] = append(n.Args["market_refs"].([]any), "wigPose")
			n.Args["market_fields"].(map[string]any)["wigPoseRef"] = true
			n.Inputs = append(n.Inputs, Input{Arg: "reference_images", Multi: true, From: "slot:" + key})
			roles[zone] = []any{key}
		}
		return r
	}
	if err := validateMarket(build()); err != nil {
		t.Fatal(err)
	}
	for name, change := range map[string]func(*CreateRequest){
		"other shot":  func(r *CreateRequest) { r.Graph.Nodes[1].Inputs[3].From = "slot:wigPosestreet_1" },
		"wrong role":  func(r *CreateRequest) { r.Graph.Nodes[1].Args["market_refs"].([]any)[3] = "wigSetting" },
		"hidden role": func(r *CreateRequest) { delete(r.Graph.Nodes[0].Args["market_fields"].(map[string]any), "wigPoseRef") },
		"wrong history": func(r *CreateRequest) {
			r.Meta["input"].(map[string]any)["assetRoles"].(map[string]any)["wigPosecafe"] = []any{"wigPosestreet_1"}
		},
		"same input twice": func(r *CreateRequest) { r.Bindings["wigPosecafe_1"] = r.Bindings["primary_1"] },
		"mismatched text":  func(r *CreateRequest) { delete(r.Meta["input"].(map[string]any), "wigWardrobeNotes") },
	} {
		r := build()
		change(r)
		if validateMarket(r) == nil {
			t.Error("accepted", name)
		}
	}
}

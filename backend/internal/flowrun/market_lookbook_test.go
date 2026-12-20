package flowrun

import (
	"fmt"
	"strings"
	"testing"
)

func lookbookRequest(app string) *CreateRequest {
	input := map[string]any{
		"seriesMode": true, "imageCount": 4.0, "aspectRatio": "3:4", "resolution": "2K", "modelId": "",
		"assetRoles": map[string]any{"primary": []any{"primary_1"}, "model": []any{"model_1"},
			"auxiliary": []any{}, "reference": []any{}, "place2": []any{"place2_1"}},
	}
	req := &CreateRequest{AppID: "market:" + app, Meta: map[string]any{"stage": "image", "workflow": app, "input": input},
		Graph: Graph{Version: 1}, Bindings: map[string][]Value{}}
	for _, key := range []string{"primary_1", "model_1", "place2_1"} {
		req.Graph.Slots = append(req.Graph.Slots, Slot{Key: key, Kind: "image"})
		req.Bindings[key] = []Value{{Kind: "image", URL: "/storage/" + key + ".jpg"}}
	}
	var looks []any
	var finals []string
	for i, style := range []string{"studio", "street"} {
		look := map[string]any{"id": i + 1, "style": style, "own": []any{}, "shots": []any{
			map[string]any{"id": 1, "view": "front"}, map[string]any{"id": 2, "view": "side", "ratio": "4:5"},
		}}
		if i == 1 {
			look["own"] = []any{"place"}
		} else if app == "wig_tryon" {
			look["texture"] = "auto"
		}
		looks = append(looks, look)
		for j, view := range []string{"front", "side"} {
			index := 2*i + j
			ref := fmt.Sprintf("screen%d", index+1)
			roles := []any{"primary_1", "model_1"}
			continuity := []string{"none", "all", "look", "all"}[index]
			if index != 0 {
				roles = []any{"anchor", "model_1", "primary_1"}
			}
			if i == 1 {
				roles = append(roles, "wigSetting")
			}
			fields := map[string]any{"lookbook": true, "continuity": continuity, "style": style, "view": view, "photos": "1",
				"product": "", "styling": "", "setting": "", "pose": "", "outfitRef": false, "settingRef": i == 1, "poseRef": false}
			if app == "wig_tryon" {
				fields["texture"] = "auto"
			}
			node := Node{Ref: ref, Tool: "edit_image", TextKey: "instruction", Args: map[string]any{
				"market_app": app, "market_refs": roles, "market_fields": fields, "model": "", "resolution": "2K", "count": 1.0,
				"raw": true, "mode": "edit", "aspect_ratio": []string{"3:4", "4:5"}[j], "instruction": "One real photo",
			}}
			for k, r := range roles {
				arg, from := "reference_images", "slot:"+r.(string)
				if k == 0 {
					arg = "image"
				}
				if r == "anchor" {
					from = "node:screen1"
					if index == 3 {
						from = "node:screen3"
					}
				}
				if r == "wigSetting" {
					from = "slot:place2_1"
				}
				node.Inputs = append(node.Inputs, Input{From: from, Arg: arg, Multi: k > 0})
			}
			req.Graph.Nodes = append(req.Graph.Nodes, node)
			finals = append(finals, "node:"+ref)
		}
	}
	input["looks"] = looks
	req.Graph.Outputs = map[string]string{"final": strings.Join(finals, ",")}
	return req
}

func TestLookbookRequiresMatchingAssetsAndContinuity(t *testing.T) {
	for _, app := range []string{"outfit_series", "wig_tryon"} {
		req := lookbookRequest(app)
		if err := validateMarket(req); err != nil {
			t.Fatal(app, err)
		}
		if err := req.Graph.Validate(AllowedTool); err != nil {
			t.Fatal(err)
		}
		for name, change := range map[string]func(*CreateRequest){
			"wrong group": func(r *CreateRequest) { r.Graph.Nodes[3].Inputs[0].From = "node:screen1" },
			"chain":       func(r *CreateRequest) { r.Graph.Nodes[2].Inputs[0].From = "node:screen2" },
			"swap":        func(r *CreateRequest) { r.Graph.Nodes[0].Inputs[1].From = "slot:primary_1" },
			"ratio":       func(r *CreateRequest) { r.Graph.Nodes[3].Args["aspect_ratio"] = "3:4" },
			"hidden":      func(r *CreateRequest) { r.Graph.Nodes[1].Args["image_url"] = "/storage/other.jpg" },
			"pose":        func(r *CreateRequest) { r.Graph.Nodes[3].Args["market_fields"].(map[string]any)["pose"] = "hidden" },
			"roles":       func(r *CreateRequest) { r.Graph.Nodes[2].Args["market_refs"].([]any)[2] = "model_1" },
			"duplicate":   func(r *CreateRequest) { r.Bindings["place2_1"] = r.Bindings["model_1"] },
			"extra":       func(r *CreateRequest) { r.Bindings["lookPose11_1"] = r.Bindings["model_1"] },
			"output":      func(r *CreateRequest) { r.Graph.Outputs["final"] = "node:screen4" },
			"count":       func(r *CreateRequest) { r.Meta["input"].(map[string]any)["imageCount"] = 1.0 },
			"billing":     func(r *CreateRequest) { r.Graph.Nodes[1].Args["count"] = 2.0 },
			"phase":       func(r *CreateRequest) { r.Meta["phase"] = "first" },
		} {
			req = lookbookRequest(app)
			change(req)
			if err := validateMarket(req); err == nil {
				t.Errorf("%s accepted %s", app, name)
			}
		}
	}
}

package flowrun

import "testing"

func TestSingleOutputPrunesRowsAndSiblingNodes(t *testing.T) {
	req := CreateRequest{
		TargetOutputID: 1, TargetRow: 1, TargetValue: 1,
		Graph: Graph{
			Version: 1, Slots: []Slot{{Key: "photo", Kind: "image", List: true, GroupSizes: []int{1, 2}}}, Fanout: []string{"photo"},
			Nodes: []Node{
				{Ref: "prepare", Tool: "edit_image", Inputs: []Input{{Arg: "image", From: "slot:photo"}}},
				{Ref: "one", Tool: "generate_image"},
				{Ref: "two", Tool: "edit_image", Args: map[string]any{"count": 4.0}, Inputs: []Input{{Arg: "image", From: "node:prepare"}}},
			}, Outputs: map[string]string{"final": "node:one,node:two"},
		},
		Bindings:      map[string][]Value{"photo": {{Kind: "image", URL: "a"}, {Kind: "image", URL: "b"}, {Kind: "image", URL: "c"}}},
		Meta:          map[string]any{"batch": map[string]any{"rows": []any{1.0, 2.0}}},
		ItemOverrides: []map[string]map[string]any{nil, {"one": {"instruction": "other"}, "two": {"instruction": "keep"}}},
	}
	if err := req.selectWorkOutput(); err != nil {
		t.Fatal(err)
	}
	if req.Graph.Outputs["final"] != "node:two" || len(req.Graph.Nodes) != 2 || req.Graph.Nodes[0].Ref != "prepare" {
		t.Fatalf("lost dependency or generated sibling: %+v", req.Graph.Nodes)
	}
	if numArg(req.Graph.Nodes[1].Args["count"]) != 1 {
		t.Fatal("charged more than one image")
	}
	items, err := req.Graph.Items(req.Bindings)
	if err != nil || len(items) != 1 || len(items[0]["photo"]) != 2 || items[0]["photo"][0].URL != "b" {
		t.Fatalf("unexpected inputs: %v %v", items, err)
	}
	if len(req.ItemOverrides) != 1 || len(req.ItemOverrides[0]) != 1 || req.ItemOverrides[0]["two"]["instruction"] != "keep" {
		t.Fatal("wrong row overrides")
	}
	if rows := req.Meta["batch"].(map[string]any)["rows"].([]any); len(rows) != 1 || rows[0] != 2.0 {
		t.Fatal("changed batch identity")
	}
}

func TestSingleOutputRejectsMissingFrame(t *testing.T) {
	req := CreateRequest{TargetOutputID: 1, TargetValue: 3, Graph: Graph{Version: 1, Outputs: map[string]string{"final": "node:a,node:b"}}}
	if err := req.selectWorkOutput(); err == nil {
		t.Error("selected an unavailable output")
	}
	req.TargetOutputID = 0
	if err := req.selectWorkOutput(); err != nil {
		t.Error("restricted an ordinary run")
	}
}

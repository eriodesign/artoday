package flowrun

import (
	"context"
	"encoding/json"
	"slices"
	"testing"
	"time"
)

func TestRowQuotesDoNotChangeTemplate(t *testing.T) {
	g := &Graph{Nodes: []Node{{Ref: "photo", Args: map[string]any{"count": 1}}}}
	est := estimateRows(g, make([]map[string][]Value, 3), 2, func(n *Node) (float64, float64) { return float64(n.Args["count"].(int)), 60 }, []map[string]map[string]any{{"photo": {"count": 4}}, nil})
	if !slices.Equal(est.ItemUSD, []float64{4, 1, 1}) || est.TotalUSD != 6 || est.PerItemUSD != 2 || est.MaxCostUSD != 9 || est.Minutes != 2 || g.Nodes[0].Args["count"] != 1 {
		t.Fatalf("bad quote %+v", est)
	}
}

func TestSkillSnapshotAfterRowOverride(t *testing.T) {
	n := &Node{Tool: "generate_image", TextKey: "prompt", Args: map[string]any{"prompt": "default"}, Skill: &SkillSnapshot{Version: 2, Instructions: "soft light"}}
	args, _, _, err := buildArgs(n, nil, nil, map[string]any{"prompt": "blue bag"})
	if err != nil || args["prompt"] != "blue bag\n\nsoft light" || n.Args["prompt"] != "default" {
		t.Fatalf("args=%v err=%v", args, err)
	}
}

func TestGroupedImagesZipAndPriceByRow(t *testing.T) {
	g := &Graph{
		Slots:  []Slot{{Key: "refs", Kind: "image", List: true, GroupSizes: []int{2, 1}}, {Key: "photo", Kind: "image", List: true}},
		Fanout: []string{"refs", "photo"},
		Nodes:  []Node{{Ref: "layout", Tool: "edit_image", Inputs: []Input{{From: "slot:refs", Arg: "reference_images", Multi: true}, {From: "slot:photo", Arg: "image"}}}},
	}
	bind := map[string][]Value{"refs": {{URL: "a"}, {URL: "b"}, {URL: "c"}}, "photo": {{URL: "one"}, {URL: "two"}}}
	items, err := g.Items(bind)
	if err != nil || len(items) != 2 || items[0]["refs"][1].URL != "b" || items[1]["refs"][0].URL != "c" || items[1]["photo"][0].URL != "two" {
		t.Fatalf("bad groups %v, %v", items, err)
	}
	args, refs, _, err := buildArgs(&g.Nodes[0], items[0], nil, nil)
	if err != nil || len(refs) != 3 || len(args["reference_images"].([]string)) != 2 {
		t.Fatalf("wrong references: %v, %v", args, err)
	}
	est := estimateRows(g, items, 2, func(n *Node) (float64, float64) { return float64(len(n.Args["reference_images"].([]string))), 10 }, nil)
	if !slices.Equal(est.ItemUSD, []float64{2, 1}) || est.TotalUSD != 3 || g.Nodes[0].Args != nil {
		t.Fatalf("wrong grouped quote: %+v", est)
	}
	for _, bad := range [][]int{{}, {0, 3}, {2, 2}, {3}, {9, -6}, {1, 1, 1}} {
		g.Slots[0].GroupSizes = bad
		if _, err := g.Items(bind); err == nil {
			t.Fatalf("accepted %v", bad)
		}
	}
}

func TestGroupedRunPersistsSelectedInputs(t *testing.T) {
	env := newEnv(t)
	ctx := context.Background()
	refs := []Value{env.photo(1), env.photo(2), env.photo(3)}
	products := []Value{env.photo(4), env.photo(5)}
	req := CreateRequest{
		AppID: "test", Title: "Grouped SKU", DryRun: true,
		Graph: Graph{Version: 1,
			Slots:  []Slot{{Key: "master", Kind: "image", List: true, GroupSizes: []int{2, 1}}, {Key: "product", Kind: "image", List: true}},
			Fanout: []string{"master", "product"},
			Nodes: []Node{{Ref: "layout", Tool: "edit_image", Args: map[string]any{"mode": "edit", "instruction": "Keep the product and apply the reference layout."},
				Inputs: []Input{{From: "slot:product", Arg: "image"}, {From: "slot:master", Arg: "reference_images", Multi: true}}}},
			Outputs: map[string]string{"final": "node:layout"},
		},
		Bindings:      map[string][]Value{"master": refs, "product": products},
		ItemOverrides: []map[string]map[string]any{{"layout": {"text": "white"}}, {"layout": {"text": "blue"}}},
	}
	if id, est, err := env.svc.Create(ctx, env.uid, &req); err != nil || id != 0 || est.Items != 2 || len(est.ItemUSD) != 2 {
		t.Fatalf("dry run %v %+v %v", id, est, err)
	}
	req.DryRun = false
	id, _, err := env.svc.Create(ctx, env.uid, &req)
	if err != nil {
		t.Fatal(err)
	}
	if !env.svc.Wait(id, 20*time.Second) {
		t.Fatal("run did not finish")
	}
	if status, items := env.status(id); status != "done" || items["done"] != 2 {
		t.Fatalf("status %s items %v", status, items)
	}
	for _, edit := range []map[string]map[string]any{{"layout": {"instruction": "Set blue on white."}}, nil} {
		if err := env.svc.RerunItem(ctx, env.uid, id, 1, "layout", edit); err != nil {
			t.Fatal(err)
		}
		if !env.svc.Wait(id, 20*time.Second) {
			t.Fatal("rerun did not finish")
		}
		if status, items := env.status(id); status != "done" || items["done"] != 2 {
			t.Fatalf("rerun status %s items %v", status, items)
		}
	}
	for i, want := range [][]Value{refs[:2], refs[2:]} {
		var raw, overrides []byte
		if err := env.db.QueryRow("SELECT inputs_json, overrides_json FROM ai_flow_run_items WHERE run_id=? AND item_index=?", id, i).Scan(&raw, &overrides); err != nil {
			t.Fatal(err)
		}
		var inputs map[string][]Value
		var patch map[string]map[string]any
		wantInstruction := []any{nil, "Set blue on white."}[i]
		if json.Unmarshal(raw, &inputs) != nil || json.Unmarshal(overrides, &patch) != nil ||
			patch["layout"]["instruction"] != wantInstruction || !slices.Equal(inputs["master"], want) || !slices.Equal(inputs["product"], products[i:i+1]) || patch["layout"]["text"] != req.ItemOverrides[i]["layout"]["text"] {
			t.Fatalf("wrong inputs on row %d: %s %s", i, raw, overrides)
		}
	}
}

package flowrun

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"creator-backend/internal/agent"
	"creator-backend/internal/pubid"
)

func TestPublicAppIDAndTalentIDs(t *testing.T) {
	h := pubid.Encode(17)
	for in, want := range map[string]string{"talent:17": "talent:" + h, "talent:" + h: "talent:" + h, "set-model-swap": "set-model-swap", "tpl:abc": "tpl:abc", "talent:junk": "talent:junk"} {
		if got := PublicAppID(in); got != want {
			t.Fatalf("PublicAppID(%q) = %q, want %q", in, got, want)
		}
	}
	for in, want := range map[string]string{"talent:" + h: "talent:17", "talent:17": "talent:17", "test": "test"} {
		if got := InternalAppID(in); got != want {
			t.Fatalf("InternalAppID(%q) = %q, want %q", in, got, want)
		}
	}
	doc := map[string]any{"talent_id": 17.0, "kind": "views", "nested": []any{map[string]any{"talent_id": "17"}, map[string]any{"talent_id": h}}, "count": 3.0}
	PublicTalentIDs(doc)
	b, _ := json.Marshal(doc)
	want := fmt.Sprintf(`{"count":3,"kind":"views","nested":[{"talent_id":"%s"},{"talent_id":"%s"}],"talent_id":"%s"}`, h, h, h)
	if string(b) != want {
		t.Fatalf("PublicTalentIDs = %s\nwant %s", b, want)
	}
	req := &CreateRequest{AppID: "talent:" + h, Meta: map[string]any{"talent_id": h}, Graph: Graph{Nodes: []Node{{Ref: "p", Tool: "talent_pack", Args: map[string]any{"talent_id": h}}}}}
	normalizeIDs(req)
	if req.AppID != "talent:17" || req.Meta["talent_id"] != int64(17) || req.Graph.Nodes[0].Args["talent_id"] != int64(17) {
		t.Fatalf("normalizeIDs: %q %v %v", req.AppID, req.Meta, req.Graph.Nodes[0].Args)
	}
}

// Resolve both public and legacy numeric talent IDs in documents and private storage paths.
func TestServiceTalentIDsHashAndLegacy(t *testing.T) {
	env := newEnv(t)
	ctx := context.Background()
	newTalent := func(uid int64) int64 {
		r, err := env.db.Exec(`INSERT INTO ai_talents (user_id, name, source, status, identity_spec) VALUES (?, 'Ada', 'ai', 'active', 'oval face')`, uid)
		if err != nil {
			t.Fatal(err)
		}
		id, _ := r.LastInsertId()
		t.Cleanup(func() {
			_, _ = env.db.Exec(`DELETE FROM ai_talent_assets WHERE talent_id=?`, id)
			_, _ = env.db.Exec(`DELETE FROM ai_talent_usages WHERE talent_id=?`, id)
			_, _ = env.db.Exec(`DELETE FROM ai_talents WHERE id=?`, id)
		})
		return id
	}
	tid := newTalent(env.uid)
	foreign := newTalent(env.uid + 1)
	front := env.photo(1)
	_, _ = env.db.Exec(`INSERT INTO ai_talent_assets (talent_id, user_id, kind, view, url, width, height, is_canonical, status) VALUES (?,?,'image','front',?,90,120,1,'approved')`, tid, env.uid, front.URL)
	hash := pubid.Encode(tid)

	// Tool inputs accept both encodings. Return public IDs in talent_id and group.
	for _, arg := range []any{hash, float64(tid), fmt.Sprint(tid)} {
		res, err := env.eng.RunHeadless(ctx, env.uid, "", nil, "talent_pack", map[string]any{"talent_id": arg}, nil)
		if err != nil {
			t.Fatalf("talent_pack(%v): %v", arg, err)
		}
		if res["talent_id"] != hash || res["group"] != "talent:"+hash {
			t.Fatalf("talent_pack(%v) result ids: %v %v", arg, res["talent_id"], res["group"])
		}
	}
	if _, err := env.eng.RunHeadless(ctx, env.uid, "", nil, "talent_pack", map[string]any{"talent_id": pubid.Encode(foreign)}, nil); err == nil {
		t.Fatal("another user's talent must be refused")
	}
	// References may encode talent_id as a public ID or a number.
	for _, raw := range []string{`"` + hash + `"`, fmt.Sprint(tid)} {
		var refs []agent.Reference
		if err := json.Unmarshal([]byte(`[{"id":"r1","label":"图1","kind":"image","url":"`+front.URL+`","talent_id":`+raw+`}]`), &refs); err != nil {
			t.Fatal(err)
		}
		if refs[0].TalentID.Int64() != tid {
			t.Fatalf("reference talent_id %s decoded to %d", raw, refs[0].TalentID)
		}
		if _, err := env.eng.RunHeadless(ctx, env.uid, "", &agent.StreamRequest{References: refs}, "generate_image", map[string]any{"prompt": "portrait", "reference_images": []any{"图1"}}, nil); err != nil {
			t.Fatalf("generate with talent reference %s: %v", raw, err)
		}
	}
	refs := []agent.Reference{{ID: "r1", Label: "图1", Kind: "image", URL: front.URL, TalentID: pubid.ID(foreign)}}
	if _, err := env.eng.RunHeadless(ctx, env.uid, "", &agent.StreamRequest{References: refs}, "generate_image", map[string]any{"prompt": "portrait"}, nil); err == nil {
		t.Fatal("reference to another user's talent must be refused")
	}

	// Allow both directory conventions for owned talent only.
	for _, u := range []string{fmt.Sprintf("/storage/private/talents/%s/a.png", hash), fmt.Sprintf("/storage/private/talents/%d/a.png", tid)} {
		if err := env.svc.checkRef(ctx, env.uid, u); err != nil {
			t.Fatalf("checkRef(%s): %v", u, err)
		}
	}
	for _, u := range []string{fmt.Sprintf("/storage/private/talents/%s/a.png", pubid.Encode(foreign)), fmt.Sprintf("/storage/private/talents/%d/a.png", foreign)} {
		if err := env.svc.checkRef(ctx, env.uid, u); err == nil {
			t.Fatalf("checkRef(%s) should refuse another user's talent", u)
		}
	}

	// Convert public input to internal storage at creation and return a public talent_id.
	g := Graph{Version: 1, Nodes: []Node{{Ref: "pack", Tool: "talent_pack", Args: map[string]any{"talent_id": hash}}}, Outputs: map[string]string{"final": "node:pack"}}
	id, _, err := env.svc.Create(ctx, env.uid, &CreateRequest{AppID: "talent:" + hash, Title: "pack", Graph: g, Meta: map[string]any{"talent_id": hash}})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if !env.svc.Wait(id, 20*time.Second) {
		t.Fatal("run did not finish")
	}
	var app, graphJSON, metaJSON, finalJSON string
	_ = env.db.QueryRow(`SELECT app_id, graph_json, meta_json FROM ai_flow_runs WHERE id=?`, id).Scan(&app, &graphJSON, &metaJSON)
	_ = env.db.QueryRow(`SELECT COALESCE(final_json,'') FROM ai_flow_run_items WHERE run_id=?`, id).Scan(&finalJSON)
	var gm struct {
		Nodes []struct {
			Args map[string]any `json:"args"`
		} `json:"nodes"`
	}
	_ = json.Unmarshal([]byte(graphJSON), &gm)
	var meta map[string]any
	_ = json.Unmarshal([]byte(metaJSON), &meta)
	if app != fmt.Sprintf("talent:%d", tid) || len(gm.Nodes) != 1 || gm.Nodes[0].Args["talent_id"] != float64(tid) || meta["talent_id"] != float64(tid) {
		t.Fatalf("stored ids should be internal: app %s graph %s meta %s", app, graphJSON, metaJSON)
	}
	var final []Value
	if err := json.Unmarshal([]byte(finalJSON), &final); err != nil || len(final) == 0 || final[0].TalentID.Int64() != tid {
		t.Fatalf("final values %s (%v)", finalJSON, err)
	}
	if b, _ := json.Marshal(final[0]); !strings.Contains(string(b), `"talent_id":"`+hash+`"`) {
		t.Fatalf("value json should carry the public talent id: %s", b)
	}
}

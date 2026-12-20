package collab

import (
	"reflect"
	"testing"

	"creator-backend/internal/config"
	"creator-backend/internal/pubid"
)

func TestRolloutNeverSelectsPersonalSpace(t *testing.T) {
	cfg := &config.Config{AppEnv: "production"}
	if Enabled(cfg, 32) {
		t.Fatal("production must require opt-in")
	}
	cfg.AppEnv = "staging"
	if Enabled(cfg, 32) {
		t.Fatal("unknown or staging environments must require opt-in")
	}
	cfg.AppEnv = "local"
	if !Enabled(cfg, 32) {
		t.Fatal("local development should be enabled")
	}
	cfg.WorkspaceCollab = "off"
	if Enabled(cfg, 32) {
		t.Fatal("off should override development")
	}
	cfg.WorkspaceCollab = "garbage," + pubid.Encode(32)
	if !Enabled(cfg, 32) || Enabled(cfg, 18) || Enabled(cfg, 0) {
		t.Fatal("bad pilot scope")
	}
	cfg.WorkspaceCollab = "*"
	if !Enabled(cfg, 18) || Enabled(cfg, 0) || Enabled(nil, 32) {
		t.Fatal("bad all-teams scope")
	}
}

func TestIndependentCompletionsAndOverlappingProposals(t *testing.T) {
	base := manifest{"A": 1, "B": 2}
	current := manifest{"A": 3, "B": 2, "C": 4}
	next, direct := mergeResults(base, current, manifest{"B": 5, "D": 6})
	if !direct || !reflect.DeepEqual(next, manifest{"A": 3, "B": 5, "C": 4, "D": 6}) {
		t.Fatalf("independent completion: %v", next)
	}
	next, direct = mergeResults(base, current, manifest{"A": 7, "D": 8})
	if direct || !reflect.DeepEqual(next, manifest{"A": 7, "B": 2, "D": 8}) {
		t.Fatalf("proposal leaked: %v", next)
	}
	if base["A"] != 1 || current["B"] != 2 {
		t.Fatal("modified an immutable manifest")
	}
	if _, direct = mergeResults(base, manifest{}, manifest{"B": 8}); direct {
		t.Fatal("resurrected a removed slot")
	}
}

func TestStableRowAndImageSlots(t *testing.T) {
	var m runMeta
	m.Batch.Rows = []int{17, 23}
	if m.slot(1, 3) != "22:3" {
		t.Fatal("lost spreadsheet row")
	}
	m = runMeta{Phase: "rest"}
	if m.slot(0, 0) != "0:1" {
		t.Fatal("overwrote approved first image")
	}
}

func TestAnchorsRequireARealTarget(t *testing.T) {
	for _, bad := range []anchor{
		{Kind: "node", Key: "1"}, {Kind: "point", Points: []point{{X: -.1}}},
		{Kind: "time", Start: 5, End: 1}, {Kind: "quote", Quote: " "}, {Kind: "stroke", Points: []point{{X: .3}}},
		{Kind: "rect", Points: []point{{X: .5}, {Y: 1.1}}}, {Kind: "unknown"},
	} {
		if bad.valid(1) {
			t.Errorf("accepted invalid %s", bad.Kind)
		}
	}
	rect := anchor{Kind: "rect", Points: []point{{X: .5}, {Y: .8}}}
	if !rect.valid(1) || rect.valid(0) {
		t.Error("image anchor escaped output scope")
	}
}

func TestDurableFileReferences(t *testing.T) {
	if fileID(fileRef(72)) != 72 {
		t.Error("invalid id round trip")
	}
	for _, raw := range []string{"https://other.example/image", "/storage/private/media", "/storage/a/../b", "/storage/a%2fb", "/storage/file?token=1", "file:/tmp/media", "//host/storage/1"} {
		if safeRef(raw) {
			t.Errorf("accepted %q", raw)
		}
	}
	if !safeRef("/storage/images/a.png") {
		t.Fatal("local generated image rejected")
	}
}

func TestSharedFormOnlyKeepsDurableTeamInputs(t *testing.T) {
	file := object{"url": "/storage/a.png", "remote_url": "https://example.test/signed", "talent_id": "private"}
	form := object{"f": object{"prompt": "https://example.test/brand", "talentId": "x"}, "assets": []any{file}}
	if err := sharedForm(form, ""); err != nil {
		t.Fatal(err)
	}
	if len(file) != 1 || len(form["f"].(object)) != 1 {
		t.Fatal("private selection or ephemeral URL retained")
	}
	for _, bad := range []string{"https://example.test/photo.jpg", "//example.test/tracker", "javascript:bad", "data:image/png;base64,x", "blob:abc"} {
		if err := sharedForm(object{"files": []any{object{"url": bad}}}, ""); err == nil {
			t.Errorf("accepted %q", bad)
		}
	}
}

func TestSharedVideoResultOnlyExposesFinalAlignment(t *testing.T) {
	run := object{"app_id": "viral-video", "graph": object{"outputs": object{"final": "node:out"}}}
	for _, tool := range []string{"concat_video", "generate_video"} {
		for _, status := range []string{"aligned", "partial", "matched", "fallback", "manual"} {
			report := object{"status": status, "cuts": 2.0, "beats": 0.0, "opposite": true, "wind_missing": false,
				"debug": object{"url": "https://private.invalid"}, "notes": "private", "score": 42.0}
			step := object{"ref": "out", "tool": tool, "status": "done",
				"result": object{"auto_alignment": report, "remote_url": "https://private.invalid", "cost_usd": 1.5}}
			redactStepResult(run, step)
			want := object{"auto_alignment": object{"status": status, "cuts": 2, "beats": 0, "opposite": true, "wind_missing": false}}
			if !reflect.DeepEqual(step["result"], want) {
				t.Errorf("%s %s returned %v", tool, status, step["result"])
			}
		}
	}
}

func TestSharedVideoResultRejectsInvalidReportsAndOtherSteps(t *testing.T) {
	run := object{"app_id": "viral-video", "graph": object{"outputs": object{"final": "node:out"}}}
	makeStep := func() object {
		return object{"ref": "out", "tool": "concat_video", "status": "done", "result": object{
			"auto_alignment": object{"status": "partial", "cuts": 1.0, "beats": 2.0},
		}}
	}
	for key, bad := range map[string]string{"tool": "analyze_video", "ref": "clip1", "status": "failed", "result": "private"} {
		step := makeStep()
		step[key] = bad
		redactStepResult(run, step)
		if _, ok := step["result"]; ok {
			t.Errorf("retained result with %s=%v", key, bad)
		}
	}
	for _, key := range []string{"status", "cuts", "beats"} {
		for _, bad := range []any{nil, "private", "2", false, -1.0, 1.5, 1e30, []any{"secret"}, object{"text": "secret"}} {
			step := makeStep()
			step["result"].(object)["auto_alignment"].(object)[key] = bad
			redactStepResult(run, step)
			if _, ok := step["result"]; ok {
				t.Errorf("retained report with %s=%v", key, bad)
			}
		}
	}
	step := makeStep()
	report := step["result"].(object)["auto_alignment"].(object)
	report["opposite"], report["wind_missing"] = "true", object{"value": "private"}
	redactStepResult(run, step)
	if !reflect.DeepEqual(step["result"], object{"auto_alignment": object{"status": "partial", "cuts": 1, "beats": 2}}) {
		t.Fatal("non-boolean flags passed the filter")
	}
	for _, other := range []object{{"app_id": "viral-video"}, {"app_id": "canvas", "graph": run["graph"]}} {
		step := makeStep()
		redactStepResult(other, step)
		if _, ok := step["result"]; ok {
			t.Fatal("retained report without a final viral-video output")
		}
	}
}

func TestInstancePathMatchesEditor(t *testing.T) {
	project := pubid.ID(123)
	for _, tc := range []struct {
		app, path string
		project   pubid.ID
		valid     bool
	}{
		{"market:single", "/apps/edit/batch-custom", 0, true},
		{"market:single", "/apps/t/single", 0, true},
		{"market:product_main", "/apps/t/product_main", 0, true},
		{"tpl:tpl_AbC", "/apps/t/tpl_AbC", 0, true},
		{"media:translate", "/apps/tools?tool=translate", 0, true},
		{"set-model-swap", "/apps/set-model-swap/run", 0, true},
		{"canvas", "/projects/" + project.String() + "/workflow", project, true},
		{"canvas", "/projects/" + project.String() + "/workflow", 124, false},
		{"tpl:one", "/apps/t/two", 0, false},
		{"media:translate", "/apps/tools?tool=translate&work=other", 0, false},
		{"market:other", "/apps/edit/batch-custom", 0, false},
		{"market:single", "//example.test/apps/t/single", 0, false},
		{"market:single", "/apps/t/single", project, false},
		{"unknown", "/apps/t/unknown", 0, false},
	} {
		in := instanceInput{AppID: tc.app, Path: tc.path, Project: tc.project}
		if in.validPath() != tc.valid {
			t.Errorf("unexpected route for %+v", in)
		}
	}
}

package flowrun

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"creator-backend/internal/agent"
	"creator-backend/internal/storage"
)

// Optional, entirely local regression harness. The manifest provides media
// and the original boundaries and optional scripts, never repair points, scores or
// a selected take. All generation calls are replaced with a file lookup.
func TestOfflineDirectorReplay(t *testing.T) {
	manifest := os.Getenv("VIRAL_REPLAY_MANIFEST")
	if manifest == "" {
		t.Skip("no local footage")
	}
	var m struct {
		Duet                   bool
		Prompts                []string
		Source, Model          string
		Takes, Alternates      []string
		Lengths                []float64
		Scripts                []string
		FPS                    int
		Backups, BackupScripts []string
		ContinuousAt           []float64
	}
	b, err := os.ReadFile(manifest)
	if err != nil || json.Unmarshal(b, &m) != nil || len(m.Takes) != len(m.Lengths) || len(m.Takes) == 0 || len(m.Scripts) != 0 && len(m.Scripts) != len(m.Takes) || len(m.Alternates) != 0 && len(m.Alternates) != len(m.Takes) {
		t.Fatal("invalid local replay manifest")
	}
	own := &filmAssets{allowed: map[string]bool{}}
	db := sql.OpenDB(own)
	defer db.Close()
	st := storage.New(t.TempDir(), 180<<20)
	s := NewService(db, &agent.Engine{DB: db}, st)
	install := func(src, name string) string {
		bytes, e := os.ReadFile(src)
		if e != nil {
			t.Fatal(e)
		}
		if e = os.WriteFile(filepath.Join(st.BaseDir, name), bytes, 0600); e != nil {
			t.Fatal(e)
		}
		u := "/storage/" + name
		own.allowed[u] = true
		return u
	}
	install(m.Source, "source.mp4")
	rr, in := autoEditFixture()
	in["product"] = []Value{{Kind: "image", URL: "/storage/product.png"}}
	if m.Duet {
		rr.meta["viral_video"].(map[string]any)["controls"].(map[string]any)["supportingTalentName"] = "guest"
	}
	rr.graph = normalSpeedGraph(m.Lengths, m.Duet)
	g := &rr.graph
	join := g.node("join")
	join.Args["fps"] = m.FPS
	join.Args[directorKey] = true
	join.Args[continuousAt] = []float64{}
	if len(m.ContinuousAt) > 0 {
		join.Args[continuousAt] = m.ContinuousAt
		for i := range g.Nodes {
			n := &g.Nodes[i]
			if n.Tool == "analyze_video" || n.Tool == "generate_video" {
				n.Args["reference_roles"] = "product,continuity,presenter"
				n.Inputs = append(n.Inputs[:2:2], append([]Input{{Arg: "reference_images", From: "node:look", Multi: true}}, n.Inputs[2:]...)...)
			}
		}
		g.Nodes = append(g.Nodes, Node{Ref: "look", Tool: "generate_image", Args: map[string]any{"count": 1, "reference_roles": "product,presenter"}, Inputs: []Input{{Arg: "reference_images", From: "slot:product", Multi: true}, {Arg: "reference_images", From: "node:talent", Multi: true}}})
		join = g.node("join")
	}
	if m.Model != "" {
		for i := range m.Takes {
			g.node(fmt.Sprintf("video%d", i)).Args["model"] = m.Model
		}
	}
	ctx := s.withViralEdit(context.WithValue(t.Context(), ctxUser{}, int64(73)), rr, in)
	prior := map[string]*Step{"talent": {Ref: "talent", Tool: "talent_pack", Status: "done", Outputs: []Value{{Kind: "image", URL: "/storage/person.png"}}}}
	if m.Duet {
		prior["supporting"] = &Step{Ref: "supporting", Tool: "talent_pack", Status: "done", Outputs: []Value{{Kind: "image", URL: "/storage/supporting.png"}}}
	}
	if g.node("look") != nil {
		prior["look"] = &Step{Ref: "look", Tool: "generate_image", Status: "done", Outputs: []Value{{Kind: "image", URL: "/storage/look.png"}}}
	}
	for i, take := range m.Takes {
		p, v := fmt.Sprintf("plan%d", i), fmt.Sprintf("video%d", i)
		prior[p] = &Step{Ref: p, Tool: "analyze_video", Args: g.node(p).Args, Status: "done", Result: map[string]any{"product_garment": false, "continuity_matches_product": true, "video_prompt": "replay"}}
		if len(m.Prompts) == len(m.Takes) {
			prior[p].Result["video_prompt"] = m.Prompts[i]
		}
		if len(m.Scripts) > 0 {
			prior[p].Result["script"] = m.Scripts[i]
		}
		prior[v] = &Step{Ref: v, Tool: "generate_video", Status: "done", Outputs: []Value{{Kind: "video", URL: install(take, v+".mp4")}}}
	}
	fallback := ""
	calls := 0
	s.Runner.Tool = func(ctx context.Context, tool string, args map[string]any, refs []agent.Reference, progress func(string, int)) (map[string]any, error) {
		if tool == "concat_video" {
			return s.callTool(ctx, tool, args, refs, progress)
		}
		if tool == "generate_video" && fallback != "" && calls == 0 {
			calls++
			return map[string]any{"kind": "video", "url": fallback}, nil
		}
		return nil, fmt.Errorf("unexpected provider call %s", tool)
	}
	if len(m.Backups) > 0 {
		if len(m.Backups) != len(m.Takes) || len(m.BackupScripts) != len(m.Backups) {
			t.Fatal("invalid backup set")
		}
		backup := map[string]directorBackup{}
		for i, file := range m.Backups {
			if file != "" {
				backup[fmt.Sprintf("video%d", i)] = directorBackup{url: install(file, fmt.Sprintf("alternate%d.mp4", i)), script: m.BackupScripts[i]}
			}
		}
		ctx = context.WithValue(ctx, backupKey{}, backup)
	}
	base := s.Runner.RunItem(ctx, g, in, prior, nil, Hooks{})
	d, _, review, ok := directorEvidence(base.Steps[join.Ref])
	if !ok || len(base.Final) != 1 {
		t.Fatalf("missing review: %v %v %+v", base.Status, base.Error, d)
	}
	if strings.Contains(strings.ToLower(m.Model), "minimax") && (d.Selected != "original" || len(d.Candidates) != 1 || d.AutoEdit == nil || d.AutoEdit.Repaired || d.AutoEdit.LipSync != "" || len(d.AutoEdit.Audio) != 0) {
		t.Fatalf("expected untouched performances, got %+v", d)
	}
	t.Logf("base %+v", d)
	chosen := base
	record := map[string]any{"local": d}
	c := repairTarget(g, review, d.AutoEdit)
	if len(m.Alternates) > 0 && c.ref != "" && base.Status == "needs_review" {
		fallback = install(m.Alternates[c.take-1], "alternative.mp4")
		trial := s.tryDirectorCandidate(ctx, g, in, base, c, Hooks{}, func(context.Context) bool { return true })
		if trial == nil || calls != 1 || len(trial.Final) != 1 {
			t.Fatalf("trial failed: %+v", trial)
		}
		b, _, _, valid := directorEvidence(trial.Steps[join.Ref])
		t.Logf("alternative take %d %+v", c.take, b)
		record["alternative"], record["take"] = b, c.take
		if valid && preferDirectorCandidate(base, trial, join.Ref) {
			chosen = trial
		}
	}
	record["replaced"] = chosen != base
	record["result"] = chosen.Steps[join.Ref].Result
	if dir := os.Getenv("VIRAL_REPLAY_OUTPUT"); dir != "" {
		if err = os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
		key := filepath.Join(dir, strings.TrimSuffix(filepath.Base(manifest), ".json"))
		raw, e := os.ReadFile(filepath.Join(st.BaseDir, strings.TrimPrefix(chosen.Final[0].URL, "/storage/")))
		if e != nil {
			t.Fatal(e)
		}
		if err = os.WriteFile(key+".mp4", raw, 0600); err != nil {
			t.Fatal(err)
		}
		data, e := json.MarshalIndent(record, "", "  ")
		if e != nil {
			t.Fatal(e)
		}
		if err = os.WriteFile(key+".json", data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	t.Log("selected alternative", chosen != base)
}

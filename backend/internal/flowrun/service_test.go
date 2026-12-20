package flowrun

import (
	"bytes"
	"context"
	"database/sql"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"math/rand"
	"os"
	"strings"
	"testing"
	"time"

	"creator-backend/internal/agent"
	"creator-backend/internal/config"
	"creator-backend/internal/db"
	"creator-backend/internal/rustai"
	"creator-backend/internal/storage"
)

// Run migrations only on an explicitly configured disposable database. Use demo tools with an empty key.
type testEnv struct {
	t     *testing.T
	db    *sql.DB
	svc   *Service
	eng   *agent.Engine
	uid   int64
	root  context.Context
	stop  context.CancelFunc
	slow  time.Duration
	costs float64
}

func newEnv(t *testing.T) *testEnv {
	t.Helper()
	name := os.Getenv("DB_DATABASE")
	if name != "creator_test" && !strings.HasPrefix(name, "creator_test_") {
		t.Skip("flowrun integration tests require a disposable DB_DATABASE=creator_test_*")
	}
	cfg := config.Load()
	if cfg.DBDatabase != name {
		t.Fatal("unexpected flowrun test database")
	}
	cfg.MigrationsDir = "../../database/migrations"
	sqlDB, err := db.Open(cfg)
	if err != nil {
		t.Skipf("no database: %v", err)
	}
	if err := db.Migrate(context.Background(), sqlDB, cfg.MigrationsDir); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	store := storage.New(t.TempDir(), 20<<20)
	eng := &agent.Engine{Cfg: &config.Config{AIProvider: "mock"}, DB: sqlDB, Storage: store, RustAI: rustai.NewClient("", "")}
	env := &testEnv{t: t, db: sqlDB, eng: eng, uid: 990000 + rand.Int63n(9999)}
	env.svc = NewService(sqlDB, eng, store)
	env.svc.Instance = fmt.Sprintf("test-%d", env.uid)
	env.svc.Runner.Tool = func(ctx context.Context, tool string, args map[string]any, refs []agent.Reference, progress func(string, int)) (map[string]any, error) {
		if env.slow > 0 {
			select {
			case <-time.After(env.slow):
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		}
		res, err := eng.RunHeadless(ctx, env.uid, "", &agent.StreamRequest{References: refs}, tool, args, progress)
		if err == nil && env.costs > 0 {
			res["cost_usd"] = env.costs
		}
		return res, err
	}
	env.root, env.stop = context.WithCancel(context.Background())
	env.svc.Start(env.root)
	t.Cleanup(func() {
		env.svc.Shutdown()
		env.stop()
		bg := context.Background()
		_, _ = sqlDB.ExecContext(bg, `DELETE s FROM ai_flow_run_steps s JOIN ai_flow_runs r ON r.id=s.run_id WHERE r.user_id=?`, env.uid)
		_, _ = sqlDB.ExecContext(bg, `DELETE i FROM ai_flow_run_items i JOIN ai_flow_runs r ON r.id=i.run_id WHERE r.user_id=?`, env.uid)
		_, _ = sqlDB.ExecContext(bg, `DELETE FROM ai_flow_runs WHERE user_id=?`, env.uid)
		_, _ = sqlDB.ExecContext(bg, `DELETE FROM ai_assets WHERE user_id=?`, env.uid)
		sqlDB.Close()
	})
	return env
}

func (e *testEnv) photo(i int) Value {
	img := image.NewNRGBA(image.Rect(0, 0, 90, 120))
	for y := 0; y < 120; y++ {
		for x := 0; x < 90; x++ {
			img.SetNRGBA(x, y, color.NRGBA{R: uint8(30 + x + i*10), G: uint8(40 + y), B: 100, A: 255})
		}
	}
	var buf bytes.Buffer
	_ = png.Encode(&buf, img)
	sf, err := e.svc.Storage.SaveBytes(buf.Bytes(), "png", "image/png", "p.png", "uploads")
	if err != nil {
		e.t.Fatal(err)
	}
	_, _ = e.db.Exec(`INSERT INTO ai_assets (user_id, type, source, filename, mime_type, file_size, width, height, url) VALUES (?, 'image', 'upload', 'p.png', 'image/png', 1, 90, 120, ?)`, e.uid, sf.URL)
	return Value{Kind: "image", URL: sf.URL, Width: 90, Height: 120}
}

func lockGraph() Graph {
	return Graph{
		Version: 1,
		Slots:   []Slot{{Key: "photo", Kind: "image", List: true}},
		Fanout:  []string{"photo"},
		Nodes: []Node{
			{Ref: "n1", Tool: "edit_image", Args: map[string]any{"mode": "edit", "raw": true, "instruction": "Keep ONLY the hair. Replace everything else with flat pure green #00FF00."}, Inputs: []Input{{Arg: "image", From: "slot:photo"}}},
			{Ref: "n2", Tool: "key_mask", Inputs: []Input{{Arg: "image", From: "node:n1"}}},
			{Ref: "n3", Tool: "place_on_screen", Args: map[string]any{"color": "green"}, Inputs: []Input{{Arg: "image", From: "slot:photo"}, {Arg: "mask", From: "node:n2"}}},
			{Ref: "n0", Tool: "prompt_template", Args: map[string]any{"template": "a calm woman"}},
			{Ref: "n4", Tool: "edit_image", TextKey: "instruction", Args: map[string]any{"mode": "edit", "raw": true, "instruction": "Repaint ALL the green areas: {1}"},
				Inputs: []Input{{Arg: "image", From: "node:n3"}, {Arg: "reference_images", Multi: true, From: "slot:photo"}, {Arg: "prompt_in", From: "node:n0"}}},
			{Ref: "n5", Tool: "mask_adjust", Args: map[string]any{"grow": -3.0, "feather": 2.0}, Inputs: []Input{{Arg: "image", From: "node:n2"}}},
			{Ref: "n6", Tool: "composite", Args: map[string]any{"size": "overlay", "align_min": 0.3}, Retry: &Retry{From: "n4", Max: 1},
				Inputs: []Input{{Arg: "base", From: "node:n4"}, {Arg: "overlay", From: "slot:photo"}, {Arg: "mask", From: "node:n5"}}},
		},
		Outputs: map[string]string{"final": "node:n6"},
	}
}

func (e *testEnv) create(n int, maxCost float64) int64 {
	e.t.Helper()
	bind := map[string][]Value{}
	for i := 0; i < n; i++ {
		bind["photo"] = append(bind["photo"], e.photo(i))
	}
	id, est, err := e.svc.Create(context.Background(), e.uid, &CreateRequest{AppID: "test", Title: "t", Graph: lockGraph(), Bindings: bind, MaxCost: maxCost})
	if err != nil {
		e.t.Fatalf("create: %v", err)
	}
	if est.Items != n || est.PerItemUSD < 0.09 {
		e.t.Fatalf("estimate %+v", est)
	}
	return id
}

func (e *testEnv) status(id int64) (run string, items map[string]int) {
	_ = e.db.QueryRow(`SELECT status FROM ai_flow_runs WHERE id=?`, id).Scan(&run)
	items = map[string]int{}
	rows, _ := e.db.Query(`SELECT status, COUNT(*) FROM ai_flow_run_items WHERE run_id=? GROUP BY status`, id)
	for rows.Next() {
		var s string
		var c int
		_ = rows.Scan(&s, &c)
		items[s] = c
	}
	rows.Close()
	return
}

func TestServiceRunRerunAndReview(t *testing.T) {
	env := newEnv(t)
	id := env.create(3, 0)
	if !env.svc.Wait(id, 20*time.Second) {
		t.Fatal("run did not finish")
	}
	run, items := env.status(id)
	if run != "done" || items["done"] != 3 {
		t.Fatalf("run %s items %v", run, items)
	}
	var itemID int64
	_ = env.db.QueryRow(`SELECT id FROM ai_flow_run_items WHERE run_id=? AND item_index=1`, id).Scan(&itemID)
	if steps := env.svc.Steps(context.Background(), itemID); len(steps) != 7 {
		t.Fatalf("expected 7 steps, got %d", len(steps))
	}
	// Rerun item two from inpainting with overrides. Only n4 and n6 need new steps.
	if err := env.svc.RerunItem(context.Background(), env.uid, id, 1, "n4", map[string]map[string]any{"n4": {"instruction": "Repaint ALL the green areas again: {1}"}}); err != nil {
		t.Fatal(err)
	}
	if !env.svc.Wait(id, 20*time.Second) {
		t.Fatal("rerun did not finish")
	}
	all := env.svc.AllSteps(context.Background(), itemID)
	cur := env.svc.Steps(context.Background(), itemID)
	if len(all) != 9 || len(cur) != 7 {
		t.Fatalf("rerun should add 2 steps and supersede 2: all=%d current=%d", len(all), len(cur))
	}
	for _, s := range cur {
		if s.Ref == "n4" && s.Args["instruction"] != "Repaint ALL the green areas again: a calm woman" {
			t.Fatalf("override not applied: %v", s.Args["instruction"])
		}
	}
	if err := env.svc.Review(context.Background(), env.uid, id, 1, "approved"); err != nil {
		t.Fatal(err)
	}
	if err := env.svc.Cancel(context.Background(), env.uid+1, id); err != ErrNotFound {
		t.Fatalf("other users must not touch the run: %v", err)
	}
}

func TestServiceInterruptAndResume(t *testing.T) {
	env := newEnv(t)
	env.slow = 150 * time.Millisecond
	id := env.create(2, 0)
	time.Sleep(400 * time.Millisecond)
	env.svc.Shutdown()
	env.svc.Wait(id, 5*time.Second)
	run, items := env.status(id)
	if run != "interrupted" || items["queued"] == 0 {
		t.Fatalf("after shutdown: run %s items %v", run, items)
	}
	var kept int
	_ = env.db.QueryRow(`SELECT COUNT(*) FROM ai_flow_run_steps WHERE run_id=? AND status='done'`, id).Scan(&kept)
	if kept == 0 {
		t.Fatal("finished steps should be kept")
	}
	// A fresh root context should resume runs under an hour old without repeating completed steps.
	_, _ = env.db.Exec(`UPDATE ai_flow_runs SET status='running' WHERE id=?`, id) // Simulate an abrupt process exit.
	env.slow = 0
	env.svc.Start(context.Background())
	if !env.svc.Wait(id, 20*time.Second) {
		t.Fatal("resumed run did not finish")
	}
	run, items = env.status(id)
	if run != "done" || items["done"] != 2 {
		t.Fatalf("after resume: run %s items %v", run, items)
	}
	var dupN1 int
	_ = env.db.QueryRow(`SELECT COUNT(*) FROM ai_flow_run_steps WHERE run_id=? AND ref='n1' AND status='done'`, id).Scan(&dupN1)
	if dupN1 > 2 {
		t.Fatalf("finished steps must not rerun on resume: n1 ran %d times", dupN1)
	}
}

func TestServiceCancelAndBudget(t *testing.T) {
	env := newEnv(t)
	env.slow = 200 * time.Millisecond
	id := env.create(2, 0)
	time.Sleep(250 * time.Millisecond)
	if err := env.svc.Cancel(context.Background(), env.uid, id); err != nil {
		t.Fatal(err)
	}
	env.svc.Wait(id, 5*time.Second)
	if run, _ := env.status(id); run != "cancelled" {
		t.Fatalf("cancel: %s", run)
	}

	env.slow = 0
	env.costs = 0.05
	id2 := env.create(2, 0.12) // Two edits cost about 0.1 per item. The second item exceeds the cap.
	env.svc.Wait(id2, 20*time.Second)
	run, items := env.status(id2)
	if run != "budget" || items["queued"] == 0 {
		t.Fatalf("budget stop: run %s items %v", run, items)
	}
	if err := env.svc.Resume(context.Background(), env.uid, id2, 5); err != nil {
		t.Fatal(err)
	}
	env.svc.Wait(id2, 20*time.Second)
	if run, items := env.status(id2); run != "done" || items["done"] != 2 {
		t.Fatalf("after raising the cap: run %s items %v", run, items)
	}
}

func TestServiceRejectsForeignRefs(t *testing.T) {
	env := newEnv(t)
	for _, u := range []string{"http://169.254.169.254/latest", "/storage/uploads/not-mine.png", "/storage/private/x.png", fmt.Sprintf("/storage/private/talents/%d/a.png", 1)} {
		_, _, err := env.svc.Create(context.Background(), env.uid, &CreateRequest{Graph: lockGraph(), Bindings: map[string][]Value{"photo": {{Kind: "image", URL: u}}}})
		if err == nil {
			t.Fatalf("ref %s should be refused", u)
		}
	}
}

func TestConfirmedCreditsGuard(t *testing.T) {
	e := newEnv(t)
	req := &CreateRequest{AppID: "viral-video", Graph: lockGraph(), Bindings: map[string][]Value{"photo": {e.photo(0)}}, DryRun: true}
	id, quote, err := e.svc.Create(context.Background(), e.uid, req)
	if id != 0 || err != nil || quote.Credits <= 0 {
		t.Fatalf("dry run %d %+v %v", id, quote, err)
	}
	cap := quote.Credits - 1
	req.DryRun, req.MaxCredits = false, &cap
	id, _, err = e.svc.Create(context.Background(), e.uid, req)
	if id != 0 || err == nil || !strings.Contains(err.Error(), "价格已变更") {
		t.Fatalf("stale estimate charged %d %v", id, err)
	}
	var count int
	if err := e.db.QueryRow("SELECT count(*) FROM ai_flow_runs WHERE user_id=?", e.uid).Scan(&count); err != nil || count != 0 {
		t.Fatalf("unexpected writes: %d %v", count, err)
	}
}

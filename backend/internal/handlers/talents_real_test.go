package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/jpeg"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"creator-backend/internal/agent"
	"creator-backend/internal/config"
	"creator-backend/internal/db"
	"creator-backend/internal/flowrun"
	"creator-backend/internal/pubid"
	"creator-backend/internal/rustai"
	"creator-backend/internal/storage"
)

// A real person's photos come from the library by a server-side copy, and their front
// candidates are generated from those photos, never from an invented text description.
func TestRealTalentFrontFromPhotos(t *testing.T) {
	cfg := config.Load()
	cfg.MigrationsDir = "../../database/migrations"
	cfg.AuthMode = "mock"
	sqlDB, err := db.Open(cfg)
	if err != nil {
		t.Skipf("no database: %v", err)
	}
	defer sqlDB.Close()
	if err := db.Migrate(context.Background(), sqlDB, cfg.MigrationsDir); err != nil {
		t.Fatal(err)
	}
	store := storage.New(t.TempDir(), 40<<20)
	store.SetSignKey("talent-real-test")
	eng := &agent.Engine{Cfg: &config.Config{AIProvider: "mock"}, DB: sqlDB, Storage: store, RustAI: rustai.NewClient("", "")}
	flows := flowrun.NewService(sqlDB, eng, store)
	flows.KeyFunc = func(context.Context, int64) string { return "" } // demo mode: never a paid call
	flows.Instance = fmt.Sprintf("test-talents-real-%d", time.Now().UnixNano())
	cfg.AIRateLimitMin, cfg.AIRateLimitHour = 0, 0 // In-process fixture without a Redis client.
	app := &App{Cfg: cfg, DB: sqlDB, Storage: store, Agent: eng, Flows: flows}
	flows.AfterItem = app.TalentAfterItem
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	flows.Start(ctx)
	ts := httptest.NewServer(app.Handler())
	defer ts.Close()
	uid := 960000 + rand.Int63n(9999)
	defer func() {
		_, _ = sqlDB.Exec(`DELETE a FROM ai_talent_assets a JOIN ai_talents t ON t.id=a.talent_id WHERE t.user_id=?`, uid)
		_, _ = sqlDB.Exec(`DELETE FROM ai_talents WHERE user_id=?`, uid)
		_, _ = sqlDB.Exec(`DELETE s FROM ai_flow_run_steps s JOIN ai_flow_runs r ON r.id=s.run_id WHERE r.user_id=?`, uid)
		_, _ = sqlDB.Exec(`DELETE i FROM ai_flow_run_items i JOIN ai_flow_runs r ON r.id=i.run_id WHERE r.user_id=?`, uid)
		_, _ = sqlDB.Exec(`DELETE FROM ai_flow_runs WHERE user_id=?`, uid)
		_, _ = sqlDB.Exec(`DELETE FROM ai_assets WHERE user_id=?`, uid)
	}()
	call := func(method, path string, body any) (int, map[string]any) {
		t.Helper()
		b, _ := json.Marshal(body)
		req, _ := http.NewRequest(method, ts.URL+path, bytes.NewReader(b))
		req.Header.Set("X-User-Id", pubid.Encode(uid))
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var env struct {
			Message string         `json:"message"`
			Data    map[string]any `json:"data"`
		}
		_ = json.NewDecoder(resp.Body).Decode(&env)
		if env.Data == nil {
			env.Data = map[string]any{}
		}
		env.Data["_message"] = env.Message
		return resp.StatusCode, env.Data
	}

	code, tal := call("POST", "/api/talents", map[string]any{"name": "Lin", "source": "real", "attributes": map[string]any{"age": "25–35 岁"},
		"consent": map[string]any{"third_party_ai_processing": true}})
	if code != 201 {
		t.Fatalf("create real talent: %d %v", code, tal["_message"])
	}
	tid := fmt.Sprint(tal["id"])

	// Without photos there is nothing to draw the person from: refuse instead of inventing one.
	if code, m := call("POST", "/api/talents/"+tid+"/generate", map[string]any{"kind": "candidates"}); code != 422 || !strings.Contains(fmt.Sprint(m["_message"]), "原始照片") {
		t.Fatalf("real talent without photos: %d %v", code, m["_message"])
	}

	// A library photo is copied on the server.
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 60, 80)), nil); err != nil {
		t.Fatal(err)
	}
	sf, err := store.SaveBytes(buf.Bytes(), "jpg", "image/jpeg", "me.jpg", "uploads")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := sqlDB.Exec(`INSERT INTO ai_assets (user_id, type, source, filename, mime_type, file_size, width, height, url) VALUES (?, 'image', 'upload', 'me.jpg', 'image/jpeg', 1, 60, 80, ?)`, uid, sf.URL); err != nil {
		t.Fatal(err)
	}
	if code, m := call("POST", "/api/talents/"+tid+"/assets/attach", map[string]any{"url": sf.URL, "view": "source_photo", "status": "approved"}); code != 201 {
		t.Fatalf("attach library photo: %d %v", code, m["_message"])
	}
	_, got := call("GET", "/api/talents/"+tid, nil)
	assets := got["assets"].([]any)
	if len(assets) != 1 || assets[0].(map[string]any)["view"] != "source_photo" || assets[0].(map[string]any)["status"] != "approved" {
		t.Fatalf("attached photo: %v", assets)
	}

	// New and edited profiles use the same fields and must round trip through GET.
	attrs := map[string]any{"age": "10 岁", "gender": "女", "heritage": "自填地区", "skin_tone": "中等", "body_type": "健美"}
	if code, _ := call("PUT", "/api/talents/"+tid, map[string]any{"attributes": attrs}); code != 200 {
		t.Fatalf("update profile: %d", code)
	}
	_, got = call("GET", "/api/talents/"+tid, nil)
	for k, want := range attrs {
		if got["attributes"].(map[string]any)[k] != want {
			t.Fatalf("missing profile attribute %s", k)
		}
	}

	// Marking the only source photo as the front used to make regeneration impossible.
	photoID := fmt.Sprint(assets[0].(map[string]any)["id"])
	if code, _ := call("PUT", "/api/talents/"+tid+"/assets/"+photoID, map[string]any{"view": "front", "is_canonical": true}); code != 200 {
		t.Fatalf("promote source to front: %d", code)
	}

	// Text an earlier text-only run made up is replaced by what the photos show.
	tidInt, _ := pubid.Parse(tid)
	if _, err := sqlDB.Exec(`UPDATE ai_talents SET identity_spec='invented stranger' WHERE id=?`, tidInt); err != nil {
		t.Fatal(err)
	}
	// Front candidates follow the photo (the explicit kind; plain "candidates" is routed the same way).
	code, m := call("POST", "/api/talents/"+tid+"/generate", map[string]any{"kind": "front_from_photos"})
	if code != 201 {
		t.Fatalf("generate from photos: %d %v", code, m["_message"])
	}
	runID, _ := pubid.Parse(fmt.Sprint(m["run_id"]))
	if !flows.Wait(runID, 30*time.Second) {
		t.Fatal("generation did not finish")
	}
	var graph string
	if err := sqlDB.QueryRow(`SELECT graph_json FROM ai_flow_runs WHERE id=?`, runID).Scan(&graph); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(graph, `"analyze_image"`) || !strings.Contains(graph, `"slot:photo"`) || strings.Contains(graph, `"generate_text"`) {
		t.Fatalf("real talent must use the photo graph: %s", graph)
	}
	if !strings.Contains(graph, "low bun") || !strings.Contains(graph, "original hairline") || strings.Contains(graph, "10 岁") {
		t.Fatal("standard studio hair must be applied without changing the age shown in the reference photo")
	}
	_, got = call("GET", "/api/talents/"+tid, nil)
	fronts := 0
	for _, a := range got["assets"].([]any) {
		if a.(map[string]any)["view"] == "front" && a.(map[string]any)["status"] == "candidate" {
			fronts++
		}
	}
	if fronts != 4 {
		t.Fatalf("expected 4 front candidates from the photo, got %d", fronts)
	}
	if spec := fmt.Sprint(got["identity_spec"]); spec == "invented stranger" || strings.TrimSpace(spec) == "" {
		t.Fatalf("an unedited invented description must be replaced from the photos: %q", spec)
	}

	// An explicitly selected photo takes priority even if it is older than the last four uploads.
	var first string
	for i := 0; i < 5; i++ {
		code, attached := call("POST", "/api/talents/"+tid+"/assets/attach", map[string]any{"url": sf.URL, "view": "source_photo", "status": "approved"})
		if code != 201 {
			t.Fatalf("attach: %d %v", code, attached["_message"])
		}
		if i == 0 {
			first = fmt.Sprint(attached["id"])
		}
	}
	preferred, _ := pubid.Parse(first)
	selected, err := app.talentSourcePhotos(ctx, tidInt, preferred, 4)
	if err != nil || len(selected) != 4 || selected[0].View != "source_photo" || selected[1].View != "front" || selected[0].TalentID.Int64() != tidInt {
		t.Fatalf("selected upload must precede the canonical front: %+v %v", selected, err)
	}
	var preferredURL string
	if err := sqlDB.QueryRow("SELECT url FROM ai_talent_assets WHERE id=?", preferred).Scan(&preferredURL); err != nil || selected[0].URL != preferredURL {
		t.Fatal("the first image was not the selected upload")
	}
	if refs, err := app.talentSourcePhotos(ctx, tidInt, 0, 4); err != nil || len(refs) != 4 || refs[0].View != "front" {
		t.Fatal("the canonical upload must lead when no photo is selected")
	}
	if code, _ := call("PUT", "/api/talents/"+tid+"/assets/"+first, map[string]any{"status": "rejected"}); code != 200 {
		t.Fatalf("reject upload: %d", code)
	}
	candidate := fmt.Sprint(got["assets"].([]any)[0].(map[string]any)["id"])
	if code, _ := call("PUT", "/api/talents/"+tid+"/assets/"+candidate, map[string]any{"is_canonical": true}); code != 200 {
		t.Fatalf("approve candidate: %d", code)
	}
	for _, invalid := range []string{first, candidate, pubid.Encode(preferred + 999999)} {
		if code, _ := call("POST", "/api/talents/"+tid+"/generate", map[string]any{"kind": "front_from_photos", "reference_asset_id": invalid, "dry_run": true}); code != 422 {
			t.Fatalf("never substitute another image for an invalid, rejected or generated reference: %d", code)
		}
	}
	// Model-generated portraits are already in our CDN. Store the reference
	// without a second file and keep the uploaded photos private.
	const cdn = "https://cdn.example.com/storage/generated/fixture-front.jpg"
	if _, err = sqlDB.Exec(`INSERT INTO ai_assets (user_id, type, source, filename, width, height, url)
		VALUES (?, 'image', 'ai_generated', 'fixture-front.jpg', 768, 1024, ?)`, uid, cdn); err != nil {
		t.Fatal(err)
	}
	value := flowrun.Value{Kind: "image", URL: cdn}
	if _, err = app.generatedTalentFile(ctx, uid+1, tidInt, "image", value); err == nil {
		t.Fatal("another account's image must not be accepted")
	}
	app.saveTalentResults(ctx, flowrun.RunInfo{ID: 12345, UserID: uid, Meta: map[string]any{"kind": "candidates"}},
		tidInt, nil, &flowrun.ItemResult{Final: []flowrun.Value{value}})
	code, got = call("GET", "/api/talents/"+tid, nil)
	last := got["assets"].([]any)[0].(map[string]any)
	if code != 200 || last["url"] != cdn || last["display_url"] != cdn || last["width"] != float64(768) || last["height"] != float64(1024) {
		t.Fatalf("expected CDN result with original dimensions: %v", last)
	}
	if code, _ = call("PUT", "/api/talents/"+tid+"/assets/"+fmt.Sprint(last["id"]), map[string]any{"is_canonical": true}); code != 200 {
		t.Fatal("cannot select CDN reference")
	}
	_, got = call("GET", "/api/talents/"+tid, nil)
	if got["cover_url"] != cdn || got["cover_display_url"] != cdn || got["views"].(map[string]any)["front"] != cdn {
		t.Error("selected front did not use CDN")
	}

}

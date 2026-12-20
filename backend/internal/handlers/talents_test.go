package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"math/rand"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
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

func TestTalentConsentAndPrivateFiles(t *testing.T) {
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
	store := storage.New(t.TempDir(), 20<<20)
	store.SetSignKey("talent-test")
	eng := &agent.Engine{Cfg: &config.Config{AIProvider: "mock"}, DB: sqlDB, Storage: store, RustAI: rustai.NewClient("", "")}
	cfg.AIRateLimitMin, cfg.AIRateLimitHour = 0, 0 // In-process fixture without a Redis client.
	app := &App{Cfg: cfg, DB: sqlDB, Storage: store, Agent: eng}
	ts := httptest.NewServer(app.Handler())
	defer ts.Close()
	uid := 980000 + rand.Int63n(9999)
	defer func() {
		_, _ = sqlDB.Exec(`DELETE a FROM ai_talent_assets a JOIN ai_talents t ON t.id=a.talent_id WHERE t.user_id=?`, uid)
		_, _ = sqlDB.Exec(`DELETE FROM ai_talents WHERE user_id=?`, uid)
	}()

	call := func(method, path string, body any) (int, map[string]any) {
		t.Helper()
		var rd *bytes.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			rd = bytes.NewReader(b)
		} else {
			rd = bytes.NewReader(nil)
		}
		req, _ := http.NewRequest(method, ts.URL+path, rd)
		req.Header.Set("X-User-Id", pubid.Encode(uid))
		req.Header.Set("Content-Type", "application/json")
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
			env.Data = map[string]any{"message": env.Message}
		}
		return resp.StatusCode, env.Data
	}

	// 真人模特没有授权 → 拒绝；授权不含第三方 AI 处理同意 → 拒绝
	if code, _ := call("POST", "/api/talents", map[string]any{"name": "Ava", "source": "real"}); code != 422 {
		t.Fatalf("real talent without consent: %d", code)
	}
	simple := map[string]any{"third_party_ai_processing": true}
	code, simpleTalent := call("POST", "/api/talents", map[string]any{"name": "Kei", "source": "real", "consent": simple})
	if code != 201 || simpleTalent["consent_state"] != "valid" || simpleTalent["consent_expires_at"] != nil {
		t.Fatalf("checkbox consent: %d %v", code, simpleTalent)
	}
	simpleID, _ := pubid.Decode(simpleTalent["id"].(string))
	tomorrow := time.Now().AddDate(0, 0, 30).Format("2006-01-02")
	if code, _ := call("POST", "/api/talents", map[string]any{"name": "Ava", "source": "real", "consent": map[string]any{"scope": []string{"ecommerce"}, "expires_at": tomorrow}}); code != 422 {
		t.Fatalf("consent without AI processing: %d", code)
	}
	code, tal := call("POST", "/api/talents", map[string]any{"name": "Ava", "source": "real", "identity_spec": "oval face",
		"consent": map[string]any{"scope": []string{"ecommerce", "ads"}, "third_party_ai_processing": true, "expires_at": tomorrow}})
	if code != 201 || tal["consent_state"] != "valid" {
		t.Fatalf("create real talent: %d %v", code, tal)
	}
	tidHash, _ := tal["id"].(string)
	tid, ok := pubid.Decode(tidHash)
	if !ok {
		t.Fatalf("talent id must be a public id: %v", tal["id"])
	}

	// 上传照片 → 私有目录（对外 id 目录）+ 签名链接
	img := image.NewRGBA(image.Rect(0, 0, 30, 40))
	for i := range img.Pix {
		img.Pix[i] = 200
	}
	img.Set(1, 1, color.RGBA{1, 2, 3, 255})
	var jb bytes.Buffer
	_ = jpeg.Encode(&jb, img, nil)
	var mb bytes.Buffer
	mw := multipart.NewWriter(&mb)
	_ = mw.WriteField("view", "source_photo")
	fw, _ := mw.CreateFormFile("file", "p.jpg")
	_, _ = fw.Write(jb.Bytes())
	_ = mw.Close()
	req, _ := http.NewRequest("POST", fmt.Sprintf("%s/api/talents/%s/assets", ts.URL, tidHash), &mb)
	req.Header.Set("X-User-Id", pubid.Encode(uid))
	req.Header.Set("Content-Type", mw.FormDataContentType())
	resp, err := http.DefaultClient.Do(req)
	if err != nil || resp.StatusCode != 201 {
		t.Fatalf("upload: %v %d", err, resp.StatusCode)
	}
	var up struct {
		Data struct {
			URL string `json:"url"`
		} `json:"data"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&up)
	resp.Body.Close()
	if !strings.HasPrefix(up.Data.URL, "/storage/private/talents/"+tidHash+"/") || !strings.Contains(up.Data.URL, "?sig=") {
		t.Fatalf("upload should return a signed private url in the public-id directory: %s", up.Data.URL)
	}
	get := func(u string) int {
		r, err := http.Get(ts.URL + u)
		if err != nil {
			t.Fatal(err)
		}
		r.Body.Close()
		return r.StatusCode
	}
	if c := get(up.Data.URL + "&width=20"); c != 200 {
		t.Fatalf("signed preview: %d", c)
	}
	if c := get(strings.Split(up.Data.URL, "?")[0] + "?width=20"); c != 403 {
		t.Fatalf("unsigned preview: %d", c)
	}
	if c := get(up.Data.URL); c != 200 {
		t.Fatalf("signed url: %d", c)
	}
	if c := get(strings.Split(up.Data.URL, "?")[0]); c != 403 {
		t.Fatalf("unsigned private url should be 403, got %d", c)
	}
	if c := get("/storage/private/talents/" + tidHash + "/"); c == 200 {
		t.Fatalf("directory listing must not work")
	}
	// 早期文件在数字目录下：照样能签名、访问，归属校验也认
	legacy, err := store.SaveBytes(jb.Bytes(), "jpg", "image/jpeg", "old.jpg", storage.LegacyTalentDir(tid))
	if err != nil || !strings.HasPrefix(legacy.URL, fmt.Sprintf("/storage/private/talents/%d/", tid)) {
		t.Fatalf("legacy file: %v %v", err, legacy)
	}
	if c := get(store.SignPrivateURL(legacy.URL)); c != 200 {
		t.Fatalf("signed legacy url: %d", c)
	}
	plainHash := strings.Split(up.Data.URL, "?")[0]
	if code, m := call("POST", "/api/storage/sign", map[string]any{"urls": []string{legacy.URL, plainHash, "/storage/private/talents/" + pubid.Encode(tid+1) + "/x.jpg"}}); code != 200 {
		t.Fatalf("sign: %d %v", code, m)
	} else {
		urls, _ := m["urls"].(map[string]any)
		if urls[legacy.URL] != store.SignPrivateURL(legacy.URL) || urls[plainHash] != up.Data.URL || len(urls) != 2 {
			t.Fatalf("sign should cover both directory layouts of my talent only: %v", urls)
		}
	}
	// 接口里不出现自增 id
	if _, m := call("GET", "/api/talents/"+tidHash, nil); m["id"] != tidHash {
		t.Fatalf("get by public id: %v", m["id"])
	} else if b, _ := json.Marshal(m); strings.Contains(string(b), fmt.Sprintf(`"id":%d`, tid)) || strings.Contains(string(b), fmt.Sprintf("talents/%d/", tid)) {
		t.Fatalf("talent json leaks the database id: %s", b)
	}
	if code, m := call("GET", fmt.Sprintf("/api/talents/%d", tid), nil); code != 200 || m["id"] != tidHash {
		t.Fatalf("legacy numeric path id should still work: %d %v", code, m["id"])
	}

	// 改身份描述 → spec_version +1
	if _, m := call("PUT", "/api/talents/"+tidHash, map[string]any{"identity_spec": "oval face, freckles"}); m["spec_version"].(float64) != 2 {
		t.Fatalf("spec_version should bump: %v", m["spec_version"])
	}

	// 授权到期 → 扫描停用 → 链接 410、生成被拦
	_, _ = sqlDB.Exec(`UPDATE ai_talents SET consent_expires_at=NOW() - INTERVAL 1 MINUTE WHERE id=?`, tid)
	ctx, cancel := context.WithCancel(context.Background())
	go app.SweepTalentConsent(ctx)
	time.Sleep(300 * time.Millisecond)
	cancel()
	if _, err := eng.LoadTalent(context.Background(), uid, simpleID); err != nil {
		t.Fatalf("sweeper disabled checked consent: %v", err)
	}
	if _, m := call("GET", "/api/talents/"+tidHash, nil); m["status"] != "disabled" || m["consent_state"] != "expired" {
		t.Fatalf("sweeper should disable: %v %v", m["status"], m["consent_state"])
	}
	if c := get(up.Data.URL); c != 410 {
		t.Fatalf("expired talent file should be 410, got %d", c)
	}
	if c := get(up.Data.URL + "&width=20"); c != 410 {
		t.Fatalf("revoked cached preview: %d", c)
	}
	if c := get(store.SignPrivateURL(legacy.URL)); c != 410 {
		t.Fatalf("expired talent legacy-dir file should be 410, got %d", c)
	}
	if _, err := eng.LoadTalent(context.Background(), uid, tid); err == nil {
		t.Fatal("expired talent must not be usable for generation")
	}
	if code, _ := call("PUT", "/api/talents/"+tidHash, map[string]any{"status": "active"}); code != 422 {
		t.Fatalf("re-activating without new consent should fail: %d", code)
	}
	// 续签授权 → 恢复
	if _, m := call("PUT", "/api/talents/"+tidHash, map[string]any{"consent": simple}); m["status"] != "active" || m["consent_expires_at"] != nil || get(up.Data.URL) != 200 {
		t.Fatalf("renewed consent should re-enable: %v", m["status"])
	}
	if code, m := call("DELETE", "/api/talents/"+tidHash, nil); code != 200 || m["id"] != tidHash {
		t.Fatalf("delete: %d %v", code, m)
	}
	if c := get(up.Data.URL); c == 200 {
		t.Fatalf("deleted talent files must be gone")
	}
	for _, dir := range store.TalentDiskDirs(tid) {
		if _, err := os.Stat(dir); !os.IsNotExist(err) {
			t.Fatalf("talent directory %s should be removed: %v", dir, err)
		}
	}
}

// 演示模式下走完模特库生成：AI 模特 → 4 张正面候选（自动写入身份描述）→ 设为正面基准 → 生成 2 个视图（带身份质检）→ 360° 转身视频
func TestTalentGenerationFlowDemoMode(t *testing.T) {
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
	store.SetSignKey("talent-gen-test")
	eng := &agent.Engine{Cfg: &config.Config{AIProvider: "mock"}, DB: sqlDB, Storage: store, RustAI: rustai.NewClient("", "")}
	flows := flowrun.NewService(sqlDB, eng, store)
	flows.KeyFunc = func(context.Context, int64) string { return "" }
	flows.Instance = fmt.Sprintf("test-talents-%d", time.Now().UnixNano())
	cfg.AIRateLimitMin, cfg.AIRateLimitHour = 0, 0 // In-process fixture without a Redis client.
	app := &App{Cfg: cfg, DB: sqlDB, Storage: store, Agent: eng, Flows: flows}
	flows.AfterItem = app.TalentAfterItem
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	flows.Start(ctx)
	ts := httptest.NewServer(app.Handler())
	defer ts.Close()
	uid := 970000 + rand.Int63n(9999)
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
	runAndWait := func(tid int64, body map[string]any) {
		t.Helper()
		code, m := call("POST", fmt.Sprintf("/api/talents/%s/generate", pubid.Encode(tid)), body)
		if code != 201 {
			t.Fatalf("generate %v: %d %v", body["kind"], code, m["_message"])
		}
		runID, ok := pubid.Parse(fmt.Sprint(m["run_id"]))
		if !ok || len(fmt.Sprint(m["run_id"])) != pubid.Len {
			t.Fatalf("run_id must be a public id: %v", m["run_id"])
		}
		if !flows.Wait(runID, 30*time.Second) {
			t.Fatal("generation did not finish")
		}
	}
	_, tal := call("POST", "/api/talents", map[string]any{"name": "Nia", "source": "ai", "attributes": map[string]any{"gender": "female", "age": "30s"}})
	tid, _ := pubid.Parse(fmt.Sprint(tal["id"]))

	runAndWait(tid, map[string]any{"kind": "candidates", "brief": "warm, elegant, West African heritage"})
	_, got := call("GET", fmt.Sprintf("/api/talents/%d", tid), nil)
	assets := got["assets"].([]any)
	if len(assets) != 4 || !strings.Contains(got["identity_spec"].(string), "West African") {
		t.Fatalf("candidates: %d assets, spec %q", len(assets), got["identity_spec"])
	}
	front := assets[0].(map[string]any)
	if front["view"] != "front" || front["status"] != "candidate" || !strings.Contains(front["url"].(string), "/storage/private/talents/"+pubid.Encode(tid)+"/") {
		t.Fatalf("candidate asset: %v", front)
	}
	if rid, _ := front["run_id"].(string); len(rid) != pubid.Len {
		t.Fatalf("asset run_id must be a public id: %v", front["run_id"])
	}
	fid, _ := front["id"].(string)
	if code, _ := call("PUT", fmt.Sprintf("/api/talents/%s/assets/%s", pubid.Encode(tid), fid), map[string]any{"is_canonical": true}); code != 200 {
		t.Fatalf("set canonical: %d", code)
	}
	_, got = call("GET", fmt.Sprintf("/api/talents/%d", tid), nil)
	if got["status"] != "active" || got["cover_url"] == "" {
		t.Fatalf("canonical front should activate the talent and set the cover: %v %v", got["status"], got["cover_url"])
	}

	runAndWait(tid, map[string]any{"kind": "views", "views": []string{"profile_left", "back"}})
	_, got = call("GET", fmt.Sprintf("/api/talents/%d", tid), nil)
	views := map[string]map[string]any{}
	for _, a := range got["assets"].([]any) {
		m := a.(map[string]any)
		views[m["view"].(string)] = m
	}
	for _, v := range []string{"profile_left", "back"} {
		if views[v] == nil || views[v]["qa"] == nil {
			t.Fatalf("view %s missing or without QA: %v", v, views[v])
		}
	}

	runAndWait(tid, map[string]any{"kind": "video", "video_kind": "turntable"})
	_, got = call("GET", fmt.Sprintf("/api/talents/%d", tid), nil)
	found := false
	for _, a := range got["assets"].([]any) {
		if m := a.(map[string]any); m["view"] == "turntable" && m["kind"] == "video" {
			found = true
		}
	}
	if !found {
		t.Fatal("turntable video should be saved to the talent")
	}
}

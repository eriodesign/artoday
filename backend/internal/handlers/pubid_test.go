package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"math/rand"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"

	"creator-backend/internal/config"
	"creator-backend/internal/db"
	"creator-backend/internal/pubid"
	"creator-backend/internal/storage"
)

var publicIDRe = regexp.MustCompile(`^[0-9A-Za-z]{9}$`)

// Expose auto-increment IDs as nine-character base62 IDs. Accept legacy numeric IDs as input and return only public IDs.
func TestProjectIDsArePublic(t *testing.T) {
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
	uid := 940000 + rand.Int63n(9999)
	other := uid + 10000
	defer func() {
		for _, q := range []string{
			`DELETE v FROM ai_canvas_versions v JOIN ai_canvases c ON c.id=v.canvas_id JOIN ai_projects p ON p.id=c.project_id WHERE p.user_id=?`,
			`DELETE c FROM ai_canvases c JOIN ai_projects p ON p.id=c.project_id WHERE p.user_id=?`,
			`DELETE w FROM ai_workflows w JOIN ai_projects p ON p.id=w.project_id WHERE p.user_id=?`,
			`DELETE FROM ai_assets WHERE user_id=?`, `DELETE FROM ai_projects WHERE user_id=?`, `DELETE FROM ai_project_folders WHERE user_id=?`, `DELETE FROM ai_teams WHERE owner_id=?`,
		} {
			_, _ = sqlDB.Exec(q, uid)
		}
	}()
	app := &App{Cfg: cfg, DB: sqlDB, Storage: storage.New(t.TempDir(), 1<<20)}
	ts := httptest.NewServer(app.Handler())
	defer ts.Close()

	do := func(as int64, method, path string, body any, workspace ...string) (int, string, map[string]any) {
		t.Helper()
		b, _ := json.Marshal(body)
		req, _ := http.NewRequest(method, ts.URL+path, bytes.NewReader(b))
		req.Header.Set("X-User-Id", pubid.Encode(as))
		if len(workspace) > 0 {
			req.Header.Set("X-Workspace-ID", workspace[0])
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var raw bytes.Buffer
		_, _ = raw.ReadFrom(resp.Body)
		var env struct {
			Data json.RawMessage `json:"data"`
		}
		_ = json.Unmarshal(raw.Bytes(), &env)
		var m map[string]any
		if json.Unmarshal(env.Data, &m) != nil {
			var list []any
			_ = json.Unmarshal(env.Data, &list)
			m = map[string]any{"list": list}
		}
		return resp.StatusCode, raw.String(), m
	}

	code, raw, proj := do(uid, "POST", "/api/projects", map[string]any{"name": "对外 id"})
	if code != 201 {
		t.Fatalf("create: %d %s", code, raw)
	}
	hash, _ := proj["id"].(string)
	pid, ok := pubid.Decode(hash)
	if !publicIDRe.MatchString(hash) || !ok {
		t.Fatalf("project id must be a 9-char public id: %v", proj["id"])
	}
	if proj["user_id"] != pubid.Encode(uid) {
		t.Fatalf("user_id must be public: %v", proj["user_id"])
	}
	// leaks: some id field ("id" / "*_id") carries a number instead of a public id
	leaks := func(raw string) bool {
		var v any
		if json.Unmarshal([]byte(raw), &v) != nil {
			return true
		}
		return numericIDField(v)
	}
	if leaks(raw) {
		t.Fatalf("create response leaks a database id: %s", raw)
	}

	code, raw, got := do(uid, "GET", "/api/projects/"+hash, nil)
	if code != 200 || got["id"] != hash || got["name"] != "对外 id" || leaks(raw) {
		t.Fatalf("get by public id: %d %s", code, raw)
	}
	// Legacy numeric links still work and return public IDs.
	if code, _, got := do(uid, "GET", fmt.Sprintf("/api/projects/%d", pid), nil); code != 200 || got["id"] != hash {
		t.Fatalf("get by legacy id: %d %v", code, got["id"])
	}
	// Invalid IDs and projects owned by others return 404.
	for _, bad := range []string{"zzzzzzzzz", "abc", "-1", pubid.Encode(pid + 1)} {
		if code, _, _ := do(uid, "GET", "/api/projects/"+bad, nil); code != 404 {
			t.Fatalf("GET /api/projects/%s: %d", bad, code)
		}
	}
	if code, _, _ := do(other, "GET", "/api/projects/"+hash, nil); code != 404 {
		t.Fatalf("other user's project: %d", code)
	}
	code, raw, list := do(uid, "GET", "/api/projects", nil)
	if items, _ := list["list"].([]any); code != 200 || len(items) != 1 || items[0].(map[string]any)["id"] != hash || leaks(raw) {
		t.Fatalf("list: %d %s", code, raw)
	}

	t.Run("project folder lifecycle", func(t *testing.T) {
		code, raw, folder := do(uid, "POST", "/api/project-folders", map[string]any{"name": "封面"})
		fid, _ := folder["id"].(string)
		if code != 201 || !publicIDRe.MatchString(fid) || leaks(raw) {
			t.Fatalf("folder: %s", raw)
		}
		path := "/api/project-folders/" + fid
		move := "/api/projects/" + hash + "/folder"
		target := map[string]any{"folder_id": fid}
		if c, _, _ := do(other, "DELETE", path, nil); c != 404 {
			t.Fatalf("foreign delete %d", c)
		}
		if c, _, _ := do(other, "POST", "/api/projects", target); c != 404 {
			t.Fatalf("foreign folder %d", c)
		}
		if c, _, _ := do(uid, "POST", "/api/project-folders", map[string]any{"name": "   "}); c != 422 {
			t.Fatalf("empty name %d", c)
		}
		if c, _, got := do(uid, "PUT", path, map[string]any{"name": "衣服"}); c != 200 || got["name"] != "衣服" {
			t.Fatalf("rename %d %v", c, got)
		}
		if c, _, got := do(uid, "GET", "/api/project-folders", nil); c != 200 || len(got["list"].([]any)) != 1 {
			t.Fatalf("list %d %v", c, got)
		}
		for _, dest := range []any{fid, fid, nil, fid} {
			if c, raw, got := do(uid, "PUT", move, map[string]any{"folder_id": dest}); c != 200 || got["folder_id"] != dest || leaks(raw) {
				t.Fatalf("move %d %s", c, raw)
			}
		}
		if c, _, _ := do(uid, "DELETE", path, nil); c != 200 {
			t.Fatalf("delete %d", c)
		}
		if c, _, got := do(uid, "GET", "/api/projects/"+hash, nil); c != 200 || got["folder_id"] != nil {
			t.Fatalf("orphan %d %v", c, got)
		}
		if c, _, _ := do(uid, "PUT", move, target); c != 404 {
			t.Fatalf("missing folder %d", c)
		}
	})
	// Both canvas_id and project_id are public IDs. Saving accepts a public canvas_id.
	code, raw, canvas := do(uid, "GET", "/api/projects/"+hash+"/canvas", nil)
	cid, _ := canvas["id"].(string)
	if code != 200 || !publicIDRe.MatchString(cid) || canvas["project_id"] != hash || leaks(raw) {
		t.Fatalf("canvas: %d %s", code, raw)
	}
	if code, _, saved := do(uid, "POST", "/api/projects/"+hash+"/canvas/save", map[string]any{"canvas_id": cid, "canvas_json": map[string]any{"schema": "creator.board"}}); code != 200 || saved["id"] != cid {
		t.Fatalf("save canvas: %d %v", code, saved)
	}
	if code, _, c2 := do(uid, "GET", "/api/projects/"+hash+"/canvas?canvas_id="+cid, nil); code != 200 || c2["id"] != cid || c2["canvas_json"].(map[string]any)["schema"] != "creator.board" {
		t.Fatalf("canvas by public canvas_id: %d %v", code, c2)
	}

	// A stale tab cannot overwrite newer content. A timed-out save can safely retry the same snapshot.
	path := "/api/projects/" + hash + "/canvas"
	_, _, current := do(uid, "GET", path, nil)
	payload := map[string]any{"canvas_id": cid, "base_revision": current["revision"], "canvas_json": map[string]any{"title": "画布 🖼️"}}
	for i := 0; i < 2; i++ {
		if code, _, saved := do(uid, "POST", path+"/save", payload); code != 200 || saved["revision"] == nil || saved["revision"] == current["revision"] {
			t.Fatalf("guarded save %d: %d %v", i, code, saved)
		}
	}
	payload["canvas_json"] = map[string]any{"title": "stale"}
	if code, _, _ := do(uid, "POST", path+"/save", payload); code != 409 {
		t.Fatalf("stale save: %d", code)
	}
	if _, _, doc := do(uid, "GET", path, nil); doc["canvas_json"].(map[string]any)["title"] != "画布 🖼️" {
		t.Fatal("stale save changed the document")
	}

	// An asset upload accepts a public project_id in the form.
	var mb bytes.Buffer
	mw := multipart.NewWriter(&mb)
	_ = mw.WriteField("project_id", hash)
	fw, _ := mw.CreateFormFile("file", "a.png")
	_, _ = fw.Write([]byte("\x89PNG\r\n\x1a\n"))
	_ = mw.Close()
	req, _ := http.NewRequest("POST", ts.URL+"/api/assets/upload", &mb)
	req.Header.Set("X-User-Id", pubid.Encode(uid))
	req.Header.Set("Content-Type", mw.FormDataContentType())
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	var up struct {
		Data map[string]any `json:"data"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&up)
	resp.Body.Close()
	if resp.StatusCode != 201 || up.Data["project_id"] != hash || !publicIDRe.MatchString(fmt.Sprint(up.Data["id"])) {
		t.Fatalf("upload: %d %v", resp.StatusCode, up.Data)
	}
	if code, raw, assets := do(uid, "GET", "/api/projects/"+hash+"/assets", nil); code != 200 || len(assets["list"].([]any)) != 1 || leaks(raw) {
		t.Fatalf("assets: %d %s", code, raw)
	}

	versions := "/api/canvas/" + cid + "/versions"
	code, raw, version := do(uid, "POST", versions, map[string]any{"label": "初稿"})
	if code != 201 {
		t.Fatalf("save version: %s", raw)
	}
	versionURL := versions + "/" + fmt.Sprint(version["id"])
	if code, _, got := do(uid, "GET", versionURL, nil); code != 200 || got["canvas_json"] == nil {
		t.Fatalf("read version: %d %v", code, got)
	}
	if code, _, _ := do(other, "GET", versionURL, nil); code != 404 {
		t.Fatal("cross-account version access")
	}
	assetPath := "/api/assets/" + fmt.Sprint(up.Data["id"])
	if code, _, _ := do(uid, "PUT", assetPath, map[string]any{"hidden": true}); code != 200 {
		t.Fatalf("hide asset: %d", code)
	}
	if code, _, got := do(uid, "GET", "/api/assets?scope=trash", nil); code != 200 || len(got["items"].([]any)) != 1 {
		t.Fatalf("asset trash: %v", got)
	}
	if code, _, got := do(other, "GET", "/api/assets?scope=trash", nil); code != 200 || len(got["items"].([]any)) != 0 {
		t.Fatal("cross-account asset trash access")
	}
	if code, _, _ := do(uid, "PUT", assetPath, map[string]any{"hidden": false}); code != 200 {
		t.Fatalf("restore asset: %d", code)
	}

	if code, _, del := do(uid, "DELETE", "/api/projects/"+hash, nil); code != 200 || del["id"] != hash {
		t.Fatalf("delete: %d %v", code, del)
	}
	if code, _, _ := do(uid, "GET", "/api/projects/"+hash, nil); code != 404 {
		t.Fatalf("deleted project still readable: %d", code)
	}
	if code, _, got := do(uid, "GET", "/api/projects?scope=trash", nil); code != 200 || len(got["list"].([]any)) != 1 {
		t.Fatalf("trash list: %v", got)
	}
	if code, _, _ := do(uid, "GET", versionURL, nil); code != 404 {
		t.Fatal("deleted project version is accessible")
	}
	for _, check := range []struct {
		user   int64
		status int
	}{{other, 404}, {uid, 200}, {uid, 404}} {
		if code, _, _ := do(check.user, "POST", "/api/projects/"+hash+"/restore", nil); code != check.status {
			t.Fatalf("restore status %d, expected %d", code, check.status)
		}
	}
	if code, _, got := do(uid, "GET", "/api/projects/"+hash, nil); code != 200 || got["id"] != hash {
		t.Fatalf("restored project: %v", got)
	}

	company, err := sqlDB.Exec("INSERT INTO ai_enterprises(name) VALUES('test workspace')")
	if err != nil {
		t.Fatal(err)
	}
	companyID, _ := company.LastInsertId()
	defer sqlDB.Exec("DELETE FROM ai_enterprises WHERE id=?", companyID)
	if _, err = sqlDB.Exec("INSERT INTO ai_enterprise_accounts(user_id,enterprise_id,role) VALUES(?,?,'employee')", uid, companyID); err != nil {
		t.Fatal(err)
	}
	defer sqlDB.Exec("DELETE FROM ai_enterprise_accounts WHERE user_id=?", uid)
	code, raw, space := do(uid, "POST", "/api/workspaces", map[string]any{"name": "商品设计", "description": "测试空间"})
	spaceID, _ := space["id"].(string)
	if code != http.StatusCreated || !publicIDRe.MatchString(spaceID) {
		t.Fatalf("create workspace: %d %s", code, raw)
	}
	if code, _, got := do(other, "GET", "/api/workspaces", nil); code != 200 || len(got["list"].([]any)) != 0 {
		t.Fatalf("workspaces visible to another user: %d %v", code, got)
	}
	if code, _, _ := do(other, "POST", "/api/projects", map[string]any{"name": "拒绝"}, spaceID); code != 404 {
		t.Fatalf("cross-account workspace creation status: %d", code)
	}
	code, raw, scopedProject := do(uid, "POST", "/api/projects", map[string]any{"name": "空间项目"}, spaceID)
	if code != 201 {
		t.Fatalf("create scoped project: %d %s", code, raw)
	}
	scopedID := scopedProject["id"].(string)
	if code, raw, _ := do(uid, "POST", "/api/projects/"+scopedID+"/duplicate", nil); code != 200 && code != 201 {
		t.Fatalf("duplicate scoped project: %d %s", code, raw)
	}
	for _, scope := range []struct {
		ids      []string
		expected int
	}{{nil, 1}, {[]string{spaceID}, 2}} {
		code, raw, got := do(uid, "GET", "/api/projects", nil, scope.ids...)
		list, _ := got["list"].([]any)
		if code != 200 || len(list) != scope.expected {
			t.Fatalf("scoped project list %v: %d %s", scope.ids, code, raw)
		}
	}
	if code, _, got := do(uid, "PUT", "/api/workspaces/"+spaceID, map[string]any{"name": "新空间名"}); code != 200 || got["name"] != "新空间名" {
		t.Fatalf("rename workspace: %d %v", code, got)
	}
	t.Run("project folders in workspaces", func(t *testing.T) {
		code, raw, folder := do(uid, "POST", "/api/project-folders", map[string]any{"name": "新品"}, spaceID)
		fid, _ := folder["id"].(string)
		if code != 201 || !publicIDRe.MatchString(fid) || leaks(raw) {
			t.Fatalf("create scoped folder: %d %s", code, raw)
		}
		if c, _, got := do(uid, "GET", "/api/project-folders", nil); c != 200 || len(got["list"].([]any)) != 0 {
			t.Fatalf("scoped folder in personal space: %d %v", c, got)
		}
		target := map[string]any{"name": "海报", "folder_id": fid}
		if c, _, _ := do(uid, "POST", "/api/projects", target); c != 404 {
			t.Fatalf("cross-workspace create: %d", c)
		}
		if c, _, _ := do(uid, "PUT", "/api/projects/"+hash+"/folder", target); c != 404 {
			t.Fatalf("cross-workspace move: %d", c)
		}
		code, raw, p := do(uid, "POST", "/api/projects", target, spaceID)
		if code != 201 || p["folder_id"] != fid || leaks(raw) {
			t.Fatalf("create in folder: %d %s", code, raw)
		}
		code, raw, copy := do(uid, "POST", "/api/projects/"+p["id"].(string)+"/duplicate", nil, spaceID)
		if code != 201 || copy["folder_id"] != fid || leaks(raw) {
			t.Fatalf("duplicate in folder: %d %s", code, raw)
		}
		if c, _, _ := do(uid, "DELETE", "/api/project-folders/"+fid, nil); c != 404 {
			t.Fatalf("cross-workspace delete: %d", c)
		}
		if c, _, _ := do(uid, "DELETE", "/api/project-folders/"+fid, nil, spaceID); c != 200 {
			t.Fatalf("delete scoped folder: %d", c)
		}
		for _, project := range []map[string]any{p, copy} {
			if c, _, got := do(uid, "GET", "/api/projects/"+project["id"].(string), nil, spaceID); c != 200 || got["folder_id"] != nil {
				t.Fatalf("project after deleting scoped folder: %d %v", c, got)
			}
		}
	})
}

func numericIDField(v any) bool {
	switch x := v.(type) {
	case map[string]any:
		for k, val := range x {
			if k == "id" || strings.HasSuffix(k, "_id") {
				if _, isNum := val.(float64); isNum {
					return true
				}
			}
			if numericIDField(val) {
				return true
			}
		}
	case []any:
		for _, it := range x {
			if numericIDField(it) {
				return true
			}
		}
	}
	return false
}

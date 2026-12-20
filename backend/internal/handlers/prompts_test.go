package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"creator-backend/internal/config"
	"creator-backend/internal/db"
	"creator-backend/internal/pubid"
	"creator-backend/internal/storage"
)

// Test prompt CRUD, filters, usage, ownership and limits. Clean up the local test database afterwards.
func TestPromptLibraryEndpoints(t *testing.T) {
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
	// Use a high ID to avoid collisions with real users.
	base := 970000000 + time.Now().UnixNano()%1000000*10
	uid, other := base+1, base+2
	defer func() {
		_, _ = sqlDB.Exec(`DELETE FROM ai_prompts WHERE user_id IN (?, ?)`, uid, other)
	}()
	ts := httptest.NewServer((&App{Cfg: cfg, DB: sqlDB, Storage: storage.New(t.TempDir(), 1<<20)}).Handler())
	defer ts.Close()

	call := func(as int64, method, path string, body any) (int, string, json.RawMessage) {
		t.Helper()
		var rd *bytes.Reader
		if s, ok := body.(string); ok {
			rd = bytes.NewReader([]byte(s))
		} else {
			b, _ := json.Marshal(body)
			rd = bytes.NewReader(b)
		}
		req, _ := http.NewRequest(method, ts.URL+path, rd)
		req.Header.Set("X-User-Id", pubid.Encode(as))
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var env struct {
			Message string          `json:"message"`
			Data    json.RawMessage `json:"data"`
		}
		_ = json.NewDecoder(resp.Body).Decode(&env)
		return resp.StatusCode, env.Message, env.Data
	}
	type item struct {
		ID        string   `json:"id"` // Nine-character base62 public ID.
		Title     string   `json:"title"`
		Content   string   `json:"content"`
		Tags      []string `json:"tags"`
		UseCount  int      `json:"use_count"`
		CreatedAt string   `json:"created_at"`
		UpdatedAt string   `json:"updated_at"`
	}
	one := func(raw json.RawMessage) item {
		var it item
		if err := json.Unmarshal(raw, &it); err != nil {
			t.Fatalf("decode item: %v %s", err, raw)
		}
		return it
	}
	list := func(as int64, query string) []item {
		t.Helper()
		code, _, raw := call(as, "GET", "/api/prompts"+query, nil)
		if code != 200 {
			t.Fatalf("list %s: %d", query, code)
		}
		var out []item
		_ = json.Unmarshal(raw, &out)
		return out
	}
	errMsg := func(raw json.RawMessage) string {
		var m map[string]any
		_ = json.Unmarshal(raw, &m)
		s, _ := m["message"].(string)
		return s
	}

	t.Run("localized bodies and metadata are searchable and editable", func(t *testing.T) {
		body := map[string]any{"category": "图像生成", "translations": map[string]any{"ja": map[string]string{"title": "商品写真", "text": "朝日の中の花", "analysis": "自然光"}}}
		code, _, raw := call(uid, "POST", "/api/prompts", body)
		if code != 201 {
			t.Fatalf("localized create: %d %s", code, raw)
		}
		item := one(raw)
		defer call(uid, "DELETE", "/api/prompts/"+item.ID, nil)
		if item.Content != "朝日の中の花" || len(list(uid, "?q=商品写真")) != 1 || len(list(other, "?q=商品写真")) != 0 {
			t.Fatal("localized search or ownership")
		}
		code, _, raw = call(uid, "PUT", "/api/prompts/"+item.ID, map[string]any{"translations": map[string]any{"ja": map[string]string{"title": "朝日"}, "fr": map[string]string{"text": "Fleurs au soleil"}}})
		var p struct{ Details promptDetails }
		if code != 200 || json.Unmarshal(raw, &p) != nil || p.Details.Translations["ja"].Title != "朝日" || p.Details.Translations["ja"].Text != "朝日の中の花" || p.Details.Translations["ja"].Analysis != "自然光" || p.Details.Translations["fr"].Text != "Fleurs au soleil" {
			t.Fatalf("localized update: %d %s", code, raw)
		}
		for _, v := range []any{map[string]any{"bad": map[string]string{"text": "xx"}}, map[string]any{"ko": map[string]string{"text": strings.Repeat("字", 20001)}}, 42} {
			body["translations"] = v
			if status, _, _ := call(uid, "POST", "/api/prompts", body); status != 422 {
				t.Errorf("invalid versions: %d", status)
			}
		}
	})
	t.Run("bilingual prompt and image ownership", func(t *testing.T) {
		body := map[string]any{"category": "图像生成", "zh_text": "测试双语", "en_text": "Pale irises in sunlight", "auto_complete": false}
		if code, _, _ := call(uid, "POST", "/api/prompts", map[string]any{"category": "图像生成", "zh_text": "  "}); code != http.StatusUnprocessableEntity {
			t.Fatalf("empty prompt: %d", code)
		}
		body["asset_ids"] = []string{pubid.Encode(other)}
		if code, _, _ := call(uid, "POST", "/api/prompts", body); code != http.StatusUnprocessableEntity {
			t.Fatalf("invalid asset: %d", code)
		}
		delete(body, "asset_ids")
		code, _, raw := call(uid, "POST", "/api/prompts", body)
		if code != 201 {
			t.Fatalf("create: %d %s", code, raw)
		}
		entry := one(raw)
		defer call(uid, "DELETE", "/api/prompts/"+entry.ID, nil)
		var detail struct {
			Details promptDetails `json:"details"`
		}
		if json.Unmarshal(raw, &detail) != nil || detail.Details.En != body["en_text"] || detail.Details.Zh != body["zh_text"] || detail.Details.Status != "" {
			t.Fatalf("unexpected bilingual details: %s", raw)
		}
		if len(list(uid, "?q=irises")) != 1 || len(list(other, "?q=irises")) != 0 {
			t.Fatal("English search must match only the owner")
		}
	})
	t.Run("system list only returns previews", func(t *testing.T) {
		source := fmt.Sprintf("00000000-0000-4000-8000-%012d", uid)
		_, err := sqlDB.Exec("INSERT INTO ai_system_prompts(source_id,title,zh_text,en_text,category,tags,media,analysis,created_at,updated_at) VALUES (?,?,?,?,?,'[]',?, '示例解析',1,1)",
			source, source, strings.Repeat("字", 300), strings.Repeat("words ", 100), "图像生成", `[{"preview":"/promptseed/example.webp","url":"https://example.org/demo.png"}]`)
		if err != nil {
			t.Fatal(err)
		}
		defer sqlDB.Exec("DELETE FROM ai_system_prompts WHERE source_id=?", source)
		_, err = sqlDB.Exec("UPDATE ai_system_prompts SET translations=JSON_OBJECT('de', JSON_OBJECT('text',?, 'analysis','details')) WHERE source_id=?", "Produktfoto"+source+strings.Repeat("x", 300), source)
		if err != nil {
			t.Fatal(err)
		}
		code, _, raw := call(uid, "GET", "/api/prompts/system?q=Produktfoto"+source, nil)
		var items []struct {
			Cover        string
			Translations map[string]struct{ Text, Analysis string }
			Zh           string `json:"zh_text"`
			Media        any
		}
		if code != 200 || json.Unmarshal(raw, &items) != nil || len(items) != 1 || items[0].Cover != "/promptseed/example.webp" || len([]rune(items[0].Zh)) != 160 || items[0].Media != nil || len(items[0].Translations["de"].Text) != 240 || items[0].Translations["de"].Analysis != "" {
			t.Fatalf("system preview: %d %s", code, raw)
		}
		code, _, raw = call(other, "GET", "/api/prompts/system/"+source, nil)
		var detail promptDetails
		if code != 200 || json.Unmarshal(raw, &detail) != nil || len(detail.En) != 600 || len(detail.Media) != 1 || detail.Analysis == "" || len(detail.Translations["de"].Text) <= 300 {
			t.Fatalf("system detail: %d %s", code, raw)
		}
	})

	// Creation drops empty and duplicate tags and uses the first line as the default title.
	code, _, raw := call(uid, "POST", "/api/prompts", map[string]any{"title": "白底主图", "content": "Product on pure white background, 85% fill", "tags": []any{"主图", " 白底 ", "主图", ""}})
	if code != 201 {
		t.Fatalf("create: %d %s", code, raw)
	}
	a := one(raw)
	if len(a.ID) != 9 || a.Title != "白底主图" || strings.Join(a.Tags, ",") != "主图,白底" || a.UseCount != 0 || a.CreatedAt == "" || a.UpdatedAt == "" {
		t.Fatalf("created item: %+v", a)
	}
	code, _, raw = call(uid, "POST", "/api/prompts", map[string]any{"content": "夏日海边氛围，柔和逆光\n第二行不进标题", "tags": "海报，夏季"})
	b := one(raw)
	if code != 201 || b.Title != "夏日海边氛围，柔和逆光" || strings.Join(b.Tags, ",") != "海报,夏季" {
		t.Fatalf("title from content / comma tags: %d %+v", code, b)
	}
	code, _, raw = call(uid, "POST", "/api/prompts", map[string]any{"title": "无标签", "content": "100% 纯棉_质感"})
	c := one(raw)
	if code != 201 || c.Tags == nil || len(c.Tags) != 0 {
		t.Fatalf("no tags must be an empty list: %d %+v", code, c)
	}

	// List only owned prompts in reverse edit order. Check full-text and exact tag filters.
	if got := list(uid, ""); len(got) != 3 || got[0].ID != c.ID {
		t.Fatalf("list: %+v", got)
	}
	if got := list(uid, "?q=white"); len(got) != 1 || got[0].ID != a.ID {
		t.Fatalf("search content: %+v", got)
	}
	if got := list(uid, "?q=夏季"); len(got) != 1 || got[0].ID != b.ID {
		t.Fatalf("search tags: %+v", got)
	}
	if got := list(uid, "?q=100%25"); len(got) != 1 || got[0].ID != c.ID {
		t.Fatalf("%% must match literally: %+v", got)
	}
	if got := list(uid, "?q=_"); len(got) != 1 || got[0].ID != c.ID {
		t.Fatalf("_ must match literally: %+v", got)
	}
	if got := list(uid, "?tag=主图"); len(got) != 1 || got[0].ID != a.ID {
		t.Fatalf("tag filter: %+v", got)
	}
	if got := list(uid, "?limit=2"); len(got) != 2 {
		t.Fatalf("limit: %d", len(got))
	}
	if got := list(other, ""); len(got) != 0 {
		t.Fatalf("other user sees %d prompts", len(got))
	}

	// Using a prompt increments its count and returns the prompt. sort=popular orders by count.
	for i := 0; i < 2; i++ {
		code, _, raw = call(uid, "POST", fmt.Sprintf("/api/prompts/%s/use", a.ID), nil)
	}
	if u := one(raw); code != 200 || u.UseCount != 2 || u.Content != a.Content || u.UpdatedAt != a.UpdatedAt {
		t.Fatalf("use: %d %+v", code, u)
	}
	if got := list(uid, "?sort=popular"); got[0].ID != a.ID || got[0].UseCount != 2 {
		t.Fatalf("popular first: %+v", got)
	}

	// Update only the fields provided.
	code, _, raw = call(uid, "PUT", fmt.Sprintf("/api/prompts/%s", a.ID), map[string]any{"tags": []any{"亚马逊"}})
	if u := one(raw); code != 200 || u.Title != "白底主图" || u.Content != a.Content || strings.Join(u.Tags, ",") != "亚马逊" || u.UseCount != 2 {
		t.Fatalf("update tags: %d %+v", code, u)
	}
	code, _, raw = call(uid, "PUT", fmt.Sprintf("/api/prompts/%s", a.ID), map[string]any{"title": "亚马逊白底", "content": "new content"})
	if u := one(raw); code != 200 || u.Title != "亚马逊白底" || u.Content != "new content" {
		t.Fatalf("update title/content: %d %+v", code, u)
	}

	// Editing, using or deleting another user's prompt returns 404.
	for _, m := range []struct{ method, path string }{
		{"PUT", fmt.Sprintf("/api/prompts/%s", a.ID)}, {"POST", fmt.Sprintf("/api/prompts/%s/use", a.ID)}, {"DELETE", fmt.Sprintf("/api/prompts/%s", a.ID)},
	} {
		if code, msg, raw := call(other, m.method, m.path, map[string]any{"title": "x"}); code != 404 || msg != "prompt_not_found" || errMsg(raw) == "" {
			t.Fatalf("%s %s by other user: %d %s", m.method, m.path, code, msg)
		}
	}

	// Limits.
	cases := []struct {
		body any
		code int
		msg  string
	}{
		{map[string]any{"title": "x"}, 422, "prompt_content_required"},
		{map[string]any{"title": strings.Repeat("标", 121), "content": "x"}, 422, "prompt_title_too_long"},
		{map[string]any{"content": strings.Repeat("字", 8001)}, 422, "prompt_content_too_long"},
		{map[string]any{"content": "x", "tags": []any{"1", "2", "3", "4", "5", "6", "7", "8", "9"}}, 422, "too_many_tags"},
		{map[string]any{"content": "x", "tags": []any{strings.Repeat("签", 21)}}, 422, "prompt_tag_too_long"},
		{map[string]any{"content": "x", "tags": []any{1}}, 422, "invalid_tags"},
		{"{not json", 400, "invalid_json"},
	}
	for _, cs := range cases {
		if code, msg, raw := call(uid, "POST", "/api/prompts", cs.body); code != cs.code || msg != cs.msg || errMsg(raw) == "" {
			t.Errorf("%v: got %d %s %s, want %d %s", cs.body, code, msg, raw, cs.code, cs.msg)
		}
	}
	// Values at the upper bound must succeed.
	if code, _, _ := call(uid, "POST", "/api/prompts", map[string]any{"title": strings.Repeat("标", 120), "content": strings.Repeat("字", 8000), "tags": []any{strings.Repeat("签", 20)}}); code != 201 {
		t.Fatalf("limits are inclusive: %d", code)
	}
	// Each user can save up to 500 prompts.
	if _, err := sqlDB.Exec(`INSERT INTO ai_prompts (user_id, title, content) SELECT ?, 'bulk', 'bulk' FROM information_schema.columns LIMIT 496`, other); err != nil {
		t.Fatal(err)
	}
	var n int
	_ = sqlDB.QueryRow(`SELECT COUNT(*) FROM ai_prompts WHERE user_id=?`, other).Scan(&n)
	for n < promptsPerUser {
		if code, _, _ := call(other, "POST", "/api/prompts", map[string]any{"content": "fill"}); code != 201 {
			t.Fatalf("fill %d: %d", n, code)
		}
		n++
	}
	if code, msg, raw := call(other, "POST", "/api/prompts", map[string]any{"content": "one too many"}); code != 409 || msg != "prompt_limit_reached" || errMsg(raw) == "" {
		t.Fatalf("limit: %d %s", code, msg)
	}

	// Deletion.
	if code, _, _ := call(uid, "DELETE", fmt.Sprintf("/api/prompts/%s", b.ID), nil); code != 200 {
		t.Fatalf("delete: %d", code)
	}
	if code, msg, _ := call(uid, "DELETE", fmt.Sprintf("/api/prompts/%s", b.ID), nil); code != 404 || msg != "prompt_not_found" {
		t.Fatalf("delete twice: %d %s", code, msg)
	}
}

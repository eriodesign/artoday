package handlers

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
	"creator-backend/internal/redisx"
)

func TestViralShareMediaScope(t *testing.T) {
	for _, ref := range []string{"/storage/generated/test.mp4", "https://cdn.example.com/assets/creator/storage/imports/shot.webm"} {
		if !shareableClip(ref) {
			t.Errorf("expected video %q", ref)
		}
	}
	for _, ref := range []string{"", "/storage/private/person.mov", "/storage/../file.mp4", "/storage/%2e%2e/secret.mp4", "/storage/video.mp4?sig=x", "/storage/photo.png", "https://cdn.example.com/private/storage/talent.mp4", "https://other.example/storage/x.mp4", "//other/storage/test.mov"} {
		if shareableClip(ref) {
			t.Errorf("unexpected share %q", ref)
		}
	}
}

func TestViralShareLifecycle(t *testing.T) {
	a, uid := newViralFlowTestApp(t)
	a.RDB = redisx.New(a.Cfg)
	defer a.RDB.RDB.Close()
	if a.RDB.Ping(t.Context()) != nil {
		t.Skip("requires Redis")
	}
	res, err := a.DB.Exec("INSERT INTO ai_flow_runs(user_id,app_id,status,total,graph_json,inputs_json) VALUES (?,'viral-video','done',1,'{}','{}')", uid)
	if err != nil {
		t.Fatal(err)
	}
	id, _ := res.LastInsertId()
	_, err = a.DB.Exec(`INSERT INTO ai_flow_run_items(run_id,item_index,status,inputs_json,final_json) VALUES (?,0,'done',
      '{"ref_video":[{"kind":"video","url":"/storage/source.mp4"}],"text":[{"kind":"text","text":"owner-only"}]}',
      '[{"kind":"video","url":"/storage/result.mp4"}]')`, id)
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"source", "result"} {
		if err := os.WriteFile(filepath.Join(a.Storage.BaseDir, name+".mp4"), []byte("video-"+name), 0600); err != nil {
			t.Fatal(err)
		}
	}
	request := func(method string, user int64) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "/api/flow-runs/"+pubid.Encode(id)+"/video-share", nil)
		r.SetPathValue("id", pubid.Encode(id))
		w := httptest.NewRecorder()
		a.manageViralShare(w, r.WithContext(httpx.WithUserID(r.Context(), user)))
		return w
	}
	if w := request("POST", uid+1); w.Code != 404 {
		t.Fatalf("not owner %d", w.Code)
	}
	read := func(method string) string {
		w := request(method, uid)
		var data struct{ Data *struct{ Token string } }
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &data) != nil {
			t.Fatalf("%s response %d", method, w.Code)
		}
		if data.Data == nil {
			return ""
		}
		return data.Data.Token
	}
	if read("GET") != "" {
		t.Fatal("opening dialog published the run")
	}
	token := read("POST")
	if token == "" || token != read("POST") || token != read("GET") {
		t.Fatal("creation should be idempotent")
	}
	public := a.Handler()
	exchange := func(key string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", "/api/viral-share", bytes.NewBufferString(fmt.Sprintf(`{"token":%q}`, key)))
		w := httptest.NewRecorder()
		public.ServeHTTP(w, r)
		return w
	}
	if exchange(token+"x").Code != 404 {
		t.Fatal("invalid token accepted")
	}
	issued := exchange(token)
	if issued.Code != 200 || strings.Contains(issued.Body.String(), "storage") || strings.Contains(issued.Body.String(), "owner-only") || strings.Contains(issued.Body.String(), token) {
		t.Fatalf("unexpected public response, code %d", issued.Code)
	}
	cookies := issued.Result().Cookies()
	if len(cookies) != 1 || !cookies[0].HttpOnly || cookies[0].Path != viralMediaPath {
		t.Fatal("missing scoped cookie")
	}
	media := func(side string, cookie *http.Cookie) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", viralMediaPath+"?clip="+side+"&tag="+filmTag(token), nil)
		if cookie != nil {
			r.AddCookie(cookie)
		}
		r.Header.Set("Range", "bytes=6-8")
		w := httptest.NewRecorder()
		public.ServeHTTP(w, r)
		return w
	}
	if media("source", nil).Code != 404 || media("extra", cookies[0]).Code != 404 {
		t.Fatal("unguarded media")
	}
	for _, side := range []string{"source", "result"} {
		if w := media(side, cookies[0]); w.Code != 206 || w.Body.String() != side[:3] {
			t.Fatalf("failed %s seek %d", side, w.Code)
		}
	}
	set := func(sql string) {
		if _, err := a.DB.Exec("UPDATE ai_flow_run_items SET "+sql+" WHERE run_id=?", id); err != nil {
			t.Fatal(err)
		}
	}
	set(`final_json=JSON_SET(final_json,'$[0].url','/storage/new.mp4')`)
	if media("result", cookies[0]).Code != 404 || read("GET") != "" {
		t.Fatal("rerun leaked")
	}
	set(`final_json=JSON_SET(final_json,'$[0].url','/storage/result.mp4')`)
	if request("DELETE", uid+1).Code != 404 || request("DELETE", uid).Code != 200 || exchange(token).Code != 404 || media("result", cookies[0]).Code != 404 {
		t.Fatal("revocation failed")
	}
	newToken := read("POST")
	if newToken == token {
		t.Fatal("reused revoked token")
	}
	f, err := a.shareFilm(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	if err := a.RDB.RDB.Expire(t.Context(), f.key(), 0).Err(); err != nil || exchange(newToken).Code != 404 {
		t.Fatal("expired link accepted")
	}
	set("review_status='rejected'")
	if request("POST", uid).Code != 404 {
		t.Fatal("shared rejected film")
	}
}

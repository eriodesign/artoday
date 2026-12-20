package handlers

import (
	"crypto/sha256"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
)

func TestViralPreviewCache(t *testing.T) {
	a, uid := newViralFlowTestApp(t)
	res, err := a.DB.Exec("INSERT INTO ai_flow_runs(user_id,app_id,status,total,graph_json,inputs_json) VALUES (?,'viral-video','done',1,'{}','{}')", uid)
	if err != nil {
		t.Fatal(err)
	}
	id, _ := res.LastInsertId()
	ref := fmt.Sprintf("https://cdn.example.com/assets/creator/storage/generated/%d.mp4", uid)
	_, err = a.DB.Exec(`INSERT INTO ai_flow_run_items(run_id,item_index,status,inputs_json,final_json)
	    VALUES (?,0,'needs_review','{}',JSON_ARRAY(JSON_OBJECT('kind','video','url',?)))`, id, ref)
	if err != nil {
		t.Fatal(err)
	}
	request := func(user int64, source, side string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", "/api/flow-runs/"+pubid.Encode(id)+"/viral-preview?clip="+side, nil)
		r.SetPathValue("id", pubid.Encode(id))
		r.Header.Set("X-Preview-Source", source)
		r.Header.Set("Range", "bytes=1-3")
		w := httptest.NewRecorder()
		a.viralPreview(w, r.WithContext(httpx.WithUserID(r.Context(), user)))
		return w
	}
	get := func(user int64, source string) *httptest.ResponseRecorder {
		return request(user, source, "")
	}
	if get(uid, ref).Code != 404 {
		t.Fatal("cold cache must fail without a remote request")
	}
	sum := fmt.Sprintf("%x", sha256.Sum256([]byte(ref)))
	cache := filepath.Join(os.TempDir(), "creator-cdn-cache", sum[:2], sum+".mp4")
	if err = os.MkdirAll(filepath.Dir(cache), 0700); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(cache, []byte("video"), 0600); err != nil {
		t.Fatal(err)
	}
	defer os.Remove(cache)
	old := time.Now().Add(-3 * time.Hour)
	if err := os.Chtimes(cache, old, old); err != nil {
		t.Fatal(err)
	}
	if get(uid+1, ref).Code != 404 || get(uid, ref+"x").Code != 404 || get(uid, "").Code != 404 {
		t.Fatal("unauthorized or stale preview")
	}
	if w := get(uid, ref); w.Code != 206 || w.Body.String() != "ide" || w.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatalf("preview got %d %q", w.Code, w.Body.String())
	}
	if stat, err := os.Stat(cache); err != nil || time.Since(stat.ModTime()) > time.Minute {
		t.Fatal("a viewed clip must survive the next cache sweep")
	}
	if request(uid, ref, "source").Code != 404 || request(uid, ref, "other").Code != 404 {
		t.Fatal("a missing reference must not return the final video")
	}
	if _, err = a.DB.Exec(`UPDATE ai_flow_run_items SET inputs_json=JSON_OBJECT('ref_video', final_json), final_json=JSON_ARRAY() WHERE run_id=?`, id); err != nil {
		t.Fatal(err)
	}
	if w := request(uid, ref, "source"); w.Code != 206 || w.Body.String() != "ide" {
		t.Fatalf("reference: %d %s", w.Code, w.Body.String())
	}
	if request(uid+1, ref, "source").Code != 404 || request(uid, ref+"x", "source").Code != 404 || get(uid, ref).Code != 404 {
		t.Fatal("wrong owner, file or side")
	}
	if err = os.Truncate(cache, 32<<20+1); err != nil {
		t.Fatal(err)
	}
	if stat, err := os.Stat(cache); err != nil || time.Since(stat.ModTime()) > time.Minute {
		t.Fatal("a viewed clip must survive the next cache sweep")
	}
	if request(uid, ref, "source").Code != 404 {
		t.Fatal("oversize preview")
	}
}

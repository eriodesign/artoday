package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"creator-backend/internal/billing"
	"creator-backend/internal/config"
	"creator-backend/internal/db"
	"creator-backend/internal/pubid"
	"creator-backend/internal/storage"
)

func TestCommunityOmitsModelIdentityOutput(t *testing.T) {
	op := map[string]any{"tool": "talent_pack", "outputText": "private description", "runSig": "private signature"}
	var snapshot communitySnapshot
	if err := snapshot.collect(op, 0); err != nil || len(op) != 1 || op["tool"] != "talent_pack" {
		t.Fatal("unexpected public model fields", err)
	}
}

func TestCommunityConsent(t *testing.T) {
	for _, p := range []communityInput{
		{Title: "x", Body: "y", Access: "reference"},
		{Title: "x", Body: "y", Consent: true, Access: "reference", Price: 1},
		{Title: "x", Body: "y", Consent: true, Access: "reference", Link: "javascript:alert(0)"},
		{Title: "x", Consent: true, Access: "free"},
		{Title: "x", Consent: true, Access: "paid", Project: 1, Revision: "r", Price: 0},
		{Title: "x", Consent: true, Access: "paid", Project: 1, Revision: "r", Price: 100001},
	} {
		if p.valid() {
			t.Errorf("unexpected valid post: %#v", p)
		}
	}
}

func TestCommunitySnapshotAndPurchase(t *testing.T) {
	cfg := config.Load()
	cfg.AuthMode = "mock"
	conn, err := db.Open(cfg)
	if err != nil {
		t.Skipf("no database: %v", err)
	}
	defer conn.Close()
	ctx := context.Background()
	if err = db.Migrate(ctx, conn, "../../database/migrations"); err != nil {
		t.Fatal(err)
	}
	a := &App{Cfg: cfg, DB: conn, Billing: billing.New(conn), Storage: storage.New(t.TempDir(), 1<<20)}
	mux := a.Handler()
	user := func() int64 {
		res, err := conn.Exec("INSERT INTO users(email,password_hash,name,credits_balance) VALUES (?,'','community',20)", fmt.Sprintf("community-%d@example.test", time.Now().UnixNano()))
		if err != nil {
			t.Fatal(err)
		}
		id, _ := res.LastInsertId()
		return id
	}
	owner, buyer := user(), user()
	defer func() {
		for _, q := range []string{
			"DELETE a FROM ai_community_assets a JOIN ai_community_posts p ON p.id=a.post_id WHERE p.author_id IN (?,?)",
			"DELETE FROM ai_community_posts WHERE author_id IN (?,?)",
			"DELETE w FROM ai_workflows w JOIN ai_projects p ON p.id=w.project_id WHERE p.user_id IN (?,?)",
			"DELETE c FROM ai_canvases c JOIN ai_projects p ON p.id=c.project_id WHERE p.user_id IN (?,?)",
		} {
			if _, err := conn.Exec(q, owner, buyer); err != nil {
				t.Error(err)
			}
		}
		for _, table := range []string{"ai_community_saves", "ai_community_remixes", "ai_credit_transactions", "ai_credit_holds", "ai_usage_records", "ai_assets", "ai_projects"} {
			if _, err := conn.Exec("DELETE FROM "+table+" WHERE user_id IN (?,?)", owner, buyer); err != nil {
				t.Error(err)
			}
		}
		conn.Exec("DELETE FROM users WHERE id IN (?,?)", owner, buyer)
	}()
	type value = map[string]any
	request := func(as int64, method, path string, body value) *httptest.ResponseRecorder {
		data, _ := json.Marshal(body)
		req := httptest.NewRequest(method, "/api/"+path, bytes.NewReader(data))
		req.Header.Set("X-User-Id", pubid.Encode(as))
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		return w
	}
	parse := func(w *httptest.ResponseRecorder, status int) value {
		t.Helper()
		if w.Code != status {
			t.Fatalf("expected %d, got %d: %s", status, w.Code, w.Body)
		}
		var envelope struct{ Data any }
		if err := json.Unmarshal(w.Body.Bytes(), &envelope); err != nil {
			t.Fatal(err)
		}
		m, _ := envelope.Data.(value)
		return m
	}
	asset := func(kind, ext, mime string) (string, string) {
		sf, err := a.Storage.SaveBytes([]byte("fixture"), ext, mime, "", "uploads")
		if err != nil {
			t.Fatal(err)
		}
		res, err := conn.Exec("INSERT INTO ai_assets(user_id,filename,type,mime_type,url) VALUES(?,?,?,?,?)", owner, sf.Filename, kind, mime, sf.URL)
		if err != nil {
			t.Fatal(err)
		}
		id, _ := res.LastInsertId()
		return pubid.Encode(id), sf.URL
	}
	inputID, input := asset("image", "png", "image/png")
	_, output := asset("video", "mp4", "video/mp4")
	_, audio := asset("audio", "wav", "audio/wav")
	project := parse(request(owner, "POST", "projects", value{"name": "original"}), 201)["id"].(string)
	save := func(raw value) string {
		return parse(request(owner, "POST", "projects/"+project+"/canvas/save", value{"canvas_json": raw}), 200)["revision"].(string)
	}
	els := []value{
		{"id": "input", "kind": "image", "url": input, "remoteUrl": "https://example.test/temp", "x": 0, "y": 0, "w": 10, "h": 10},
		{"id": "op", "kind": "op", "tool": "generate_video", "args": value{"prompt": "remember-me", "track": value{"url": audio}}, "inputs": []value{{"port": "image", "elementId": "input"}}, "outputIds": []string{"video"}, "nodeJob": value{"id": "private-job"}, "status": "running", "x": 20, "y": 0, "w": 10, "h": 10},
		{"id": "video", "kind": "video", "url": output, "x": 40, "y": 0, "w": 10, "h": 10},
	}
	board := value{"schema": "creator.board", "version": 1, "elements": els, "chat": []string{"private-chat"}}
	p := value{"title": "community-test", "source": "system", "project_id": project, "access": "paid", "price": 12, "consent": true, "preview": []string{output}}
	for _, invalid := range []string{"/storage/private/secret.jpg", "/storage/image.png?token=expired", "https://example.test/image.png", "blob:test"} {
		els[1]["args"].(value)["leak"] = invalid
		p["revision"] = save(board)
		parse(request(owner, "POST", "community", p), 422)
	}
	delete(els[1]["args"].(value), "leak")
	els[1]["args"].(value)["remote_url"] = "https://example.test/signed"
	els[1]["args"].(value)["voice_id"] = "private-voice"
	els[1]["outputIds"] = []string{"deleted"}
	p["revision"] = save(board)
	parse(request(owner, "POST", "community", p), 422)
	els[1]["outputIds"] = []string{"video"}
	port := els[1]["inputs"].([]value)[0]
	port["elementId"] = "deleted"
	p["revision"] = save(board)
	parse(request(owner, "POST", "community", p), 422)
	port["elementId"] = "input"
	rev := save(board)
	parse(request(owner, "POST", "community", p), 409)
	p["revision"] = rev
	parse(request(buyer, "POST", "community", p), 422)
	parse(request(owner, "POST", "bm/community", p), 403)
	parse(request(buyer, "POST", "community", value{"title": "not mine", "access": "reference", "consent": true, "preview": []string{input}}), 422)
	ref := parse(request(owner, "POST", "community", value{"title": "ref", "body": "text", "access": "reference", "consent": true}), 201)["id"].(string)
	parse(request(buyer, "POST", "community/"+ref+"/remix", value{"expected_price": 0}), 404)
	free := value{"title": "free", "project_id": project, "access": "free", "revision": rev, "consent": true, "preview": []string{output}}
	freeID := parse(request(owner, "POST", "community", free), 201)["id"].(string)
	freePath := "community/" + freeID
	parse(request(buyer, "DELETE", freePath+"/snapshot", nil), 404)
	freeCopy := parse(request(buyer, "POST", freePath+"/remix", value{"expected_price": 0}), 201)
	if freeCopy["charged"] != float64(0) {
		t.Fatal(freeCopy)
	}
	parse(request(owner, "DELETE", freePath+"/snapshot", nil), 200)
	parse(request(buyer, "POST", freePath+"/remix", value{"expected_price": 0}), 404)
	var pinned string
	if err := conn.QueryRow("SELECT GROUP_CONCAT(url) FROM ai_community_assets WHERE post_id=?", pubid.FromAny(freeID)).Scan(&pinned); err != nil || pinned != output {
		t.Fatalf("revoke retained %q %v", pinned, err)
	}
	parse(request(buyer, "GET", "projects/"+freeCopy["project_id"].(string)+"/canvas", nil), 200)
	post := parse(request(owner, "POST", "community", p), 201)["id"].(string)
	path := "community/" + post
	parse(request(buyer, "DELETE", path, nil), 404)
	for i := 0; i < 2; i++ {
		parse(request(buyer, "PUT", path+"/save", value{"saved": true}), 200)
	}
	feed := request(buyer, "GET", "community?scope=saved&source=user&kind=video&access=paid&q=community-test", nil)
	for _, hidden := range []string{input, audio, "remember-me", "private-chat", "private-job", "canvas_json", "@example.test"} {
		if strings.Contains(feed.Body.String(), hidden) {
			t.Fatalf("preview exposed %s", hidden)
		}
	}
	list := parse(feed, 200)["items"].([]any)
	if len(list) != 1 || list[0].(value)["saves"] != float64(1) || list[0].(value)["media"] != float64(3) {
		t.Fatal(list)
	}
	save(value{})
	parse(request(owner, "DELETE", "assets/"+inputID, nil), 200)
	if !a.communityFile(input) {
		t.Fatal("author removed a pinned file")
	}
	parse(request(buyer, "POST", path+"/remix", value{"expected_price": 0}), 409)
	payload := value{"expected_price": 12}
	disk, err := a.Storage.DiskPathFromURL(input)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.Rename(disk, disk+".missing"); err != nil {
		t.Fatal(err)
	}
	parse(request(buyer, "POST", path+"/remix", payload), 422)
	if err = os.Rename(disk+".missing", disk); err != nil {
		t.Fatal(err)
	}
	hold, err := a.Billing.Reserve(ctx, buyer, billing.Ref{Type: "tool_call", Key: "open"}, 10)
	if err != nil {
		t.Fatal(err)
	}
	parse(request(buyer, "POST", path+"/remix", payload), 402)
	if _, err = conn.Exec("UPDATE ai_credit_holds SET status='closed' WHERE id=?", hold.ID); err != nil {
		t.Fatal(err)
	}
	responses := make(chan *httptest.ResponseRecorder, 4)
	for i := 0; i < cap(responses); i++ {
		go func() { responses <- request(buyer, "POST", path+"/remix", payload) }()
	}
	var id string
	paid := 0
	for i := 0; i < cap(responses); i++ {
		w := <-responses
		if w.Code != 200 && w.Code != 201 {
			t.Fatalf("remix %d %s", w.Code, w.Body)
		}
		result := parse(w, w.Code)
		got := result["project_id"].(string)
		if id != "" && id != got {
			t.Fatal("duplicate project")
		}
		id = got
		paid += int(result["charged"].(float64))
	}
	if paid != 12 {
		t.Fatal(paid)
	}
	if balance, err := a.Billing.Balance(ctx, buyer); err != nil || balance != 8 {
		t.Fatalf("balance %v %v", balance, err)
	}
	copyPath := "projects/" + id
	copy := request(buyer, "GET", copyPath+"/canvas", nil)
	parse(copy, 200)
	for _, required := range []string{input, output, audio, "remember-me", `"elementId":"input"`, `"outputIds":["video"]`} {
		if !strings.Contains(copy.Body.String(), required) {
			t.Fatalf("missing %s", required)
		}
	}
	for _, hidden := range []string{"private-chat", "private-job", "private-voice", "remoteUrl", "remote_url", "nodeJob", "running"} {
		if strings.Contains(copy.Body.String(), hidden) {
			t.Fatal(hidden)
		}
	}
	parse(request(owner, "GET", copyPath+"/canvas", nil), 404)
	if rows := request(buyer, "GET", copyPath+"/assets", nil); strings.Count(rows.Body.String(), `"url":`) != 3 {
		t.Fatal(rows.Body)
	}
	parse(request(buyer, "DELETE", copyPath, nil), 200)
	recreated := parse(request(buyer, "POST", path+"/remix", value{"expected_price": 0}), 201)
	if recreated["charged"] != float64(0) || recreated["project_id"] == id {
		t.Fatal(recreated)
	}
	copyPath = "projects/" + recreated["project_id"].(string)
	ownCopy := parse(request(owner, "POST", path+"/remix", value{"expected_price": 0}), 201)
	if ownCopy["charged"] != float64(0) {
		t.Fatal(ownCopy)
	}
	if balance, err := a.Billing.Balance(ctx, buyer); err != nil || balance != 8 {
		t.Fatalf("recreation changed balance %v %v", balance, err)
	}
	parse(request(owner, "DELETE", path, nil), 200)
	parse(request(buyer, "PUT", path+"/save", value{"saved": true}), 404)
	parse(request(buyer, "POST", path+"/remix", payload), 404)
	if !a.communityFile(input) {
		t.Fatal("copy lost input")
	}
	parse(request(buyer, "GET", copyPath+"/canvas", nil), 200)
}

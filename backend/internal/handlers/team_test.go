package handlers

import (
	"creator-backend/internal/config"
	"creator-backend/internal/db"
	"creator-backend/internal/httpx"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
)

func TestWorkspaceMembership(t *testing.T) {
	d, err := db.Open(config.Load())
	if err != nil {
		t.Skip(err)
	}
	defer d.Close()
	d.SetMaxOpenConns(1)
	d.SetConnMaxLifetime(0)
	d.SetConnMaxIdleTime(0)
	for _, q := range []string{
		"CREATE TEMPORARY TABLE users(id INT,name TEXT,email TEXT)",
		"CREATE TEMPORARY TABLE ai_enterprise_accounts(user_id INT PRIMARY KEY,enterprise_id INT,role VARCHAR(20),removed_at DATETIME,home_team_id INT)",
		"INSERT INTO ai_enterprise_accounts(user_id,enterprise_id,role) VALUES(1,9,'employee'),(2,9,'employee')",
		"CREATE TEMPORARY TABLE ai_enterprises(id INT PRIMARY KEY,name TEXT,shared_team_id INT)",
		"INSERT INTO ai_enterprises VALUES (9,'Enterprise',99)",
		"UPDATE ai_enterprise_accounts SET home_team_id=1 WHERE user_id=1",
		"CREATE TEMPORARY TABLE ai_team_groups(id INT,team_id INT,workspace_id INT)",
		"CREATE TEMPORARY TABLE ai_team_group_members(team_id INT,group_id INT,user_id INT,is_primary BOOL)",
		"CREATE TEMPORARY TABLE ai_teams(id INT,owner_id INT,name TEXT,description TEXT,enterprise_id INT)",
		"CREATE TEMPORARY TABLE ai_team_members(id INT PRIMARY KEY AUTO_INCREMENT,team_id INT,user_id INT,role VARCHAR(20),invited_by INT,joined_at DATETIME,manager_id INT,can_invite BOOL DEFAULT 0,enterprise_managed BOOL DEFAULT 0,UNIQUE(team_id,user_id))",
		"CREATE TEMPORARY TABLE ai_projects(id INT,user_id INT,team_id INT,deleted_at DATETIME)",
		"CREATE TEMPORARY TABLE ai_canvases(id INT,project_id INT,canvas_json TEXT)",
		"INSERT INTO users VALUES (1,'Owner','owner@example.test'),(2,NULL,'viewer@example.test')",
		"INSERT INTO ai_teams VALUES (1,1,'Test','',9)",
		"INSERT INTO ai_projects VALUES (1,1,1,NULL),(2,1,NULL,NULL)",
		"INSERT INTO ai_canvases VALUES(1,1,'{}')",
	} {
		if _, err = d.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	a := App{DB: d}
	check := func(h http.HandlerFunc, uid int64, body string, want int) string {
		t.Helper()
		r := httptest.NewRequest("POST", "/", strings.NewReader(body))
		r.Header.Set("X-Workspace-ID", "1")
		r.SetPathValue("projectId", "1")
		w := httptest.NewRecorder()
		h(w, r.WithContext(httpx.WithUserID(r.Context(), uid)))
		if w.Code != want {
			t.Fatalf("%s: got %d want %d %s", body, w.Code, want, w.Body.String())
		}
		return w.Body.String()
	}
	directory := App{DB: d, Cfg: &config.Config{WorkspaceCollab: "*"}}
	expectWorkspace := func(uid int64, shared, pending bool) {
		t.Helper()
		result := check(directory.ListWorkspaces, uid, "", 200)
		if !strings.Contains(result, `"member_home":true`) || !strings.Contains(result, `"collaboration":`+strconv.FormatBool(shared)) ||
			!strings.Contains(result, `"pending_invites":`+strconv.FormatBool(pending)) {
			t.Fatalf("wrong workspace membership state: %s", result)
		}
	}
	expectWorkspace(1, true, false)
	check(a.ChangeTeam, 1, `{"action":"invite","role":"viewer","email":"viewer@example.test"}`, 200)
	expectWorkspace(1, true, true)
	check(a.Team, 1, "", 200)
	check(a.Team, 2, "", 404)
	check(a.ChangeTeam, 1, `{"action":"accept","id":"1"}`, 409)
	check(a.ChangeTeam, 2, `{"action":"accept","id":"1"}`, 200)
	check(a.Team, 2, "", 200)
	expectWorkspace(1, true, false)
	expectWorkspace(2, true, false)
	if _, role := a.projectMember(httptest.NewRequest("GET", "/", nil), 2, 2); role != "" {
		t.Fatal("personal project exposed")
	}
	body := `{"canvas_id":"1","base_revision":"` + canvasRevision("{}") + `","canvas_json":{"version":1}}`
	check(a.SaveCanvas, 2, body, 404)
	check(a.ChangeTeam, 2, `{"action":"role","id":"1","role":"editor"}`, 409)
	check(a.ChangeTeam, 1, `{"action":"role","id":"1","role":"editor"}`, 200)
	check(a.SaveCanvas, 2, body, 200)
	check(a.SaveCanvas, 2, strings.Replace(body, "version", "changed", 1), 409)
	check(a.ChangeTeam, 1, `{"action":"remove","id":"1"}`, 200)
	check(a.SaveCanvas, 2, body, 404)
	check(a.Team, 2, "", 404)
	expectWorkspace(1, true, false)
}

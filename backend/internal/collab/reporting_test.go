package collab

import (
	"context"
	"slices"
	"testing"

	"creator-backend/internal/config"
	"creator-backend/internal/db"
)

func TestReportingScopes(t *testing.T) {
	lines := reportingLines{2: 1, 3: 1, 4: 3, 5: 3, 6: 4, 9: 8}
	for _, tc := range []struct {
		manager int64
		direct  bool
		want    []int64
	}{
		{1, true, []int64{2, 3}},
		{1, false, []int64{2, 3, 4, 5, 6}},
		{2, false, nil},
		{3, true, []int64{4, 5}},
		{3, false, []int64{4, 5, 6}},
		{8, false, []int64{9}},
	} {
		got := lines.reports(tc.manager, tc.direct)
		slices.Sort(got)
		if !slices.Equal(got, tc.want) {
			t.Errorf("reports(%d,%t) = %v, want %v", tc.manager, tc.direct, got, tc.want)
		}
		if tc.direct {
			continue
		}
		for i := int64(1); i <= 9; i++ {
			if lines.manages(tc.manager, i) != slices.Contains(got, i) {
				t.Errorf("filter and management checks disagree for %d, %d", tc.manager, i)
			}
		}
	}
}

// A new authorization inside a write must drop the preflight reporting
// snapshot. A former supervisor may still be a valid workspace editor.
func TestRecheckReportingOnWrite(t *testing.T) {
	cfg := config.Load()
	conn, err := db.Open(cfg)
	if err != nil {
		t.Skip(err)
	}
	defer conn.Close()
	conn.SetMaxOpenConns(1)
	conn.SetConnMaxLifetime(0)
	conn.SetConnMaxIdleTime(0)
	for _, query := range []string{
		"CREATE TEMPORARY TABLE users(id INT PRIMARY KEY)",
		"CREATE TEMPORARY TABLE ai_bm_suspensions(user_id INT)",
		"CREATE TEMPORARY TABLE ai_enterprise_accounts(user_id INT PRIMARY KEY,enterprise_id INT,role VARCHAR(20),removed_at DATETIME)",
		"INSERT INTO ai_enterprise_accounts(user_id,enterprise_id,role) VALUES(1,9,'employee'),(2,9,'employee')",
		"CREATE TEMPORARY TABLE ai_teams(id INT PRIMARY KEY,owner_id INT, enterprise_id INT)",
		"CREATE TEMPORARY TABLE ai_team_members(team_id INT,user_id INT,role VARCHAR(25),manager_id INT)",
		"INSERT INTO users VALUES(2)",
		"INSERT INTO ai_teams VALUES(1,1,9)",
		`INSERT INTO ai_team_members VALUES(1,2,'editor',1),(1,3,'editor',2),(1,4,'editor',3),
        (1,5,'viewer',2),(1,6,'editor',5),(1,7,'pending_editor',2),(2,8,'editor',2)`,
	} {
		if _, err := conn.Exec(query); err != nil {
			t.Fatal(err)
		}
	}
	s := session{Service: &Service{DB: conn, Config: &config.Config{WorkspaceCollab: "*"}}, ctx: context.Background(), db: conn, team: 1, uid: 2}
	if err = s.authenticate(); err != nil {
		t.Fatal(err)
	}
	before, err := s.reporting()
	if err != nil {
		t.Fatal(err)
	}
	if !before.manages(2, 4) || before.manages(2, 6) || before.manages(2, 7) || before.manages(2, 8) {
		t.Fatalf("incorrect scope %v", before)
	}
	if _, err = conn.Exec("UPDATE ai_team_members SET manager_id=1 WHERE user_id=3"); err != nil {
		t.Fatal(err)
	}
	tx, err := conn.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	s.db, s.write = tx, true
	if err = s.authenticate(); err != nil {
		t.Fatal(err)
	}
	after, err := s.reporting()
	if err != nil {
		t.Fatal(err)
	}
	if after.manages(2, 4) || !after.manages(1, 4) || !after.manages(2, 5) {
		t.Fatalf("stale scope: %v", after)
	}
}

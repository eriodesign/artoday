package flowrun

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"fmt"
	"io"
	"strings"
	"testing"

	"creator-backend/internal/agent"
	"creator-backend/internal/billing"
)

// No dispatch worker, real database, ledger or provider is involved.
type budgetDB struct {
	driver.Connector
	driver.Conn
	spent, limit float64
	pending      int64
	status       string
	graph        Graph
	writes       []string
	updated      []byte
	steps        [][2]string
	historyError bool
}

type budgetHistory struct{ rows [][2]string }

func (*budgetHistory) Columns() []string { return make([]string, 14) }
func (*budgetHistory) Close() error      { return nil }
func (r *budgetHistory) Next(dest []driver.Value) error {
	if len(r.rows) == 0 {
		return io.EOF
	}
	ref, status := r.rows[0][0], r.rows[0][1]
	r.rows = r.rows[1:]
	copy(dest, []driver.Value{int64(5), ref, "generate_video", ref, status, int64(1), nil, nil, "", nil, 0., "", nil, nil})
	return nil
}

func (b *budgetDB) Connect(context.Context) (driver.Conn, error) { return b, nil }
func (b *budgetDB) Driver() driver.Driver                        { return nil }
func (b *budgetDB) Close() error                                 { return nil }
func (b *budgetDB) QueryContext(_ context.Context, q string, args []driver.NamedValue) (driver.Rows, error) {
	graph, _ := json.Marshal(b.graph)
	row := func(values ...driver.Value) driver.Rows { return &filmAssetRow{values: values} }
	switch {
	case strings.HasPrefix(q, "SELECT 1 FROM ai_flow_runs"):
		return row(int64(1)), nil
	case strings.HasPrefix(q, "SELECT i.id, r.status") && strings.Contains(q, "r.cost_usd, r.max_cost_usd"):
		return row(int64(5), b.status, graph, []byte("{}"), `{"film":{"viral_omit":[1],"fps":30}}`, b.spent, b.limit), nil
	case strings.HasPrefix(q, "SELECT inputs_json"):
		return row([]byte(`{"clips":[{"kind":"video","url":"/storage/test.mp4"}]}`), nil), nil
	case strings.Contains(q, "COUNT(DISTINCT st.ref)") && strings.Contains(q, "st.status='done' AND st.superseded=0") &&
		len(args) == 4 && args[1].Value == "a" && args[2].Value == "b" && args[3].Value == int64(2):
		return row(b.pending), nil
	case strings.Contains(q, "FROM ai_flow_run_steps WHERE item_id=? AND superseded=0 ORDER BY id"):
		if b.historyError {
			return nil, fmt.Errorf("history unavailable")
		}
		return &budgetHistory{rows: b.steps}, nil
	case strings.HasPrefix(q, "SELECT status, cost_usd"):
		return row(b.status, b.spent, b.limit), nil
	case strings.HasPrefix(q, "SELECT status FROM ai_flow_runs"):
		return row(b.status), nil
	case strings.HasPrefix(q, "SELECT graph_json, title"):
		return row(graph, "film"), nil
	case strings.HasPrefix(q, "SELECT revision,settings FROM ai_credit_pricing"):
		return row(int64(1), []byte(`{"base":1}`)), nil
	}
	return nil, fmt.Errorf("unexpected query: %s", q)
}
func (b *budgetDB) ExecContext(_ context.Context, q string, args []driver.NamedValue) (driver.Result, error) {
	b.writes = append(b.writes, q)
	if strings.Contains(q, "overrides_json=?") {
		b.updated = args[0].Value.([]byte)
	}
	return driver.RowsAffected(1), nil
}

func budgetFixture(t *testing.T) (*Service, *budgetDB) {
	t.Helper()
	b := &budgetDB{spent: 8.80, limit: 7.65, status: "budget", graph: Graph{
		Version: 1,
		Nodes: []Node{
			{Ref: "a", Tool: "generate_video", Args: map[string]any{"duration": 5}},
			{Ref: "b", Tool: "generate_video", Args: map[string]any{"duration": 5}},
			{Ref: "film", Tool: "concat_video", Inputs: []Input{{From: "node:a", Arg: "clips", Multi: true}, {From: "node:b", Arg: "clips", Multi: true}}},
		},
		Outputs: map[string]string{"final": "node:film"},
	}}
	db := sql.OpenDB(b)
	t.Cleanup(func() { db.Close() })
	return NewService(db, nil, nil), b
}

func TestStepBudgetFreeJoinHonorsCancellationAndPaidGuards(t *testing.T) {
	for _, tc := range []struct{ tool, state, want string }{
		{"concat_video", "running", "done"},
		{"concat_video", "cancelled", "cancelled"},
		{"generate_video", "running", "budget"},
		{"fit_canvas", "running", "budget"},
	} {
		s, b := budgetFixture(t)
		b.status = tc.state
		calls := 0
		s.Runner.Tool = func(context.Context, string, map[string]any, []agent.Reference, func(string, int)) (map[string]any, error) {
			calls++
			return map[string]any{"kind": "video", "url": "/storage/film.mp4"}, nil
		}
		g := Graph{Nodes: []Node{{Ref: "film", Tool: tc.tool, Inputs: []Input{{From: "slot:clips", Arg: "clips", Multi: true}}}}, Outputs: b.graph.Outputs}
		status, reason := s.runItem(context.Background(), &runRow{id: 2, uid: 3, graph: g}, 5, 0)
		if status != tc.want || (calls == 1) != (tc.want == "done") {
			t.Fatalf("%s %s: status %s, %v, %d calls", tc.tool, tc.state, status, reason, calls)
		}
	}
	if !overRunBudget(8.80, 0.01, 7.65, true) || overRunBudget(6.65, 1, 7.65, false) {
		t.Fatal("only exactly free joins may exceed the cap, exact paid fits still allowed")
	}
}

func TestStepBudgetRerunPreflight(t *testing.T) {
	for _, enforce := range []bool{false, true} {
		s, b := budgetFixture(t)
		b.steps = [][2]string{{"a", "done"}, {"b", "done"}}
		if enforce {
			s.Credits = &billing.Service{DB: s.DB, Mode: billing.ModeEnforce}
		}
		// Either $1 branch fits alone. Both together do not. A patch of the
		// second branch while retrying the first must charge both, once each.
		b.spent = 6.65
		for _, req := range []struct {
			from  string
			patch map[string]map[string]any
		}{
			{"", nil},
			{"a", map[string]map[string]any{"b": {"duration": 5}}},
			{"a", map[string]map[string]any{"a": {"duration": 10}}},
		} {
			err := s.RerunItem(context.Background(), 3, 2, 0, req.from, req.patch)
			if err == nil || err.Error() != "已达到费用上限" || len(b.writes) > 0 {
				t.Fatalf("preflight must reject before reserve or supersede: %v, %v", err, b.writes)
			}
		}
		b.spent = 8.8
		if err := s.RerunItem(context.Background(), 3, 2, 0, "film", nil); err != nil || !strings.Contains(string(b.updated), "viral_omit") {
			t.Fatalf("a join retry should keep the current cuts: %v %s", err, b.updated)
		}
		for _, q := range b.writes {
			if strings.Contains(q, "max_cost_usd") {
				t.Fatalf("raised the cap: %s", q)
			}
		}
	}
	s, b := budgetFixture(t)
	b.spent = 6.65
	b.steps = [][2]string{{"b", "done"}}
	if err := s.RerunItem(context.Background(), 3, 2, 0, "a", nil); err != nil || string(b.updated) != `{"film":{"fps":30}}` {
		t.Fatalf("one paid branch fits and must clear stale omits: %v %s", err, b.updated)
	}
}

func TestRerunEstimateIncludesUnfinishedParallelBranches(t *testing.T) {
	s, b := budgetFixture(t)
	s.Credits = &billing.Service{DB: s.DB, Mode: billing.ModeEnforce}
	b.spent = 0
	ctx := context.Background()
	quote := func(from string) float64 {
		t.Helper()
		cost, err := s.RerunWithEstimate(ctx, 3, 2, 0, RerunRequest{From: from}, true)
		if err != nil {
			t.Fatal(err)
		}
		return cost
	}
	b.steps = [][2]string{{"b", "done"}}
	one := quote("a")
	if one <= 0 || quote("film") != one {
		t.Fatal("unstarted generator omitted from rejoin quote")
	}
	b.steps = append(b.steps, [2]string{"b", "failed"})
	if quote("a") != 2*one {
		t.Fatal("latest attempt for b failed, both generators must be quoted")
	}
	zero := 0.
	if _, err := s.RerunWithEstimate(ctx, 3, 2, 0, RerunRequest{From: "film", MaxCredits: &zero}, false); err == nil {
		t.Fatal("a free rejoin must not launch unfinished generators")
	}
	b.steps = append(b.steps, [2]string{"a", "done"}, [2]string{"b", "done"})
	if quote("film") != 0 || quote("a") != one {
		t.Fatal("successful generators should be reused unless explicitly reset")
	}
	b.historyError = true
	if _, err := s.RerunWithEstimate(ctx, 3, 2, 0, RerunRequest{From: "film"}, true); err == nil || len(b.writes) > 0 {
		t.Fatalf("history failure must stop the quote without writes: %v %v", err, b.writes)
	}
}

func TestStepBudgetResumeOnlyLocalJoins(t *testing.T) {
	s, b := budgetFixture(t)
	ctx := context.Background()
	s.Credits = &billing.Service{DB: s.DB, Mode: billing.ModeEnforce}
	b.pending = 1
	if s.onlyJoinsLeft(ctx, 2, &b.graph, "'queued'") {
		t.Fatal("missing or superseded paid steps still require a hold")
	}
	b.pending = 0
	if !s.onlyJoinsLeft(ctx, 2, &b.graph, "'queued'") {
		t.Fatal("completed generators should not be reserved again")
	}
	if err := s.Resume(ctx, 3, 2, 0); err != nil || len(b.writes) != 2 {
		t.Fatalf("free resume failed: %v %v", err, b.writes)
	}
}

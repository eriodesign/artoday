package flowrun

import (
	"context"
	"database/sql"
	"encoding/json"
	"math"
	"net"
	"os"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"creator-backend/internal/billing"
	"creator-backend/internal/config"
	"creator-backend/internal/pubid"

	"github.com/go-sql-driver/mysql"
)

// Deliberately independent of newEnv (migrations), db.Open (creates missing
// databases), workers, HTTP clients and gateway polling. No media is fetched.
func TestPaidDirectorRuns(t *testing.T) {
	ids := strings.Split(os.Getenv("ARTODAY_PAID_DIRECTOR_RUNS"), ",")
	if len(ids) < 2 {
		t.Skip("set ARTODAY_PAID_DIRECTOR_RUNS to two or more completed public run IDs")
	}
	// config.Load adds missing environment keys. Keep this test's local DB
	// settings from enabling unrelated integration tests in the same process.
	before := map[string]bool{}
	for _, pair := range os.Environ() {
		key, _, _ := strings.Cut(pair, "=")
		before[key] = true
	}
	cfg := config.Load()
	for _, pair := range os.Environ() {
		key, _, _ := strings.Cut(pair, "=")
		if !before[key] {
			t.Cleanup(func() { _ = os.Unsetenv(key) })
		}
	}
	if cfg.AppKey == "" {
		t.Fatal("missing local APP_KEY for public IDs")
	}
	pubid.SetKey(cfg.AppKey)
	defer pubid.SetKey("")
	var runs []int64
	for i, text := range ids {
		id, ok := pubid.Decode(strings.TrimSpace(text))
		if !ok || slices.Contains(runs, id) {
			t.Fatalf("invalid or duplicate public ID at position %d", i+1)
		}
		runs = append(runs, id)
	}
	host := cfg.DBHost
	if host == "localhost" {
		host = "127.0.0.1"
	}
	if !net.ParseIP(host).IsLoopback() || cfg.DBDatabase == "" {
		t.Fatal("an existing local MySQL database is required")
	}
	c := mysql.NewConfig()
	c.User, c.Passwd, c.DBName = cfg.DBUsername, cfg.DBPassword, cfg.DBDatabase
	c.Net, c.Addr = "tcp", net.JoinHostPort(host, strconv.Itoa(cfg.DBPort))
	c.Timeout, c.ReadTimeout, c.WriteTimeout = 5*time.Second, 15*time.Second, 5*time.Second
	c.Logger = &mysql.NopLogger{}
	connector, err := mysql.NewConnector(c)
	if err != nil {
		t.Fatal("invalid local database configuration")
	}
	db := sql.OpenDB(connector)
	defer db.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
	defer cancel()
	tx, err := db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true, Isolation: sql.LevelRepeatableRead})
	if err != nil {
		t.Fatal("cannot open local read-only snapshot")
	}
	defer tx.Rollback()
	var first paidDirectorInputs
	models := map[string]bool{}
	for i, id := range runs {
		if !t.Run("sample-"+strconv.Itoa(i+1), func(t *testing.T) {
			in := checkPaidDirectorRun(t, ctx, tx, id, cfg.CreditsPerUSD, models)
			if i == 0 {
				first = in
			} else if in != first {
				t.Fatal("owner, product or lead talent differs between runs")
			}
		}) {
			return
		}
	}
	if len(models) < 2 {
		t.Fatal("expected at least two distinct video models in delivered steps")
	}
	t.Logf("checked %d completed runs across %d video models", len(runs), len(models))
}

type paidDirectorInputs struct {
	owner, talent int64
	product       string
}

func checkPaidDirectorRun(t *testing.T, ctx context.Context, tx *sql.Tx, id int64, rate float64, models map[string]bool) paidDirectorInputs {
	t.Helper()
	var in paidDirectorInputs
	var item int64
	var graph, inputs, final []byte
	var cost float64
	err := tx.QueryRowContext(ctx, `SELECT r.user_id,r.graph_json,r.cost_usd,i.id,i.inputs_json,i.final_json
		FROM ai_flow_runs r JOIN ai_flow_run_items i ON i.run_id=r.id AND i.item_index=0
		WHERE r.id=? AND r.app_id='viral-video' AND r.status='done' AND r.total=1 AND r.done_count=1
		AND i.status IN ('done','needs_review') AND r.finished_at IS NOT NULL`, id).
		Scan(&in.owner, &graph, &cost, &item, &inputs, &final)
	var g Graph
	var slots map[string][]Value
	var film []Value
	if err != nil || in.owner <= 0 || cost <= 0 || json.Unmarshal(graph, &g) != nil ||
		json.Unmarshal(inputs, &slots) != nil || json.Unmarshal(final, &film) != nil ||
		len(film) != 1 || film[0].Kind != "video" || film[0].URL == "" {
		t.Fatal("missing completed paid run or final video")
	}
	join, lead := g.directorJoin(), g.node("talent")
	product := slots["product"]
	links, err := g.directorLinks(nil)
	if join == nil || lead == nil || lead.Tool != "talent_pack" || g.node("look") == nil ||
		len(product) != 1 || product[0].Kind != "image" || product[0].URL == "" ||
		err != nil {
		t.Fatal("missing shared product, look, talent or director join")
	}
	if slices.ContainsFunc(g.node("look").Inputs, func(x Input) bool { return x.From == "slot:director_frame" }) {
		frame := slots["director_frame"]
		if len(frame) != 1 || frame[0].Kind != "image" || frame[0].URL == "" {
			t.Fatal("composition reference was planned but not bound")
		}
	}
	in.talent, in.product = pubid.FromAny(lead.Args["talent_id"]), product[0].URL
	if in.talent <= 0 || !slices.ContainsFunc(g.node("look").Inputs, func(x Input) bool {
		return x.Arg == "reference_images" && x.From == "node:talent"
	}) {
		t.Fatal("look does not use the lead talent")
	}
	rows, err := tx.QueryContext(ctx, `SELECT ref,tool,status,superseded,cost_usd,outputs_json,result_json
		FROM ai_flow_run_steps WHERE run_id=? AND item_id=?`, id, item)
	if err != nil {
		t.Fatal("cannot read paid run steps")
	}
	defer rows.Close()
	active := map[string]bool{}
	var sum, credits float64
	var paidVideos int
	for rows.Next() {
		var ref, tool, status string
		var archived bool
		var price float64
		var outputs, result []byte
		if rows.Scan(&ref, &tool, &status, &archived, &price, &outputs, &result) != nil {
			t.Fatal("invalid step record")
		}
		// Superseded paid alternatives still count towards the invoice.
		sum += price
		credits += billing.SettleAmount(price * rate)
		if tool == "generate_video" && price > 0 {
			paidVideos++
		}
		if archived {
			continue
		}
		n := g.node(ref)
		if status != "done" || active[ref] || n == nil || n.Tool != tool {
			t.Fatal("missing, duplicate or unsuccessful active step")
		}
		active[ref] = true
		if tool == "analyze_video" {
			continue // The script is stored in text, not outputs_json.
		}
		var out []Value
		var r struct {
			URL, Model   string
			Director     directorReport `json:"viral_director"`
			Continuation *struct {
				From string
				At   *float64
			}
			Skipped    string `json:"continuation_skipped"`
			References struct {
				Images, Videos int
				Roles          []string
				FullColor      bool `json:"full_color"`
			} `json:"director_references"`
		}
		if json.Unmarshal(outputs, &out) != nil || json.Unmarshal(result, &r) != nil || len(out) == 0 {
			t.Fatal("missing step outputs")
		}
		switch tool {
		case "talent_pack":
			if ref == lead.Ref && (out[0].TalentID.Int64() != in.talent || out[0].URL == "") {
				t.Fatal("lead output does not match the selected talent")
			}
		case "generate_image":
			if ref != "look" || out[0].Kind != "image" || out[0].URL == "" {
				t.Fatal("missing production still")
			}
		case "generate_video":
			v := r.References
			model := strings.ToLower(strings.TrimSpace(r.Model))
			if model == "" || model == "auto" || model == "default" || price <= 0 ||
				len(out) != 1 || out[0].Kind != "video" || r.URL == "" || out[0].URL != r.URL ||
				!v.FullColor || v.Videos != 1 || v.Images != len(v.Roles) || v.Images < 3 ||
				v.Roles[0] != "product" || !slices.Contains(v.Roles, "continuity") || !slices.Contains(v.Roles, "presenter") {
				t.Fatal("missing rendered video, concrete model or full-color director references")
			}
			// A shared still alone is not evidence of a handoff. For this
			// regression set require every planned link to have been exercised.
			link, linked := links[ref]
			frame := r.Continuation
			if r.Skipped != "" || linked != (frame != nil) || linked != slices.Contains(v.Roles, "continuation") ||
				linked && (frame.From != link.previous || frame.At == nil || *frame.At <= 0) {
				t.Fatal("missing, skipped or misdirected continuation frame")
			}
			models[model] = true
		case "concat_video":
			if ref != join.Ref || price != 0 || len(out) != 1 || out[0].URL != film[0].URL ||
				r.URL != film[0].URL || r.Director.Selected == "" || !slices.ContainsFunc(r.Director.Candidates,
				func(s directorScore) bool { return s.Method == r.Director.Selected }) {
				t.Fatal("final output does not match the selected director candidate")
			}
		}
	}
	if rows.Err() != nil || len(active) != len(g.Nodes) || paidVideos == 0 || math.Abs(sum-cost) > .00005 {
		t.Fatal("step coverage or run cost mismatch")
	}
	checkPaidDirectorLedger(t, ctx, tx, id, in.owner, credits, paidVideos)
	return in
}

func checkPaidDirectorLedger(t *testing.T, ctx context.Context, tx *sql.Tx, id, uid int64, credits float64, videos int) {
	t.Helper()
	// Retail charges are in whole credits. Gateway receipts use procurement
	// microdollars. Reconcile each hold separately before adding the charges.
	key := strconv.FormatInt(id, 10)
	var count, mismatches int
	var charged float64
	err := tx.QueryRowContext(ctx, `SELECT COUNT(*),COALESCE(SUM(h.charged),0),
		COALESCE(SUM(h.status<>'closed' OR h.closed_at IS NULL OR
			COALESCE(a.result,'missing')<>'matched' OR a.billed_micro<=0),0)
		FROM ai_credit_holds h LEFT JOIN ai_gateway_reconciliation a
		  ON a.hold_id=h.id AND a.user_id=h.user_id
		WHERE h.ref_type='flow_run' AND h.ref_key=? AND h.user_id=?`, key, uid).
		Scan(&count, &charged, &mismatches)
	if err != nil || count == 0 || mismatches != 0 || charged != credits || charged <= 0 {
		t.Fatal("expected closed, reconciled holds matching the per-step retail charges")
	}
	// Receipts do not store a step ID. Require sufficient distinct settled
	// jobs at each video procurement amount, even when takes cost the same.
	var total, missing int
	err = tx.QueryRowContext(ctx, `SELECT COALESCE(SUM(v.n),0),COALESCE(SUM(v.n>COALESCE(r.n,0)),0)
		FROM (SELECT u.hold_id,u.procurement_micro,COUNT(*) n
			FROM ai_credit_holds h JOIN ai_gateway_usage u ON u.hold_id=h.id AND u.user_id=h.user_id
			JOIN ai_usage_records m ON m.id=u.usage_id AND m.user_id=u.user_id
			WHERE h.ref_type='flow_run' AND h.ref_key=? AND h.user_id=? AND m.kind='video_gen'
			GROUP BY u.hold_id,u.procurement_micro) v
		LEFT JOIN (SELECT g.hold_id,g.amount_micro,COUNT(DISTINCT g.gateway_job_id) n
			FROM ai_credit_holds h JOIN ai_gateway_receipts g ON g.hold_id=h.id AND g.user_id=h.user_id
			WHERE h.ref_type='flow_run' AND h.ref_key=? AND h.user_id=? AND g.state='settled'
			AND g.amount_micro>0 AND g.gateway_job_id<>''
			GROUP BY g.hold_id,g.amount_micro) r
		ON r.hold_id=v.hold_id AND r.amount_micro=v.procurement_micro`, key, uid, key, uid).Scan(&total, &missing)
	if err != nil || total != videos || missing != 0 {
		t.Fatal("missing settled gateway jobs for paid video generation steps")
	}
	t.Logf("verified %d paid video steps and %.0f settled credits", videos, charged)
}

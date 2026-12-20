package flowrun

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"creator-backend/internal/agent"
	"creator-backend/internal/billing"
	"creator-backend/internal/videoanalysis"
)

func testDirectorReview(jump bool) videoanalysis.EditReview {
	r := videoanalysis.EditReview{
		Metrics: map[string]int{"structure": 95, "rhythm": 88, "motion": 80},
		Status:  "unverified", Issues: []string{},
		Seams: []videoanalysis.ReviewSeam{{At: 6, Jump: jump}},
		Shots: []videoanalysis.ReviewShot{{Start: 0, End: 12, Sample: 6, ReviewMotion: &videoanalysis.ReviewMotion{Score: 84}}},
	}
	if jump {
		r.Issues = []string{"seam_jump"}
		r.Metrics["structure"] = 70
		r.Status = "attention"
	}
	return r
}

func TestDirectorNoRegression(t *testing.T) {
	old := testDirectorReview(true)
	repaired := testDirectorReview(false)
	compare := func(x videoanalysis.EditReview, speech string) bool {
		next := scoreMovie("motion", x, alignmentReport{})
		next.Speech = speech
		return betterMovie(scoreMovie("original", old, alignmentReport{}), next, old, x)
	}
	if !compare(repaired, "preserved") || compare(repaired, "changed") || compare(repaired, "unavailable") || compare(old, "preserved") {
		t.Fatal("must improve evidence and preserve speech")
	}
	for _, mutate := range []func(*videoanalysis.EditReview){
		func(r *videoanalysis.EditReview) { r.Shots[0].BlankAt = new(float64) },
		func(r *videoanalysis.EditReview) { r.Shots[0].Loss = true },
		func(r *videoanalysis.EditReview) { r.Shots[0].CutDrift = true },
		func(r *videoanalysis.EditReview) { r.Issues = []string{"insufficient_evidence"} },
		func(r *videoanalysis.EditReview) { r.Metrics["motion"] = 0 },
		func(r *videoanalysis.EditReview) { r.Seams = nil },
		func(r *videoanalysis.EditReview) { r.Shots[0].Score = 55 },
	} {
		other := testDirectorReview(false)
		mutate(&other)
		if compare(other, "preserved") {
			t.Fatal("replaced film with a regression")
		}
	}
}
func TestDirectorResetIncludesHandoff(t *testing.T) {
	req := automaticRelay()
	g := &req.Graph
	for _, ref := range []string{"video0", "video1", "join"} {
		reset := g.descendants(ref)
		more, err := g.expandDirectorReset(reset)
		if err != nil || more != (ref == "video0") || !reset["join"] || reset["video1"] != (ref != "join") || reset["video0"] != (ref == "video0") {
			t.Fatal(ref, reset, more, err)
		}
	}
}

func TestDirectorRepairBlankInsideTake(t *testing.T) {
	r := automaticRelay()
	review := testDirectorReview(false)
	at := 7.3
	review.Shots[0].BlankAt = &at
	if got := repairTarget(&r.Graph, review); got.ref != "video1" || !strings.Contains(got.direction, "blank") {
		t.Fatalf("wrong blank repair target %+v", got)
	}
}

func TestDirectorHighestPriceOnly(t *testing.T) {
	req := automaticRelay()
	req.Graph.node("join").Args[retakeOnceKey] = true
	req.DryRun = true
	est := Estimate{TotalUSD: 1, ItemUSD: []float64{1}}
	quote := func(n *Node) (float64, float64) {
		if n.Ref == "video0" {
			return .72, 30
		}
		return .22, 15
	}
	items := []map[string][]Value{req.Bindings}
	if err := quoteDirectorRetake(&req, &est, items, quote); err != nil || est.TotalUSD != 1.72 || est.ItemUSD[0] != 1.72 || !est.ViralRetakeOnce {
		t.Fatal(est, err)
	}
	req.DryRun = false
	if quoteDirectorRetake(&req, &est, items, quote) == nil {
		t.Fatal("missing approval")
	}
	req.MaxCredits = new(float64)
	if quoteDirectorRetake(&req, &est, append(items, req.Bindings), quote) == nil {
		t.Fatal("batch must not spend a retake")
	}
}

func TestDirectorRetakeTransaction(t *testing.T) {
	if !CanJoinVideo() {
		t.Skip("ffmpeg required")
	}
	for _, mode := range []string{"off", "selected", "kept", "failed", "clean", "cancelled", "overage"} {
		t.Run(mode, func(t *testing.T) {
			ctx := t.Context()
			env, bill := creditsEnv(t, 5000)
			bill.Mode = billing.ModeEnforce
			s := env.svc
			s.KeyFunc = func(context.Context, int64) string { return "offline" }
			req := automaticRelay()
			req.ClientRequestID = "48e172d1-93ea-40ef-8cc1-c83d589387d3"
			join := req.Graph.node("join")
			join.Args[continuousAt] = []float64{}
			req.Bindings["product"][0] = env.photo(0)
			clip := env.photo(1)
			clip.Kind = "video"
			req.Bindings["ref_video"][0] = clip
			var videoCalls atomic.Int32
			s.Runner.Tool = func(ctx context.Context, tool string, args map[string]any, refs []agent.Reference, progress func(string, int)) (map[string]any, error) {
				if tool == "generate_video" && videoCalls.Add(1) > 2 {
					if numArg(args["reference_start"]) != 6 || !strings.Contains(fmt.Sprint(args["prompt"]), "preceding take") {
						return nil, errors.New("wrong retake")
					}
					if mode == "failed" {
						return nil, errors.New("offline failure")
					}
					cost := .1
					if mode == "overage" {
						cost = 50
					}
					return map[string]any{"kind": "video", "url": "/storage/b.mp4", "cost_usd": cost}, nil
				}
				if tool != "concat_video" {
					return previewTool(ctx, tool, args, refs, progress)
				}
				second := refs[1].URL == "/storage/b.mp4"
				if second && mode == "cancelled" {
					if _, err := env.db.Exec("UPDATE ai_flow_runs SET status='cancelled' WHERE user_id=? AND status='running'", env.uid); err != nil {
						return nil, err
					}
				}
				review := testDirectorReview(mode != "clean" && !(second && mode == "selected"))
				m := scoreMovie("original", review, alignmentReport{})
				url := "/storage/initial.mp4"
				if second {
					url = "/storage/new.mp4"
				}
				return map[string]any{"kind": "video", "url": url, "viral_review": review, directorKey: directorReport{Selected: "original", Candidates: []directorScore{m}}}, nil
			}
			req.DryRun = true
			_, before, err := s.Create(ctx, env.uid, &req)
			if err != nil || before.ViralRetakeOnce {
				t.Fatalf("quote %v %+v", err, before)
			}
			if mode != "off" {
				join.Args[retakeOnceKey] = true
			}
			_, estimate, err := s.Create(ctx, env.uid, &req)
			if err != nil || !estimate.ViralDirector || (mode != "off") != (estimate.Credits > before.Credits) {
				t.Fatalf("quote %v %+v", err, estimate)
			}
			req.DryRun = false
			req.MaxCredits = &before.Credits
			if mode != "off" {
				if _, _, err = s.Create(ctx, env.uid, &req); err == nil {
					t.Fatal("accepted base quote for a retake")
				}
			}
			req.MaxCredits = &estimate.Credits
			var concurrent chan int64
			if mode == "selected" {
				concurrent = make(chan int64, 1)
				retry := automaticRelay()
				retry.ClientRequestID, retry.MaxCredits = req.ClientRequestID, req.MaxCredits
				retry.Graph.node("join").Args[continuousAt] = []float64{}
				retry.Graph.node("join").Args[retakeOnceKey] = true
				retry.Bindings["product"][0], retry.Bindings["ref_video"][0] = req.Bindings["product"][0], clip
				go func() {
					id, _, err := s.Create(ctx, env.uid, &retry)
					if err != nil {
						t.Errorf("concurrent request: %v", err)
					}
					concurrent <- id
				}()
			}
			id, _, err := s.Create(ctx, env.uid, &req)
			if concurrent != nil {
				if other := <-concurrent; other != id {
					t.Fatalf("duplicate jobs %d and %d", id, other)
				}
			}
			if err != nil || !s.Wait(id, 10*time.Second) {
				t.Fatalf("run %d %v", id, err)
			}
			if duplicate, _, err := s.Create(ctx, env.uid, &req); err != nil || duplicate != id {
				t.Fatalf("duplicate confirmation got %d instead of %d: %v", duplicate, id, err)
			}
			var itemID int64
			var status, url string
			err = env.db.QueryRow("SELECT id,status,JSON_UNQUOTE(JSON_EXTRACT(final_json,'$[0].url')) FROM ai_flow_run_items WHERE run_id=?", id).Scan(&itemID, &status, &url)
			if err != nil {
				t.Fatal(err)
			}
			steps, err := s.priorSteps(ctx, itemID)
			if err != nil || steps["join"] == nil {
				t.Fatal(err, steps)
			}
			report, _, _, ok := directorEvidence(steps["join"])
			want := mode
			if mode == "overage" {
				want = "kept"
			}
			if mode == "cancelled" {
				s.finishRun(id, "done", "")
				state, _ := env.status(id)
				if state != "cancelled" || status != "cancelled" || report.Retake != "" || url != "/storage/initial.mp4" {
					t.Fatal(state, status, url, report)
				}
				return
			}
			if mode == "off" || mode == "clean" {
				want = ""
			}
			if !ok || report.Retake != want || (videoCalls.Load() == 3) != (want != "") ||
				(steps["video1"].Outputs[0].URL == "/storage/b.mp4") != (mode == "selected") ||
				url != steps["join"].Outputs[0].URL || (url == "/storage/new.mp4") != (mode == "selected") ||
				(status == "done") != (mode == "clean" || mode == "selected") {
				t.Fatalf("wrong selection %s %s %d %+v", url, status, videoCalls.Load(), report)
			}
			key := strconv.FormatInt(id, 10)
			totals := bill.RefTotals(ctx, env.uid, "flow_run", []string{key})[key]
			if totals.Charged > estimate.Credits || totals.Reserved != estimate.Credits || totals.Charged != env.stepCredits(id) || totals.Held != 0 || totals.Refunded <= 0 {
				t.Fatal(totals)
			}
			zero := 0.
			if _, err := s.RerunWithEstimate(ctx, env.uid, id, 0, RerunRequest{From: "join", MaxCredits: &zero}, false); err != nil {
				t.Fatal(err)
			}
			if !s.Wait(id, 10*time.Second) || videoCalls.Load() > 3 || bill.RefTotals(ctx, env.uid, "flow_run", []string{key})[key].Charged != totals.Charged {
				t.Fatal("rejoin spent another video")
			}
		})
	}
}

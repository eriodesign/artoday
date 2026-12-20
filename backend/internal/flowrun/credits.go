package flowrun

import (
	"context"
	"database/sql"
	"encoding/json"
	"log"
	"strconv"

	"creator-backend/internal/agent"
	"creator-backend/internal/billing"
	"creator-backend/internal/mediatools"
	"creator-backend/internal/rustai"
)

// Reserve the EstimateGraph total when creating a run and settle each completed step against that hold.
// Release the remainder on every terminal path. Mark covered tools to prevent duplicate holds.
// Reserve only unfinished work on retry. In enforce mode reject an unfunded start or pause at the first underfunded step.

func runRef(runID int64, title string) billing.Ref {
	return billing.Ref{Type: "flow_run", Key: strconv.FormatInt(runID, 10), Label: firstNonEmpty(title, "流程运行")}
}

func (s *Service) creditsOn() bool { return s.Credits != nil && s.Credits.Enabled() }

// creditsFor converts an estimate in USD into a reservation (whole credits, rounded up).
func (s *Service) creditsFor(usd float64) float64 {
	if s.Credits == nil {
		return billing.ReserveAmount(usd * 100)
	}
	return billing.ReserveAmount(s.Credits.ToCredits(usd))
}

func (s *Service) runTitle(ctx context.Context, runID int64) (uid int64, title string, ok bool) {
	err := s.DB.QueryRowContext(ctx, `SELECT user_id, title FROM ai_flow_runs WHERE id=?`, runID).Scan(&uid, &title)
	return uid, title, err == nil
}

// reserveRun adds a reservation for (remaining) work of a run.
func (s *Service) reserveRun(ctx context.Context, uid, runID int64, title string, usd float64) error {
	if !s.creditsOn() || usd <= 0 {
		return nil
	}
	_, err := s.Credits.ReserveRef(context.WithoutCancel(ctx), uid, runRef(runID, title), s.Credits.ToCredits(usd))
	return err
}

// ensureRunHold keeps a reservation for a run that continues without Create /
// Resume / Rerun (automatic resume after a restart whose reservation was swept).
func (s *Service) ensureRunHold(ctx context.Context, rr *runRow, title string) error {
	if !s.creditsOn() || s.Credits.HasOpen(ctx, rr.uid, runRef(rr.id, title)) {
		return nil
	}
	var queued int
	_ = s.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM ai_flow_run_items WHERE run_id=? AND status='queued'`, rr.id).Scan(&queued)
	if queued == 0 {
		return nil
	}
	return s.reserveRun(ctx, rr.uid, rr.id, title, estimateGraph(&rr.graph, 1, 1, s.quote(ctx, rr.uid, rr.prices)).PerItemUSD*float64(queued))
}

// stepGuard (enforce mode) makes sure the run still holds enough for the next step.
func (s *Service) stepGuard(ctx context.Context, rr *runRow, title string, c float64) error {
	if !s.creditsOn() || !s.Credits.Enforcing() {
		return nil
	}

	if c <= 0 {
		return nil
	}
	return s.Credits.EnsureHeld(context.WithoutCancel(ctx), rr.uid, runRef(rr.id, title), s.Credits.ToCredits(c))
}

// settleStep charges a finished step's actual cost against the run's reservation.
func (s *Service) settleStep(rr *runRow, settlementID, title, stepName, tool string, usd, factor, procurement float64) {
	if !s.creditsOn() || usd <= 0 {
		return
	}
	label := firstNonEmpty(title, "流程运行") + " · " + firstNonEmpty(stepName, agent.ToolDisplayTitle(tool)) + " · 结算"
	kind := "image_gen"
	switch tool {
	case "generate_video":
		kind = "video_gen"
	case "generate_text", "analyze_image", "analyze_video", "qa_check", "rank_candidates", "talent_pack":
		kind = "llm"
	}
	err := s.Credits.SettleRef(context.Background(), rr.uid, runRef(rr.id, title), s.Credits.ToCredits(usd),
		&billing.Usage{SettlementID: settlementID, Kind: kind, Label: label, Details: map[string]any{"run_id": rr.id, "tool": tool, "cost_usd": procurement, "factor": factor, "price_version": rr.prices.Revision}})
	if err != nil {
		log.Printf("[flowrun] settle credits for run %d: %v", rr.id, err)
	}
}

// releaseRun refunds what is left of a run's reservation (the run ended).
func (s *Service) releaseRun(runID int64, why string) {
	if !s.creditsOn() {
		return
	}
	bg := context.Background()
	uid, title, ok := s.runTitle(bg, runID)
	if !ok {
		return
	}
	if err := s.Credits.ReleaseRef(bg, uid, runRef(runID, title), why); err != nil {
		log.Printf("[flowrun] release credits for run %d: %v", runID, err)
	}
}

// remainingUSD estimates the queued work of a run: items to requeue × one item.
func (s *Service) remainingUSD(ctx context.Context, uid, runID int64, g *Graph, prices billing.Pricing, statuses string) float64 {
	var n int
	_ = s.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM ai_flow_run_items WHERE run_id=? AND status IN (`+statuses+`)`, runID).Scan(&n)
	return estimateGraph(g, 1, 1, s.quote(ctx, uid, prices)).PerItemUSD * float64(n)
}

func loadGraph(ctx context.Context, db *sql.DB, runID int64) (*Graph, string, error) {
	var b []byte
	var title string
	if err := db.QueryRowContext(ctx, `SELECT graph_json, title FROM ai_flow_runs WHERE id=?`, runID).Scan(&b, &title); err != nil {
		return nil, "", err
	}
	var g Graph
	if err := json.Unmarshal(b, &g); err != nil {
		return nil, title, err
	}
	return &g, title, nil
}

func (s *Service) quote(ctx context.Context, uid int64, prices billing.Pricing) func(*Node) (float64, float64) {
	quote, _, _ := s.runPricing(ctx, uid, prices)
	return quote
}

// Use retail prices for customer budgets and credits. Media provider limits
// and _media_quote_micro are always based on the unmodified upstream plan.
func (s *Service) catalog(ctx context.Context, uid int64) []rustai.ModelInfo {
	if s.Engine == nil || s.KeyFunc != nil {
		return nil
	}
	return s.Engine.UserCatalog(ctx, uid)
}

func (s *Service) runPricing(ctx context.Context, uid int64, prices billing.Pricing) (func(*Node) (float64, float64), func(string, map[string]any) (*mediatools.Plan, error), func(*Node) float64) {
	return s.catalogPricing(ctx, s.catalog(ctx, uid), prices)
}

func (s *Service) catalogPricing(ctx context.Context, list []rustai.ModelInfo, prices billing.Pricing) (func(*Node) (float64, float64), func(string, map[string]any) (*mediatools.Plan, error), func(*Node) float64) {
	var planMedia func(string, map[string]any) (*mediatools.Plan, error)
	var estimate func(*Node) float64
	if s.Engine != nil && s.KeyFunc == nil {
		planMedia = s.Engine.MediaPlanner(ctx, list)
		if len(list) > 0 {
			estimate = func(n *Node) float64 { return s.Engine.EstimateWithCatalog(nil, n.Tool, n.Args, list) }
		}
	}
	planFor := func(n *Node) *mediatools.Plan {
		if planMedia == nil {
			return nil
		}
		plan, _ := planMedia(n.Tool, n.Args)
		return plan
	}
	factor := func(n *Node) float64 {
		return s.Engine.ToolFactor(prices, nil, n.Tool, n.Args, planFor(n))
	}
	return func(n *Node) (float64, float64) {
		usd, seconds := toolCost(n)
		if n.Tool == "concat_video" {
			return usd, seconds
		}
		plan := planFor(n)
		if plan != nil {
			usd = plan.USD
		} else if estimate != nil {
			if amount := estimate(n); amount > 0 {
				usd = amount
			}
		}
		return s.Credits.BillableUSD(usd * s.Engine.ToolFactor(prices, nil, n.Tool, n.Args, plan)), seconds
	}, planMedia, factor
}

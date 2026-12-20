package handlers

import (
	"encoding/json"
	"net/http"

	"creator-backend/internal/billing"
	"creator-backend/internal/httpx"
	"creator-backend/internal/mediatools"
	"creator-backend/internal/rustai"
)

func (a *App) bmMediaTools(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	list, err := mediatools.Read(ctx, a.DB)
	if err != nil {
		bmFail(w)
		return
	}
	// BM quotes must match the platform key used for generation. Only use
	// the optional read-only directory during initial setup.
	key := a.Executor.ResolveRustAIKey(ctx, 0)
	if key == "" {
		key = a.Cfg.RustAICatalogKey
	}
	models, err := a.RustAI.ListModels(ctx, key, r.Method == "PUT" || r.URL.Query().Get("refresh") == "1")
	if err != nil {
		httpx.Error(w, "engine_models_failed", 502)
		return
	}
	models, err = mediatools.Allowed(ctx, a.DB, models)
	if err != nil {
		bmFail(w)
		return
	}
	if r.Method == "GET" {
		selected := map[string][]string{}
		for _, r := range list {
			p, err := r.DefaultPlan(models)
			if err == nil {
				for _, m := range p.Candidates {
					selected[r.ID] = append(selected[r.ID], m.Code)
				}
			}
		}
		httpx.OK(w, map[string]any{"selected": selected, "items": list, "models": models, "defaults": mediatools.Defaults()})
		return
	}
	var body mediatools.Route
	if httpx.ReadJSON(r, &body) != nil {
		bmInvalid(w)
		return
	}
	for _, d := range list {
		if d.ID != body.ID {
			continue
		}
		body.Name, body.Native = d.Name, d.Native
		if body.Enabled {
			if err = body.Check(models); err != nil {
				httpx.Error(w, err.Error(), 422)
				return
			}
		}
		if body.Enabled {
			if _, err := body.DefaultPlan(models); err != nil {
				httpx.Error(w, err.Error(), 422)
				return
			}
		}
		raw, _ := json.Marshal(body)
		tx, err := a.DB.BeginTx(ctx, nil)
		if err != nil {
			bmFail(w)
			return
		}
		defer tx.Rollback()
		if _, err = tx.ExecContext(ctx, "INSERT INTO ai_media_routes(operation,config_json) VALUES(?,?) ON DUPLICATE KEY UPDATE config_json=VALUES(config_json)", body.ID, raw); err != nil {
			bmFail(w)
			return
		}
		bmCommit(w, r, tx, "配置媒体工具", body.ID, body.Primary+" / "+body.Fallback)
		return
	}
	bmInvalid(w)
}

func (a *App) listMediaTools(w http.ResponseWriter, r *http.Request) {
	uid, ok := httpx.AuthedUserID(r)
	if !ok {
		httpx.Error(w, "unauthorized", 401)
		return
	}
	ctx := r.Context()
	routes, err := mediatools.Read(ctx, a.DB)
	if err != nil {
		bmFail(w)
		return
	}
	blocks, err := a.modelBlocks(ctx)
	if err != nil {
		bmFail(w)
		return
	}
	var models []rustai.ModelInfo
	for _, m := range a.Agent.UserCatalog(ctx, uid) {
		if !blocks[m.Modality+":"+m.ID] {
			models = append(models, m)
		}
	}
	prices, err := a.Billing.Prices(ctx, 0)
	if err != nil {
		bmFail(w)
		return
	}
	var tools []map[string]any
	for _, d := range routes {
		if !d.Enabled {
			continue
		}
		var options []string
		var quotes []mediaUnitPrice
		for _, res := range []string{"", "1k", "2k", "4k", "8k", "720p", "1080p"} {
			if res != d.Resolution && d.ID != "upscale" && d.ID != "video_upscale" && (!d.General() || d.Resolution == "") {
				continue
			}
			units := mediaPrices(d, models, res, a.Billing, prices)
			if len(units) > 0 {
				options = append(options, res)
				quotes = append(quotes, units...)
			}
		}
		tools = append(tools, map[string]any{"id": d.ID, "name": d.Name, "resolution": d.Resolution, "options": options, "unit_prices": quotes, "available": len(options) > 0})
	}
	httpx.OK(w, map[string]any{"items": tools})
}

// One output per input. Video starts at the minimum three billable seconds.
type mediaUnitPrice struct {
	Resolution string  `json:"resolution"`
	Garments   int     `json:"garments"`
	USD        float64 `json:"usd"`
	Credits    float64 `json:"credits"`
}

func mediaPrices(d mediatools.Route, models []rustai.ModelInfo, res string, ledger *billing.Service, prices billing.Pricing) []mediaUnitPrice {
	first, last := 0, 0
	if d.ID == "try_on" {
		first, last = 1, 3
	}
	var quotes []mediaUnitPrice
	for garments := first; garments <= last; garments++ {
		refs := 1 + garments
		if d.Video() {
			refs = 0
		}
		plan, err := d.Resolve(models, res, 3, refs)
		if err != nil || plan.Resolution != res {
			continue
		}
		model := plan.Candidates[0]
		usd := ledger.BillableUSD(plan.USD * prices.Factor(model.Modality, model.Code, d.ID))
		credits := billing.ReserveAmount(ledger.ToCredits(usd))
		quotes = append(quotes, mediaUnitPrice{res, garments, usd, credits})
	}
	return quotes
}

package handlers

import (
	"encoding/json"
	"fmt"
	"math"
	"net/http"

	"creator-backend/internal/billing"
	"creator-backend/internal/httpx"
	"creator-backend/internal/mediatools"
	"github.com/go-sql-driver/mysql"
)

type pricingItem struct {
	Key   string  `json:"key"`
	Name  string  `json:"name"`
	Role  string  `json:"role"`
	Model string  `json:"model,omitempty"`
	Cost  float64 `json:"cost"`
	Unit  string  `json:"unit"`
}

func (a *App) bmPricing(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	prices, err := a.Billing.Prices(ctx, 0)
	if err != nil {
		bmFail(w)
		return
	}
	key := a.Executor.ResolveRustAIKey(ctx, 0)
	if key == "" {
		key = a.Cfg.RustAICatalogKey
	}
	if key == "" {
		httpx.Error(w, "missing_platform_key", 422)
		return
	}
	models, err := a.RustAI.ListModels(ctx, key, r.URL.Query().Get("refresh") == "1")
	if err != nil || len(models) == 0 {
		httpx.Error(w, "engine_models_failed", 502)
		return
	}
	routes, err := mediatools.Read(ctx, a.DB)
	if err != nil {
		bmFail(w)
		return
	}
	allowed := map[string]bool{}
	var list []pricingItem
	for _, m := range models {
		if m.Code == "" || m.PriceSource == "public" {
			continue
		}
		k := "model:" + m.Code
		if allowed[k] {
			continue
		}
		allowed[k] = true
		allowed["type:"+m.Modality] = true
		unit := "每次"
		if m.Modality == "video" {
			unit = "5 秒"
		} else if m.Modality == "image" {
			unit = "每张"
		} else {
			unit = "估算 / 次"
		}
		list = append(list, pricingItem{k, m.DisplayName, m.Modality, m.Code, m.Quote("", 5), unit})
	}
	if len(list) == 0 {
		httpx.Error(w, "platform_catalog_missing", 502)
		return
	}
	usable, err := mediatools.Allowed(ctx, a.DB, models)
	if err != nil {
		bmFail(w)
		return
	}
	for _, d := range routes {
		k := "route:" + d.ID
		allowed[k] = true
		item := pricingItem{Key: k, Name: d.Name, Role: "image", Unit: "单次上限"}
		if d.Video() {
			item.Role = "video"
			item.Unit = "3 秒上限"
		}
		if p, e := d.DefaultPlan(usable); e == nil && len(p.Candidates) > 0 {
			item.Cost = p.USD
			item.Model = p.Candidates[0].Code
		}
		list = append(list, item)
	}
	if r.Method == http.MethodGet {
		prices.Aliases = nil
		httpx.OK(w, map[string]any{"settings": prices, "items": list, "rate": a.Billing.CreditsPerUSD()})
		return
	}
	var next billing.Pricing
	if httpx.ReadJSON(r, &next) != nil || !billing.ValidFactor(next.Base) || next.Overrides == nil || next.FX < 0.01 || next.FX > 1000 || math.IsNaN(next.FX) {
		bmInvalid(w)
		return
	}
	if next.Revision != prices.Revision {
		httpx.Error(w, "pricing_changed", 409)
		return
	}
	for k, v := range next.Overrides {
		if !billing.ValidFactor(v) || (!allowed[k] && prices.Overrides[k] != v) {
			bmInvalid(w)
			return
		}
	}
	next.Index(models)
	next.Revision++
	raw, err := json.Marshal(next)
	if err != nil {
		bmInvalid(w)
		return
	}
	tx, err := a.DB.BeginTx(ctx, nil)
	if err != nil {
		bmFail(w)
		return
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, "INSERT INTO ai_credit_pricing(revision,settings,actor_id) VALUES (?,?,?)", next.Revision, raw, httpx.UserID(r)); err != nil {
		if m, ok := err.(*mysql.MySQLError); ok && m.Number == 1062 {
			httpx.Error(w, "pricing_changed", 409)
			return
		}
		bmFail(w)
		return
	}
	bmCommit(w, r, tx, "发布积分定价", fmt.Sprintf("第 %d 版", next.Revision), fmt.Sprintf("默认 %g 倍 → %g 倍，独立规则 %d 条，试算汇率 %g", prices.Base, next.Base, len(next.Overrides), next.FX))
}

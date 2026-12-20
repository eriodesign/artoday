package handlers

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"

	"creator-backend/internal/billing"
	"creator-backend/internal/db"
	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
)

// GetMyCredits returns the balance, held and available credits, billing mode and exchange rate.
func (a *App) GetMyCredits(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	snap, err := a.Billing.Snapshot(r.Context(), uid)
	if err != nil {
		httpx.Error(w, "query_failed", 500)
		return
	}

	var planID sql.NullInt64
	_ = a.DB.QueryRowContext(r.Context(), "SELECT current_plan_id FROM users WHERE id = ?", uid).Scan(&planID)

	var planObj any
	if planID.Valid && planID.Int64 > 0 {
		var id int64
		var code, name string
		var mc int
		if a.DB.QueryRowContext(r.Context(), "SELECT id, code, name, monthly_credits FROM ai_billing_plans WHERE id = ?", planID.Int64).Scan(&id, &code, &name, &mc) == nil {
			planObj = map[string]any{"id": pubid.Of(id), "code": code, "name": name, "monthly_credits": mc}
		}
	}

	var used30d, usedMonth float64
	if err := a.DB.QueryRowContext(r.Context(), `SELECT
 COALESCE(SUM(IF(recorded_at>=DATE_SUB(NOW(),INTERVAL 30 DAY),credits,0)),0),
 COALESCE(SUM(IF(recorded_at>=DATE_FORMAT(NOW(),'%Y-%m-01'),credits,0)),0)
 FROM ai_usage_records WHERE user_id=? AND recorded_at>=DATE_SUB(NOW(),INTERVAL 31 DAY)`, uid).Scan(&used30d, &usedMonth); err != nil {
		httpx.Error(w, "query_failed", 500)
		return
	}

	httpx.OK(w, map[string]any{
		"balance":         snap.Balance,
		"reserved":        snap.Reserved,
		"available":       snap.Available,
		"mode":            string(a.Billing.Mode),
		"credits_per_usd": a.Billing.CreditsPerUSD(),
		"plan":            planObj,
		"used_last_30d":   billing.WholeCredits(used30d),
		"used_this_month": billing.WholeCredits(usedMonth),
	})
}

// GetMyCreditLedger lists recent entries first and pages with limit and before_id.
// credits is signed. Holds and charges are negative, refunds and grants positive.
// Holds and releases change availability without changing the balance. Only charges and grants change balance_after.
func (a *App) GetMyCreditLedger(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	limit := httpx.QueryInt(r, "limit", 50)
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	before := httpx.QueryID(r, "before_id")
	rows, err := a.Billing.Entries(r.Context(), uid, limit, before)
	if err != nil {
		httpx.Error(w, "query_failed", http.StatusInternalServerError)
		return
	}
	snap, err := a.Billing.Snapshot(r.Context(), uid)
	if err != nil {
		httpx.Error(w, "query_failed", 500)
		return
	}
	var next any
	if len(rows) == limit {
		next = rows[len(rows)-1].ID
	}
	httpx.OK(w, map[string]any{
		"balance": snap.Balance, "reserved": snap.Reserved, "available": snap.Available,
		"rows": rows, "next_before_id": next,
	})
}

// AdminGrantCredits: POST /api/admin/credits/grant {user_id | email, credits, note}
// Only the admin console and explicitly listed administrators can grant credits.
func (a *App) AdminGrantCredits(w http.ResponseWriter, r *http.Request) {
	if !a.isNodeAdmin(r) {
		httpx.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	var body struct {
		UserID  pubid.ID `json:"user_id"`
		Email   string   `json:"email"`
		Credits float64  `json:"credits"`
		Note    string   `json:"note"`
	}
	if err := httpx.ReadJSON(r, &body); err != nil {
		httpx.Error(w, "invalid_json", http.StatusBadRequest)
		return
	}
	uid := body.UserID.Int64()
	if uid <= 0 && body.Email != "" {
		_ = a.DB.QueryRowContext(r.Context(), `SELECT id FROM users WHERE email=?`, body.Email).Scan(&uid)
	}
	if uid <= 0 {
		httpx.Error(w, "user_not_found", http.StatusNotFound)
		return
	}
	if body.Credits == 0 {
		httpx.Error(w, "credits_required", http.StatusUnprocessableEntity)
		return
	}
	note := body.Note
	if note == "" {
		note = "管理员 " + pubid.Encode(httpx.UserID(r))
	}
	snap, err := a.Billing.Grant(r.Context(), uid, body.Credits, note)
	if err != nil {
		httpx.Error(w, err.Error(), http.StatusUnprocessableEntity)
		return
	}
	httpx.OK(w, map[string]any{"user_id": pubid.Of(uid), "granted": body.Credits, "balance": snap.Balance, "reserved": snap.Reserved, "available": snap.Available})
}

// creditErr writes 402 insufficient_credits for a refused reservation; false when err is something else.
func creditErr(w http.ResponseWriter, err error, extra map[string]any) bool {
	var ie *billing.InsufficientError
	if !errors.As(err, &ie) {
		return false
	}
	data := map[string]any{"code": billing.ErrCodeInsufficient, "message": ie.Error(), "need": ie.Need, "available": ie.Available}
	for k, v := range extra {
		data[k] = v
	}
	httpx.Error(w, billing.ErrCodeInsufficient, http.StatusPaymentRequired, data)
	return true
}

func (a *App) GetMyUsage(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	days := httpx.QueryInt(r, "days", 30)
	if days <= 0 || days > 365 {
		days = 30
	}
	rows, err := a.DB.QueryContext(r.Context(),
		`SELECT DATE_FORMAT(recorded_at, '%Y-%m-%d') AS day, kind, SUM(credits) AS credits, COUNT(*) AS n
		 FROM ai_usage_records
		 WHERE user_id = ? AND recorded_at >= DATE_SUB(NOW(), INTERVAL ? DAY)
		 GROUP BY day, kind
		 ORDER BY day DESC`, uid, days)
	if err != nil {
		httpx.Error(w, "query_failed", http.StatusInternalServerError)
		return
	}
	defer rows.Close()

	list := []map[string]any{}
	for rows.Next() {
		var day, kind string
		var credits float64
		var n int
		if rows.Scan(&day, &kind, &credits, &n) == nil {
			list = append(list, map[string]any{"day": day, "kind": kind, "credits": billing.WholeCredits(credits), "n": n})
		}
	}
	httpx.OK(w, map[string]any{"days": days, "rows": list})
}

func (a *App) GetMyTransactions(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	limit := httpx.QueryInt(r, "limit", 50)
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	bal, _ := a.Billing.Balance(r.Context(), uid)
	rows, err := a.DB.QueryContext(r.Context(),
		`SELECT id, delta, balance_after, reason, ref_type, ref_id, note, created_at
		 FROM ai_credit_transactions WHERE user_id = ? ORDER BY id DESC LIMIT ?`, uid, limit)
	if err != nil {
		httpx.Error(w, "query_failed", http.StatusInternalServerError)
		return
	}
	defer rows.Close()

	list := []map[string]any{}
	for rows.Next() {
		var id int64
		var delta, after float64
		var reason, ca string
		var refType, note sql.NullString
		var refID sql.NullInt64
		if rows.Scan(&id, &delta, &after, &reason, &refType, &refID, &note, &ca) == nil {
			list = append(list, map[string]any{
				"id": pubid.Of(id), "delta": delta, "balance_after": after, "reason": reason,
				"ref_type": db.NullStr(refType), "ref_id": pubid.OfNull(refID),
				"note": db.NullStr(note), "created_at": ca,
			})
		}
	}
	httpx.OK(w, map[string]any{"balance": bal, "rows": list})
}

func (a *App) ListBillingPlans(w http.ResponseWriter, r *http.Request) {
	rows, err := a.DB.QueryContext(r.Context(),
		`SELECT id, code, name, monthly_price_cents, monthly_credits, features_json, stripe_price_id
		 FROM ai_billing_plans WHERE active = 1 ORDER BY sort_order ASC, id ASC`)
	if err != nil {
		httpx.Error(w, "query_failed", http.StatusInternalServerError)
		return
	}
	defer rows.Close()

	list := []map[string]any{}
	for rows.Next() {
		var id int64
		var code, name string
		var price, credits int
		var fj, spid sql.NullString
		if rows.Scan(&id, &code, &name, &price, &credits, &fj, &spid) == nil {
			var features any
			if fj.Valid {
				_ = json.Unmarshal([]byte(fj.String), &features)
			}
			list = append(list, map[string]any{
				"id": pubid.Of(id), "code": code, "name": name, "monthly_price_cents": price,
				"monthly_credits": credits, "features_json": features, "stripe_price_id": db.NullStr(spid),
			})
		}
	}
	httpx.OK(w, list)
}

func (a *App) BillingCheckout(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	var body struct {
		PlanID pubid.ID `json:"plan_id"`
	}
	_ = httpx.ReadJSON(r, &body)
	if body.PlanID <= 0 {
		httpx.Error(w, "invalid_plan_id", http.StatusBadRequest)
		return
	}
	var credits int
	var name string
	if err := a.DB.QueryRowContext(r.Context(), "SELECT name, monthly_credits FROM ai_billing_plans WHERE id = ? AND active=1", body.PlanID.Int64()).Scan(&name, &credits); err != nil {
		httpx.Error(w, "plan_not_found", http.StatusNotFound)
		return
	}
	// Until payment processing is configured, restrict direct grants to NODE_ADMIN_USER_IDS
	// to prevent users from bypassing enforcement by crediting their own accounts.
	if !a.isNodeAdmin(r) {
		httpx.Error(w, "checkout_unavailable", http.StatusForbidden, map[string]any{"message": "在线支付还没有开通，请联系管理员充值"})
		return
	}
	if _, err := a.Billing.Grant(r.Context(), uid, float64(credits), "套餐（开发发放）："+name); err != nil {
		httpx.Error(w, err.Error(), http.StatusUnprocessableEntity)
		return
	}
	_, _ = a.DB.ExecContext(r.Context(), "UPDATE users SET current_plan_id = ? WHERE id = ?", body.PlanID.Int64(), uid)
	httpx.OK(w, map[string]any{
		"mode":    "dev_grant",
		"url":     "/billing",
		"credits": credits,
	})
}

func (a *App) BillingWebhook(w http.ResponseWriter, r *http.Request) {
	httpx.OK(w, map[string]any{"received": true})
}

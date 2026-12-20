package handlers

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"creator-backend/internal/billing"
	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
	"creator-backend/internal/rustai"
	"github.com/go-sql-driver/mysql"
)

func (a *App) accountEnabled(ctx context.Context, uid int64) bool {
	if a.Cfg.AuthMode == "mock" {
		return true
	}
	var suspended bool
	return a.DB.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM ai_bm_suspensions WHERE user_id=?) OR (EXISTS(SELECT 1 FROM ai_enterprise_accounts WHERE user_id=? AND removed_at IS NOT NULL) AND NOT EXISTS(SELECT 1 FROM ai_enterprise_accounts WHERE user_id=? AND removed_at IS NULL))", uid, uid, uid).Scan(&suspended) == nil && !suspended
}

type auditWriter struct {
	http.ResponseWriter
	status int
}

func (w *auditWriter) WriteHeader(status int) {
	w.status = status
	w.ResponseWriter.WriteHeader(status)
}

// Do not persist request bodies (including engine credentials and skill prompts).
func (a *App) auditChange(action string, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		aw := &auditWriter{ResponseWriter: w}
		next(aw, r)
		if aw.status >= 200 && aw.status < 300 {
			target := r.URL.Path
			if len(target) > 191 {
				target = r.Pattern
			}
			if _, err := a.DB.ExecContext(context.WithoutCancel(r.Context()), "INSERT INTO ai_bm_operations(actor_id,action,target,detail) VALUES(?,?,?,?)", httpx.UserID(r), action, target, r.Method); err != nil {
				log.Printf("记录平台操作失败 %v", err)
			}
		}
	}
}
func (a *App) checkAccount(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if uid, ok := httpx.AuthedUserID(r); ok && a.Cfg.AuthMode != "mock" {
			var suspended bool
			var version int64
			err := a.DB.QueryRowContext(r.Context(), "SELECT auth_version, EXISTS(SELECT 1 FROM ai_bm_suspensions WHERE user_id=users.id) OR (EXISTS(SELECT 1 FROM ai_enterprise_accounts WHERE user_id=users.id AND removed_at IS NOT NULL) AND NOT EXISTS(SELECT 1 FROM ai_enterprise_accounts WHERE user_id=users.id AND removed_at IS NULL)) FROM users WHERE id=?", uid).Scan(&version, &suspended)
			if err != nil && err != sql.ErrNoRows {
				httpx.Error(w, "account_check_failed", 503)
				return
			}
			if err != nil || version != httpx.SessionVersion(r) {
				httpx.Error(w, "session_expired", 401)
				return
			}
			if suspended {
				httpx.Error(w, "account_disabled", 403)
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func (a *App) bmRoutes(mux *http.ServeMux) {
	for pattern, h := range map[string]http.HandlerFunc{
		"GET /api/bm/enterprises": a.enterprises, "POST /api/bm/enterprises": a.enterprises,
		"GET /api/bm/enterprises/{id}": a.enterprise(true), "POST /api/bm/enterprises/{id}": a.enterprise(true),
		"POST /api/bm/community":        a.auditChange("发布系统采集", a.communityPublish(true)),
		"DELETE /api/bm/community/{id}": a.auditChange("下架社区作品", a.communityRemove(true)),
		"GET /api/bm/topups":            a.listTopups(true), "DELETE /api/bm/topups/{id}": a.closeTopup(true),
		"GET /api/bm/reconciliation": a.bmReconciliation,
		"GET /api/bm/overview":       a.bmOverview, "GET /api/bm/users": a.bmUsers, "PUT /api/bm/users/{id}": a.bmUserUpdate,
		"POST /api/bm/credits": a.bmAdjust, "GET /api/bm/ledger": a.bmLedger, "GET /api/bm/audit": a.bmAudit,
		"GET /api/bm/plans": a.bmPlans, "PUT /api/bm/plans/{id}": a.bmPlanUpdate,
		"GET /api/bm/media-tools": a.bmMediaTools, "PUT /api/bm/media-tools": a.bmMediaTools,
		"GET /api/bm/pricing": a.bmPricing, "PUT /api/bm/pricing": a.bmPricing,
		"GET /api/bm/models": a.bmModels, "PUT /api/bm/models": a.bmModelUpdate,
	} {
		handler := h
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			uid, ok := httpx.AuthedUserID(r)
			if !ok || !a.isSuperAdmin(r.Context(), uid) {
				httpx.Error(w, "forbidden", 403)
				return
			}
			w.Header().Set("Cache-Control", "no-store")
			handler(w, r)
		})
	}
}

func bmFail(w http.ResponseWriter)    { httpx.Error(w, "bm_operation_failed", 500) }
func bmInvalid(w http.ResponseWriter) { httpx.Error(w, "invalid_input", 422) }
func bmOffset(r *http.Request) int    { return max(0, min(1000000, httpx.QueryInt(r, "page", 1)-1)) * 25 }
func bmSearch(r *http.Request) string { return "%" + strings.TrimSpace(r.URL.Query().Get("q")) + "%" }
func bmList[T any](w http.ResponseWriter, rows *sql.Rows, scan func() (T, error)) {
	defer rows.Close()
	list := []T{}
	for rows.Next() {
		v, err := scan()
		if err != nil {
			bmFail(w)
			return
		}
		list = append(list, v)
	}
	if rows.Err() != nil {
		bmFail(w)
		return
	}
	httpx.OK(w, map[string]any{"items": list[:min(25, len(list))], "more": len(list) > 25})
}
func (a *App) bmOverview(w http.ResponseWriter, r *http.Request) {
	var total, blocked, negative int
	var held, added, used float64
	err := a.DB.QueryRowContext(r.Context(), `SELECT
 (SELECT COUNT(*) FROM users WHERE id NOT IN (SELECT user_id FROM ai_bm_account)),
 (SELECT COUNT(*) FROM ai_bm_suspensions),
 (SELECT COUNT(*) FROM users WHERE credits_balance<0),
 (SELECT COALESCE(SUM(GREATEST(reserved-charged,0)),0) FROM ai_credit_holds WHERE status='open'),
 (SELECT COALESCE(SUM(delta),0) FROM ai_credit_transactions WHERE (reason='topup' OR (reason='grant' AND label LIKE '人工充值%')) AND created_at>=DATE_FORMAT(NOW(),'%Y-%m-01')),
 (SELECT COALESCE(SUM(credits),0) FROM ai_usage_records WHERE recorded_at>=DATE_FORMAT(NOW(),'%Y-%m-01'))`).Scan(&total, &blocked, &negative, &held, &added, &used)
	if err != nil {
		bmFail(w)
		return
	}
	prices, err := a.Billing.Prices(r.Context(), 0)
	if err != nil {
		bmFail(w)
		return
	}
	httpx.OK(w, map[string]any{"base": prices.Base, "users": total, "blocked": blocked, "negative": negative, "reserved": held, "added": billing.WholeCredits(added), "used": billing.WholeCredits(used), "rate": a.Billing.CreditsPerUSD(), "mode": a.Billing.Mode})
}

type accountRow struct {
	Enterprise string   `json:"enterprise"`
	Role       string   `json:"enterprise_role"`
	Removed    bool     `json:"removed"`
	ID         pubid.ID `json:"id"`
	Name       string   `json:"name"`
	Email      string   `json:"email"`
	Plan       string   `json:"plan"`
	Balance    float64  `json:"balance"`
	Reserved   float64  `json:"reserved"`
	Disabled   bool     `json:"disabled"`
}

func (a *App) bmUsers(w http.ResponseWriter, r *http.Request) {
	q := bmSearch(r)
	filter := map[string]string{"disabled": " AND s.user_id IS NOT NULL", "active": " AND s.user_id IS NULL", "negative": " AND u.credits_balance<0"}[r.URL.Query().Get("filter")]
	if uid, ok := pubid.Parse(r.URL.Query().Get("user")); ok {
		filter += fmt.Sprintf(" AND u.id=%d", uid)
	}
	rows, err := a.DB.QueryContext(r.Context(), `SELECT u.id,COALESCE(u.name,''),u.email,COALESCE(p.name,'未订阅'),u.credits_balance,
 (SELECT COALESCE(SUM(GREATEST(h.reserved-h.charged,0)),0) FROM ai_credit_holds h WHERE h.user_id=u.id AND h.status='open'),s.user_id IS NOT NULL, COALESCE((SELECT GROUP_CONCAT(c.name ORDER BY c.id SEPARATOR '、') FROM ai_enterprise_accounts b JOIN ai_enterprises c ON b.enterprise_id=c.id WHERE b.user_id=u.id AND b.removed_at IS NULL),e.name,''),COALESCE(m.role,''),m.removed_at IS NOT NULL
 FROM users u LEFT JOIN ai_enterprise_accounts m ON m.id=(SELECT x.id FROM ai_enterprise_accounts x WHERE x.user_id=u.id ORDER BY x.removed_at IS NOT NULL,x.enterprise_id LIMIT 1) LEFT JOIN ai_enterprises e ON e.id=m.enterprise_id LEFT JOIN ai_bm_suspensions s ON s.user_id=u.id LEFT JOIN ai_billing_plans p ON p.id=u.current_plan_id
 WHERE u.id NOT IN (SELECT user_id FROM ai_bm_account) AND (u.email LIKE ? OR u.name LIKE ?)`+filter+" ORDER BY u.id DESC LIMIT 26 OFFSET ?", q, q, bmOffset(r))
	if err != nil {
		bmFail(w)
		return
	}
	bmList(w, rows, func() (v accountRow, e error) {
		e = rows.Scan(&v.ID, &v.Name, &v.Email, &v.Plan, &v.Balance, &v.Reserved, &v.Disabled, &v.Enterprise, &v.Role, &v.Removed)
		return
	})
}
func bmCommit(w http.ResponseWriter, r *http.Request, tx *sql.Tx, action, target, detail string) {
	if _, err := tx.ExecContext(r.Context(), "INSERT INTO ai_bm_operations(actor_id,action,target,detail) VALUES(?,?,?,?)", httpx.UserID(r), action, target, detail); err != nil || tx.Commit() != nil {
		bmFail(w)
		return
	}
	httpx.OK(w, map[string]bool{"ok": true})
}
func (a *App) bmUserUpdate(w http.ResponseWriter, r *http.Request) {
	uid, ok := pubid.Parse(r.PathValue("id"))
	var input struct {
		Disabled *bool     `json:"disabled"`
		Plan     *pubid.ID `json:"plan_id"`
	}
	if !ok || uid <= 0 || uid == httpx.UserID(r) || httpx.ReadJSON(r, &input) != nil || (input.Disabled == nil) == (input.Plan == nil) {
		bmInvalid(w)
		return
	}
	ctx := r.Context()
	tx, err := a.DB.BeginTx(ctx, nil)
	if err != nil {
		bmFail(w)
		return
	}
	defer tx.Rollback()
	var email string
	if tx.QueryRowContext(ctx, "SELECT email FROM users WHERE id=? FOR UPDATE", uid).Scan(&email) != nil {
		httpx.Error(w, "unknown_user", 404)
		return
	}
	action := "启用账户"
	detail := email
	if input.Plan != nil {
		action = "调整套餐"
		var name string
		if tx.QueryRowContext(ctx, "SELECT name FROM ai_billing_plans WHERE id=? AND active=1", input.Plan.Int64()).Scan(&name) != nil {
			bmInvalid(w)
			return
		}
		detail += " · " + name
		_, err = tx.ExecContext(ctx, "UPDATE users SET current_plan_id=? WHERE id=?", input.Plan.Int64(), uid)
	} else if *input.Disabled {
		action = "停用账户"
		_, err = tx.ExecContext(ctx, "INSERT INTO ai_bm_suspensions(user_id) VALUES(?) ON DUPLICATE KEY UPDATE user_id=user_id", uid)
	} else {
		_, err = tx.ExecContext(ctx, "DELETE FROM ai_bm_suspensions WHERE user_id=?", uid)
	}
	if err != nil {
		bmFail(w)
		return
	}
	bmCommit(w, r, tx, action, pubid.Encode(uid), detail)
}

var receiptPattern = regexp.MustCompile(`^[a-zA-Z0-9_-]{6,64}$`)

func (a *App) bmAdjust(w http.ResponseWriter, r *http.Request) {
	var b struct {
		User          pubid.ID  `json:"user_id"`
		Order         *pubid.ID `json:"order_id"`
		Kind          string
		Amount        float64
		Receipt, Note string
	}
	if httpx.ReadJSON(r, &b) != nil {
		bmInvalid(w)
		return
	}
	uid := b.User.Int64()
	label := map[string]string{"topup": "人工充值", "add": "补发积分", "subtract": "扣减积分"}[b.Kind]
	b.Note = strings.TrimSpace(b.Note)
	if label == "" || uid <= 0 || uid == httpx.UserID(r) || !receiptPattern.MatchString(b.Receipt) || b.Amount <= 0 || b.Amount > 10000000 || math.Trunc(b.Amount) != b.Amount || b.Note == "" || len([]rune(b.Note)) > 140 {
		bmInvalid(w)
		return
	}
	var order int64
	if b.Order != nil {
		order = b.Order.Int64()
		if order <= 0 || b.Kind != "topup" {
			bmInvalid(w)
			return
		}
	}
	if b.Kind == "subtract" {
		b.Amount = -b.Amount
	}
	snap, err := a.Billing.Adjust(r.Context(), httpx.UserID(r), uid, b.Amount, label, b.Receipt, b.Note, order)
	if err != nil {
		var dup *mysql.MySQLError
		var insufficient *billing.InsufficientError
		switch {
		case errors.As(err, &dup) && dup.Number == 1062:
			httpx.Error(w, "duplicate_receipt", 409)
		case errors.As(err, &insufficient):
			httpx.Error(w, "insufficient_credits", 422)
		case errors.Is(err, billing.ErrTopupClosed):
			httpx.Error(w, "request_closed", 409)
		case errors.Is(err, sql.ErrNoRows):
			httpx.Error(w, "user_not_found", 404)
		default:
			bmFail(w)
		}
		return
	}
	httpx.OK(w, snap)
}
func (a *App) bmLedger(w http.ResponseWriter, r *http.Request) {
	filter := r.URL.Query().Get("filter")
	uid, _ := pubid.Parse(r.URL.Query().Get("user"))
	q := bmSearch(r)
	rows, err := a.DB.QueryContext(r.Context(), `SELECT t.id,u.email,t.reason,t.delta,t.balance_after,COALESCE(t.label,t.note,''),COALESCE(t.ref_key,''),t.created_at,COALESCE(t.credits,t.delta)
 FROM ai_credit_transactions t JOIN users u ON u.id=t.user_id WHERE (?=0 OR t.user_id=?) AND (?='' OR t.reason=? OR (?='manual' AND t.reason IN ('grant','adjust','topup'))) AND (u.email LIKE ? OR u.name LIKE ? OR t.ref_key LIKE ?) ORDER BY t.id DESC LIMIT 26 OFFSET ?`, uid, uid, filter, filter, filter, q, q, q, bmOffset(r))
	if err != nil {
		bmFail(w)
		return
	}
	bmList(w, rows, func() (map[string]any, error) {
		var id int64
		var email, reason, label, ref, created string
		var delta, balance, credits float64
		err := rows.Scan(&id, &email, &reason, &delta, &balance, &label, &ref, &created, &credits)
		return map[string]any{"id": pubid.Of(id), "email": email, "reason": reason, "delta": billing.WholeCredits(delta), "balance": billing.WholeCredits(balance), "label": label, "ref": ref, "time": created, "credits": billing.WholeCredits(credits)}, err
	})
}
func (a *App) bmAudit(w http.ResponseWriter, r *http.Request) {
	rows, err := a.DB.QueryContext(r.Context(), `SELECT o.id,IF(b.user_id IS NULL,u.email,'bm'),o.action,o.target,o.detail,COALESCE(o.receipt,''),o.created_at FROM ai_bm_operations o JOIN users u ON u.id=o.actor_id LEFT JOIN ai_bm_account b ON b.user_id=u.id ORDER BY o.id DESC LIMIT 26 OFFSET ?`, bmOffset(r))
	if err != nil {
		bmFail(w)
		return
	}
	bmList(w, rows, func() (map[string]any, error) {
		var id int64
		var actor, action, target, detail, receipt, created string
		err := rows.Scan(&id, &actor, &action, &target, &detail, &receipt, &created)
		return map[string]any{"id": pubid.Of(id), "actor": actor, "action": action, "target": target, "detail": detail, "receipt": receipt, "time": created}, err
	})
}

type bmPlan struct {
	ID      pubid.ID `json:"id"`
	Name    string   `json:"name"`
	Price   int      `json:"price"`
	Credits int      `json:"credits"`
	Active  bool     `json:"active"`
}

func (a *App) bmPlans(w http.ResponseWriter, r *http.Request) {
	rows, err := a.DB.QueryContext(r.Context(), "SELECT id,name,monthly_price_cents,monthly_credits,active FROM ai_billing_plans ORDER BY sort_order,id LIMIT 26 OFFSET ?", bmOffset(r))
	if err != nil {
		bmFail(w)
		return
	}
	bmList(w, rows, func() (p bmPlan, e error) { e = rows.Scan(&p.ID, &p.Name, &p.Price, &p.Credits, &p.Active); return })
}
func (a *App) bmPlanUpdate(w http.ResponseWriter, r *http.Request) {
	var b bmPlan
	id, ok := pubid.Parse(r.PathValue("id"))
	if !ok || httpx.ReadJSON(r, &b) != nil || id != b.ID.Int64() || strings.TrimSpace(b.Name) == "" || len([]rune(b.Name)) > 48 || b.Price < 0 || b.Price > 100000000 || b.Credits < 0 || b.Credits > 10000000 {
		bmInvalid(w)
		return
	}
	tx, err := a.DB.BeginTx(r.Context(), nil)
	if err != nil {
		bmFail(w)
		return
	}
	defer tx.Rollback()
	var old string
	if tx.QueryRowContext(r.Context(), "SELECT name FROM ai_billing_plans WHERE id=? FOR UPDATE", id).Scan(&old) != nil {
		httpx.Error(w, "missing_plan", 404)
		return
	}
	if _, err = tx.ExecContext(r.Context(), "UPDATE ai_billing_plans SET name=?,monthly_price_cents=?,monthly_credits=?,active=? WHERE id=?", strings.TrimSpace(b.Name), b.Price, b.Credits, b.Active, id); err != nil {
		bmFail(w)
		return
	}
	bmCommit(w, r, tx, "维护套餐", old, fmt.Sprintf("%s · ¥%.2f · %d 积分 · 上架 %t", b.Name, float64(b.Price)/100, b.Credits, b.Active))
}
func (a *App) modelBlocks(ctx context.Context) (map[string]bool, error) {
	rows, err := a.DB.QueryContext(ctx, "SELECT modality,model FROM ai_bm_model_blocks")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]bool{}
	for rows.Next() {
		var role, model string
		if err := rows.Scan(&role, &model); err != nil {
			return nil, err
		}
		out[role+":"+model] = true
	}
	return out, rows.Err()
}
func (a *App) bmModels(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()
	key := a.Executor.ResolveRustAIKey(ctx, 0)
	shared := key != ""
	list, err := a.RustAI.ListModels(ctx, key, r.URL.Query().Get("refresh") == "1")
	if err != nil {
		httpx.Error(w, "engine_models_failed", 502)
		return
	}
	blocked, err := a.modelBlocks(ctx)
	if err != nil {
		bmFail(w)
		return
	}
	var host string
	if endpoint, e := url.Parse(a.RustAI.BaseURL); e == nil {
		host = endpoint.Host
	}
	prices, err := a.Billing.Prices(ctx, 0)
	if err != nil {
		bmFail(w)
		return
	}
	factors := map[string]float64{}
	for _, m := range list {
		factors[m.Code] = prices.Factor(m.Modality, m.Code, "")
	}
	calls, err := a.Agent.ModelCalls(ctx, 0, list, blocked)
	if err != nil {
		bmFail(w)
		return
	}
	httpx.OK(w, map[string]any{"defaults": calls, "factors": factors, "items": list, "blocked": blocked, "rate": a.Billing.CreditsPerUSD(), "host": host, "shared": shared})
}
func (a *App) bmModelUpdate(w http.ResponseWriter, r *http.Request) {
	var b struct {
		Modality, Model string
		Enabled         *bool
	}
	if httpx.ReadJSON(r, &b) != nil || b.Enabled == nil || !modelCode.MatchString(b.Model) || !map[string]bool{"image": true, "video": true, "text": true, "vision": true, "audio": true}[b.Modality] {
		bmInvalid(w)
		return
	}
	ctx := r.Context()
	tx, err := a.DB.BeginTx(ctx, nil)
	if err != nil {
		bmFail(w)
		return
	}
	defer tx.Rollback()
	action := "启用模型"
	if *b.Enabled {
		_, err = tx.ExecContext(ctx, "DELETE FROM ai_bm_model_blocks WHERE modality=? AND model=?", b.Modality, b.Model)
	} else {
		action = "停用模型"
		_, err = tx.ExecContext(ctx, "INSERT INTO ai_bm_model_blocks(modality,model) VALUES(?,?) ON DUPLICATE KEY UPDATE model=model", b.Modality, b.Model)
	}
	if err != nil {
		bmFail(w)
		return
	}
	bmCommit(w, r, tx, action, b.Model, b.Modality)
}
func (a *App) modelAllowed(ctx context.Context, key, role, model string) error {
	blocks, err := a.modelBlocks(ctx)
	if err != nil || len(blocks) == 0 {
		return err
	}
	catalog, err := a.RustAI.ListModels(ctx, key, false)
	if err != nil {
		return err
	}
	if rustai.Blocked(catalog, blocks, role, model) {
		return errors.New("此模型已由平台停用，请更换模型")
	}
	return nil
}

package handlers

import (
	"database/sql"
	"errors"
	"net/http"

	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
	"github.com/go-sql-driver/mysql"
)

// The customer sees their own request history. The BM queue is oldest first.
func (a *App) listTopups(admin bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		uid, ok := httpx.AuthedUserID(r)
		if !ok {
			httpx.Error(w, "unauthorized", 401)
			return
		}
		q := "SELECT t.id,t.user_id,u.email,t.plan_name,t.price_cents,t.credits,t.status,t.created_at FROM ai_topups t JOIN users u ON u.id=t.user_id "
		var rows *sql.Rows
		var err error
		if admin {
			rows, err = a.DB.QueryContext(r.Context(), q+"WHERE t.status='pending' ORDER BY t.id LIMIT 26 OFFSET ?", bmOffset(r))
		} else {
			rows, err = a.DB.QueryContext(r.Context(), q+"WHERE t.user_id=? ORDER BY t.id DESC LIMIT 26 OFFSET ?", uid, bmOffset(r))
		}
		if err != nil {
			bmFail(w)
			return
		}
		bmList(w, rows, func() (map[string]any, error) {
			var id, user pubid.ID
			var email, plan, status, created string
			var price, credits int
			err := rows.Scan(&id, &user, &email, &plan, &price, &credits, &status, &created)
			return map[string]any{"id": id, "user": user, "email": email, "plan": plan, "price": price, "credits": credits, "status": status, "time": created}, err
		})
	}
}

func (a *App) requestTopup(w http.ResponseWriter, r *http.Request) {
	uid, ok := httpx.AuthedUserID(r)
	if !ok || a.isSuperAdmin(r.Context(), uid) {
		httpx.Error(w, "forbidden", 403)
		return
	}
	var b struct {
		Plan    pubid.ID `json:"plan_id"`
		Price   int
		Credits int
	}
	if httpx.ReadJSON(r, &b) != nil || b.Plan <= 0 || b.Price <= 0 || b.Credits <= 0 {
		bmInvalid(w)
		return
	}
	// Freeze the exact published offer shown at confirmation. No money or credits move here.
	res, err := a.DB.ExecContext(r.Context(), `INSERT INTO ai_topups(user_id,plan_id,plan_name,price_cents,credits)
 SELECT ?,id,name,monthly_price_cents,monthly_credits FROM ai_billing_plans
 WHERE id=? AND active=1 AND monthly_price_cents=? AND monthly_credits=?`, uid, b.Plan.Int64(), b.Price, b.Credits)
	var dup *mysql.MySQLError
	if errors.As(err, &dup) && dup.Number == 1062 {
		httpx.Error(w, "pending_request", 409)
		return
	}
	if err != nil {
		bmFail(w)
		return
	}
	if n, _ := res.RowsAffected(); n != 1 {
		httpx.Error(w, "offer_changed", 409)
		return
	}
	id, _ := res.LastInsertId()
	httpx.OK(w, map[string]any{"id": pubid.Of(id)}, 201)
}

func (a *App) closeTopup(admin bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		uid, ok := httpx.AuthedUserID(r)
		if !ok {
			httpx.Error(w, "unauthorized", 401)
			return
		}
		id, ok := pubid.Parse(r.PathValue("id"))
		if !ok || id <= 0 {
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
		var result sql.Result
		if admin {
			result, err = tx.ExecContext(ctx, "UPDATE ai_topups SET status='rejected',resolved_at=NOW() WHERE id=? AND status='pending'", id)
		} else {
			result, err = tx.ExecContext(ctx, "UPDATE ai_topups SET status='cancelled',resolved_at=NOW() WHERE id=? AND user_id=? AND status='pending'", id, uid)
		}
		if err != nil {
			bmFail(w)
			return
		}
		if n, _ := result.RowsAffected(); n != 1 {
			httpx.Error(w, "request_closed", 409)
			return
		}
		if admin {
			bmCommit(w, r, tx, "驳回充值", pubid.Encode(id), "未入账")
			return
		}
		if tx.Commit() != nil {
			bmFail(w)
			return
		}
		httpx.OK(w, map[string]bool{"ok": true})
	}
}

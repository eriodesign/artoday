package handlers

import (
	"database/sql"
	"net/http"
	"strings"

	"creator-backend/internal/httpx"
)

// Called only through bmRoutes. Expose ledger links, never prompts, credentials or upstream payloads.
func (a *App) bmReconciliation(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	filter := r.URL.Query().Get("result")
	rows, err := a.DB.QueryContext(ctx, "SELECT result,COUNT(*),SUM(billed_micro),SUM(procurement_micro),SUM(difference_micro),SUM(waived_credits) FROM ai_gateway_reconciliation GROUP BY result ORDER BY result")
	if err != nil {
		bmFail(w)
		return
	}
	summaries := []map[string]any{}
	for rows.Next() {
		var kind string
		var count, billed, procurement, diff, waived int64
		if rows.Scan(&kind, &count, &billed, &procurement, &diff, &waived) != nil {
			rows.Close()
			bmFail(w)
			return
		}
		summaries = append(summaries, map[string]any{"result": kind, "holds": count, "billed_micro": billed, "procurement_micro": procurement, "difference_micro": diff, "waived_credits": waived})
	}
	rows.Close()
	if rows.Err() != nil {
		bmFail(w)
		return
	}
	rows, err = a.DB.QueryContext(ctx, "SELECT hold_id,ref_type,result,attempts,unresolved,billed_micro,procurement_micro,difference_micro,charged,waived_credits,created_at FROM ai_gateway_reconciliation WHERE (?='' OR result=?) ORDER BY hold_id DESC LIMIT 25 OFFSET ?", filter, filter, bmOffset(r))
	if err != nil {
		bmFail(w)
		return
	}
	defer rows.Close()
	items := []map[string]any{}
	ids := map[int64]map[string]any{}

	for rows.Next() {
		var hid, attempts, pending, amt, proc, diff, waived int64
		var credits float64
		var typ, state, at string
		if rows.Scan(&hid, &typ, &state, &attempts, &pending, &amt, &proc, &diff, &credits, &waived, &at) != nil {
			bmFail(w)
			return
		}
		item := map[string]any{"hold_id": hid, "type": typ, "result": state, "attempts": attempts, "unresolved": pending, "billed_micro": amt, "procurement_micro": proc, "difference_micro": diff, "charged_credits": credits, "waived_credits": waived, "created_at": at, "receipts": []map[string]any{}}
		items = append(items, item)
		ids[hid] = item

	}
	if rows.Err() != nil {
		bmFail(w)
		return
	}
	if len(ids) > 0 {
		ph := make([]string, 0, len(ids))
		qArgs := make([]any, 0, len(ids))
		for id := range ids {
			ph = append(ph, "?")
			qArgs = append(qArgs, id)
		}
		links, e := a.DB.QueryContext(ctx,
			"SELECT hold_id,request_ref,gateway_job_id,state,amount_micro FROM ai_gateway_receipts WHERE hold_id IN ("+strings.Join(ph, ",")+") ORDER BY hold_id,created_at,request_ref",
			qArgs...)
		if e != nil {
			bmFail(w)
			return
		}
		for links.Next() {
			var hid int64
			var ref, state string
			var job sql.NullString
			var amount sql.NullInt64
			if links.Scan(&hid, &ref, &job, &state, &amount) != nil {
				links.Close()
				bmFail(w)
				return
			}
			item := ids[hid]
			if item == nil {
				continue
			}
			list := item["receipts"].([]map[string]any)
			if len(list) >= 100 {
				continue
			}
			receipt := map[string]any{"ref": ref, "state": state, "job_id": job.String}
			if amount.Valid {
				receipt["amount_micro"] = amount.Int64
			}
			item["receipts"] = append(list, receipt)
		}
		links.Close()
		if links.Err() != nil {
			bmFail(w)
			return
		}
		for _, item := range ids {
			item["has_more_receipts"] = item["attempts"].(int64) > 100
		}
	}
	var latest any
	var status, at string
	var remoteN, localN, remote, local, unresolved int64
	e := a.DB.QueryRowContext(ctx, "SELECT result,checked_at,gateway_count,recorded_count,gateway_micro,recorded_micro,unresolved FROM ai_gateway_checks ORDER BY id DESC LIMIT 1").Scan(&status, &at, &remoteN, &localN, &remote, &local, &unresolved)
	if e == nil {
		latest = map[string]any{"result": status, "checked_at": at, "gateway_count": remoteN, "recorded_count": localN, "gateway_micro": remote, "recorded_micro": local, "difference_micro": remote - local, "unresolved": unresolved}
	} else if e != sql.ErrNoRows {
		bmFail(w)
		return
	}
	httpx.OK(w, map[string]any{"currency": "USD", "key_totals": latest, "summary": summaries, "items": items, "page_size": 25, "scope": "tracked_holds"})
}

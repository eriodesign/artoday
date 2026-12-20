package billing

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

type fundingKey struct{}
type funding struct {
	uid, id int64
	ref     Ref
}

// Bind the transport to the hold selected by the server, never a client header.
func WithHold(ctx context.Context, h Hold) context.Context {
	return context.WithValue(ctx, fundingKey{}, funding{h.UserID, h.ID, h.Ref})
}
func WithRun(ctx context.Context, uid int64, ref Ref) context.Context {
	return MarkCovered(context.WithValue(ctx, fundingKey{}, funding{uid, 0, ref}))
}

type gatewayTransport struct {
	service *Service
	origin  *url.URL
	next    http.RoundTripper
	// receipts registers each call with the hosted gateway (X-Suanxi-Ref) for
	// later reconciliation. The built-in gateway has no receipts endpoint.
	receipts bool
}

// InstallGateway protects every billable POST, including retries and nested calls.
func (s *Service) InstallGateway(client *http.Client, base string) error {
	return s.install(client, base, true)
}

// InstallHoldCheck requires an open credit hold for every billable POST
// without registering receipts (built-in gateway with enforced credits).
func (s *Service) InstallHoldCheck(client *http.Client, base string) error {
	return s.install(client, base, false)
}

func (s *Service) install(client *http.Client, base string, receipts bool) error {
	origin, err := url.Parse(base)
	if err != nil || origin.Host == "" || origin.User != nil || (origin.Scheme != "http" && origin.Scheme != "https") {
		return errors.New("invalid gateway origin")
	}
	if !s.Enforcing() || s.DB == nil {
		return errors.New("real gateway requires enforced billing")
	}
	next := client.Transport
	if next == nil {
		next = http.DefaultTransport
	}
	client.Transport = &gatewayTransport{s, origin, next, receipts}
	client.CheckRedirect = func(req *http.Request, via []*http.Request) error { return http.ErrUseLastResponse }
	return nil
}

func (g *gatewayTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	if r.Method != http.MethodPost {
		return g.next.RoundTrip(r)
	}
	fail := func(err error) (*http.Response, error) {
		if r.Body != nil {
			_ = r.Body.Close()
		}
		return nil, err
	}
	ctx := r.Context()
	f, ok := ctx.Value(fundingKey{}).(funding)
	if !ok || f.uid <= 0 || !g.service.Enforcing() || r.URL.Host != g.origin.Host || r.URL.Scheme != g.origin.Scheme || r.Header.Get("Authorization") == "" {
		return fail(errors.New("模型调用缺少有效的计费预留"))
	}
	if !g.receipts {
		var ok int
		err := g.service.DB.QueryRowContext(ctx, `SELECT 1 FROM ai_credit_holds
 WHERE user_id=? AND status='open' AND reserved>charged AND ((? > 0 AND id=?) OR
 (? = 0 AND ref_type='flow_run' AND ref_type=? AND ref_key=?)) LIMIT 1`, f.uid, f.id, f.id, f.id, f.ref.Type, truncate(f.ref.Key, 64)).Scan(&ok)
		if err != nil {
			return fail(errors.New("积分预留已释放或不足"))
		}
		return g.next.RoundTrip(r)
	}
	var id [16]byte
	if _, err := rand.Read(id[:]); err != nil {
		return fail(err)
	}
	ref := hex.EncodeToString(id[:])
	// The INSERT itself is conditional, so a stale or already released reservation cannot authorize a new call.
	res, err := g.service.DB.ExecContext(ctx, `INSERT INTO ai_gateway_receipts(request_ref,hold_id,user_id,next_check)
 SELECT ?,id,user_id,DATE_ADD(NOW(),INTERVAL 5 SECOND) FROM ai_credit_holds
 WHERE user_id=? AND status='open' AND reserved>charged AND ((? > 0 AND id=?) OR
 (? = 0 AND ref_type='flow_run' AND ref_type=? AND ref_key=?)) ORDER BY id LIMIT 1`, ref, f.uid, f.id, f.id, f.id, f.ref.Type, truncate(f.ref.Key, 64))
	if err != nil {
		return fail(fmt.Errorf("无法登记调用凭证: %w", err))
	}
	if n, e := res.RowsAffected(); e != nil || n != 1 {
		return fail(errors.New("积分预留已释放或不足"))
	}
	req := r.Clone(ctx)
	req.Header.Set("X-Suanxi-Ref", ref)
	resp, err := g.next.RoundTrip(req)
	if resp != nil {
		commit, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
		defer cancel()
		if _, e := g.service.DB.ExecContext(commit, "UPDATE ai_gateway_receipts SET http_status=? WHERE request_ref=?", resp.StatusCode, ref); e != nil {
			log.Printf("[billing] pending receipt status update failed: %v", e)
		}
	}
	return resp, err
}

type receipt struct {
	Ref    string `json:"ref"`
	ID     string `json:"job_id"`
	State  string `json:"state"`
	Amount *int64 `json:"amount_micro"`
}

// This never submits billable work or edits user balances. Only a final, key-scoped
// receipt can recognize cost. Timeouts are unknown, never a zero-cost success.
func (s *Service) reconcileBatch(ctx context.Context, client *http.Client, base, key string) (int, error) {
	if key == "" {
		return 0, errors.New("platform key unavailable")
	}
	rows, err := s.DB.QueryContext(ctx, "SELECT request_ref FROM ai_gateway_receipts WHERE state IN ('pending','review') AND next_check<=NOW() ORDER BY next_check LIMIT 64")
	if err != nil {
		return 0, err
	}
	var refs []string
	wanted := map[string]bool{}
	for rows.Next() {
		var ref string
		if err = rows.Scan(&ref); err != nil {
			rows.Close()
			return 0, err
		}
		refs = append(refs, ref)
		wanted[ref] = true
	}
	rows.Close()
	if err = rows.Err(); err != nil || len(refs) == 0 {
		return 0, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(base, "/")+"/v1/account/receipts", nil)
	if err != nil {
		return 0, err
	}
	req.Header.Set("Authorization", "Bearer "+key)
	req.Header.Set("X-Suanxi-Refs", strings.Join(refs, ","))
	resp, err := client.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return 0, fmt.Errorf("gateway receipt status %d", resp.StatusCode)
	}
	var result struct {
		Currency string    `json:"currency"`
		Items    []receipt `json:"items"`
	}
	if err = json.NewDecoder(io.LimitReader(resp.Body, 128<<10)).Decode(&result); err != nil || result.Currency != "USD" || result.Items == nil {
		return 0, errors.New("invalid gateway receipt batch")
	}
	for _, x := range result.Items {
		job, e := strconv.ParseInt(x.ID, 10, 64)
		if !wanted[x.Ref] || e != nil || job <= 0 || x.Amount == nil || *x.Amount < 0 || (x.State == "refunded" && *x.Amount != 0) {
			return 0, errors.New("inconsistent gateway receipt")
		}
		switch x.State {
		case "pending", "settled", "refunded", "review":
		default:
			return 0, errors.New("unknown gateway receipt status")
		}
		delete(wanted, x.Ref)
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	for _, x := range result.Items {
		_, err = tx.ExecContext(ctx, `UPDATE ai_gateway_receipts SET gateway_job_id=?,state=IF(?='pending' AND created_at<NOW()-INTERVAL 2 HOUR,'review',?),
  amount_micro=?,checks=checks+1,next_check=TIMESTAMPADD(SECOND,IF(?='review' OR checks>150,600,15),NOW())
  WHERE request_ref=? AND state IN ('pending','review') AND (gateway_job_id IS NULL OR gateway_job_id=?)`, x.ID, x.State, x.State, *x.Amount, x.State, x.Ref, x.ID)
		if err != nil {
			return 0, err
		}
	}
	for ref := range wanted {
		_, err = tx.ExecContext(ctx, `UPDATE ai_gateway_receipts SET state=CASE
   WHEN checks>=2 AND http_status IN (400,401,402,403,404,413,422,429) THEN 'rejected'
   WHEN created_at<NOW()-INTERVAL 10 MINUTE THEN 'review' ELSE 'pending' END,
   checks=checks+1,next_check=TIMESTAMPADD(SECOND,IF(checks>10,600,20),NOW())
   WHERE request_ref=? AND state IN ('pending','review') AND gateway_job_id IS NULL`, ref)
		if err != nil {
			return 0, err
		}
	}
	return len(refs), tx.Commit()
}

func (s *Service) RunReconciliation(ctx context.Context, client *http.Client, base string, getKey func(context.Context) string) {
	timer := time.NewTimer(time.Second)
	defer timer.Stop()
	var reportAt time.Time
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
		check, cancel := context.WithTimeout(ctx, 20*time.Second)
		key := getKey(check)
		delay := 10 * time.Second
		if key != "" {
			n, err := s.reconcileBatch(check, client, base, key)
			if err != nil {
				log.Printf("[billing] reconciliation deferred: %v", err)
			} else if n == 64 {
				delay = 100 * time.Millisecond
			}
		}
		if time.Now().After(reportAt) {
			reportAt = time.Now().Add(5 * time.Minute)
			if result, err := s.checkGatewayTotals(check, client, base, key); err != nil {
				log.Printf("[billing] gateway totals unavailable: %v", err)
			} else if result == "review" {
				log.Print("[billing] platform key totals need review")
			}
			var count int
			if err := s.DB.QueryRowContext(check, "SELECT COUNT(*) FROM ai_gateway_reconciliation WHERE result NOT IN ('matched','pending','open')").Scan(&count); err != nil {
				log.Printf("[billing] reconciliation summary unavailable: %v", err)
			} else if count > 0 {
				log.Printf("[billing] %d gateway reconciliation exceptions need review", count)
			}
		}
		cancel()
		timer.Reset(delay)
	}
}

func markStep(ctx context.Context, tx *sql.Tx, uid int64, ref Ref, step string) (bool, error) {
	if step == "" {
		return true, nil
	}
	digest := sha256.Sum256([]byte(fmt.Sprintf("%d/%s/%s/%s", uid, ref.Type, ref.Key, step)))
	r, err := tx.ExecContext(ctx, "INSERT IGNORE INTO ai_credit_step_settlements(user_id,step_digest) VALUES(?,?)", uid, hex.EncodeToString(digest[:]))
	if err != nil {
		return false, err
	}
	n, err := r.RowsAffected()
	return n == 1, err
}

// Check both directions: a request submitted outside Creator won't have a
// local reference. Compare against the lifetime counters on the dedicated key.
// Key rotation must retain its numeric id and counters. Never reset the baseline.
func (s *Service) checkGatewayTotals(ctx context.Context, client *http.Client, base, key string) (string, error) {
	if key == "" {
		return "", errors.New("platform key unavailable")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(base, "/")+"/v1/account/balance", nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+key)
	req.Header.Set("Cache-Control", "no-cache")
	resp, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return "", fmt.Errorf("gateway totals status %d", resp.StatusCode)
	}
	var a struct {
		ID       string `json:"key_id"`
		Currency string `json:"currency"`
		Spent    string `json:"total_spent_usd"`
		Count    *int64 `json:"total_requests"`
	}
	if err = json.NewDecoder(io.LimitReader(resp.Body, 32<<10)).Decode(&a); err != nil || a.Currency != "USD" || a.Count == nil || *a.Count < 0 {
		return "", errors.New("invalid gateway balance")
	}
	id, e := strconv.ParseInt(a.ID, 10, 64)
	dollars, fraction, ok := strings.Cut(a.Spent, ".")
	if e != nil || id <= 0 || !ok || dollars == "" || fraction == "" || len(fraction) > 6 || strings.Trim(dollars+fraction, "0123456789") != "" {
		return "", errors.New("invalid gateway counters")
	}
	micro, err := strconv.ParseInt(dollars+fraction+strings.Repeat("0", 6-len(fraction)), 10, 64)
	if err != nil {
		return "", errors.New("gateway counter overflow")
	}
	var recorded, amount, unresolved, reviews int64
	err = s.DB.QueryRowContext(ctx, `SELECT COUNT(gateway_job_id),COALESCE(SUM(IF(state='settled',amount_micro,0)),0),
 COALESCE(SUM(state IN ('pending','review')),0),COALESCE(SUM(state='review'),0) FROM ai_gateway_receipts`).Scan(&recorded, &amount, &unresolved, &reviews)
	if err != nil {
		return "", err
	}
	state := "matched"
	switch {
	case reviews > 0 || *a.Count > recorded+unresolved:
		state = "review"
	case unresolved > 0:
		state = "pending"
	case recorded != *a.Count || amount != micro:
		state = "review"
	}
	_, err = s.DB.ExecContext(ctx, `INSERT INTO ai_gateway_checks(key_id,gateway_count,recorded_count,gateway_micro,recorded_micro,unresolved,result)
 VALUES(?,?,?,?,?,?,?)`, a.ID, *a.Count, recorded, micro, amount, unresolved, state)
	return state, err
}

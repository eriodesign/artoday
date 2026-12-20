package billing

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math"
	"strconv"
	"strings"
	"time"

	"creator-backend/internal/pubid"
)

// Reserve at confirmation, charge actual usage and release the difference. Refund failures in full.
//
//   - Multiply USD cost by CREDITS_PER_USD and the effective rate multiplier.
//   - Round each hold and settlement up. Charge overruns directly even when the balance becomes negative.
//   - Only grants and settlements change users.credits_balance. Subtract open holds to get available credits.
//   - CREDITS_MODE off skips the ledger, track records without blocking and enforce rejects insufficient funds.
//   - Persist holds across restarts. SweepStale releases inactive holds after two hours at startup and periodically.
//
// Lock the user row FOR UPDATE before any hold rows to serialize writes in a consistent order.
// Reject missing users in enforce mode and skip their ledger entries in other modes.

// Mode is CREDITS_MODE.
type Mode string

const (
	ModeOff     Mode = "off"
	ModeTrack   Mode = "track"
	ModeEnforce Mode = "enforce"
)

// ParseMode reads CREDITS_MODE; anything unknown is track.
func ParseMode(s string) Mode {
	switch Mode(strings.ToLower(strings.TrimSpace(s))) {
	case ModeOff:
		return ModeOff
	case ModeEnforce:
		return ModeEnforce
	default:
		return ModeTrack
	}
}

// ErrCodeInsufficient is the machine-readable error code for a refused reservation.
const ErrCodeInsufficient = "insufficient_credits"

// InsufficientError is returned in enforce mode when a reservation exceeds the available credits.
type InsufficientError struct {
	Need      float64 // Credits
	Available float64
	Scope     string // Display scope for a step or a whole run
}

func (e *InsufficientError) Error() string {
	return fmt.Sprintf("积分不足：%s预计 %s 积分，可用 %s 积分", firstNonEmpty(e.Scope, "这一步"), FormatCredits(e.Need), FormatCredits(math.Max(0, e.Available)))
}

// Ref names what a reservation is for.
type Ref struct {
	Type  string // tool_call | flow_run
	Key   string // tool call id / run id
	Label string // Localized purpose, such as image generation or batch model swap
}

func (r Ref) scope() string {
	if r.Type == "flow_run" {
		return "这次运行"
	}
	return "这一步"
}

// Hold is a reservation.
type Hold struct {
	ID       int64
	UserID   int64
	Ref      Ref
	Reserved float64
	Charged  float64
	Refunded float64
	Open     bool
}

// Remaining is the part of the reservation not yet charged.
func (h Hold) Remaining() float64 { return math.Max(0, round4(h.Reserved-h.Charged)) }

// Snapshot is a user's credit position.
type Snapshot struct {
	Balance   float64 `json:"balance"`
	Reserved  float64 `json:"reserved"`
	Available float64 `json:"available"`
}

// Outcome is attached to tool results as `credits`.
type Outcome struct {
	Reserved  float64 `json:"reserved"`
	Charged   float64 `json:"charged"`
	Refunded  float64 `json:"refunded"`
	Balance   float64 `json:"balance"`
	Available float64 `json:"available"`
}

// Map is the JSON shape of an outcome inside a tool result map.
func (o *Outcome) Map() map[string]any {
	return map[string]any{
		"reserved": WholeCredits(o.Reserved), "charged": WholeCredits(o.Charged), "refunded": WholeCredits(o.Refunded),
		"balance": WholeCredits(o.Balance), "available": WholeCredits(o.Available),
	}
}

// Usage describes a settlement for ai_usage_records (the usage page aggregates it by kind).
type Usage struct {
	SettlementID string
	Kind         string // image_gen | video_gen | llm
	Label        string // overrides the ledger label of the settle row
	Details      map[string]any
}

// Totals sums every reservation of one ref (a flow run may have several: start, resume, rerun).
type Totals struct {
	Reserved float64 `json:"reserved"`
	Charged  float64 `json:"charged"`
	Refunded float64 `json:"refunded"`
	Held     float64 `json:"held"` // still reserved right now
}

// ─── conversions ───

func (s *Service) perUSD() float64 {
	if s.PerUSD > 0 {
		return s.PerUSD
	}
	return 100
}

// CreditsPerUSD is the configured rate.
func (s *Service) CreditsPerUSD() float64 { return s.perUSD() }

// Enabled reports whether new reservations / charges are recorded.
func (s *Service) Enabled() bool { return s != nil && s.Mode != ModeOff }

// Enforcing reports whether reservations beyond the available credits are refused.
func (s *Service) Enforcing() bool { return s != nil && s.Mode == ModeEnforce }

// ToCredits converts engine USD to raw (unrounded) credits.
func (s *Service) ToCredits(usd float64) float64 {
	if usd <= 0 {
		return 0
	}
	return usd * s.perUSD()
}

// WholeCredits rounds the magnitude and only then applies the transaction sign.
// Ignore floating point noise at integer boundaries. A positive cost, however
// small, consumes at least one credit.
func WholeCredits(v float64) float64 {
	if v == 0 {
		return 0
	}
	return math.Copysign(math.Max(1, math.Ceil(math.Abs(v)-1e-9)), v)
}

func ReserveAmount(c float64) float64 { return WholeCredits(math.Max(0, c)) }
func SettleAmount(c float64) float64  { return ReserveAmount(c) }

// BillableUSD expresses an integer charge in the retail unit used by existing
// run budgets and estimates. Never use it for supplier limits or cost records.
func (s *Service) BillableUSD(retail float64) float64 {
	rate := 100.0
	if s != nil {
		rate = s.perUSD()
	}
	return SettleAmount(retail*rate) / rate
}

func FormatCredits(v float64) string { return strconv.FormatFloat(WholeCredits(v), 'f', 0, 64) }

func round4(v float64) float64 { return math.Round(v*10000) / 10000 }

func firstNonEmpty(v ...string) string {
	for _, s := range v {
		if strings.TrimSpace(s) != "" {
			return s
		}
	}
	return ""
}

// ─── context: steps of a server flow run are billed by the run, not per tool call ───

type coveredKey struct{}

// MarkCovered marks ctx as billed by an enclosing reservation (a flow run), so tool
// calls made with it do not reserve again.
func MarkCovered(ctx context.Context) context.Context {
	return context.WithValue(ctx, coveredKey{}, true)
}

// IsCovered reports whether ctx is billed by an enclosing reservation.
func IsCovered(ctx context.Context) bool { v, _ := ctx.Value(coveredKey{}).(bool); return v }

// ─── transactions ───

type ledgerTx struct {
	tx       *sql.Tx
	uid      int64
	balance  float64
	reserved float64
}

// begin locks the user row; ok=false when the user does not exist (nothing is recorded).
func (s *Service) begin(ctx context.Context, uid int64) (*ledgerTx, bool, error) {
	if s == nil || s.DB == nil || uid <= 0 {
		return nil, false, nil
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, false, err
	}
	t, err := lockLedger(ctx, tx, uid)
	if errors.Is(err, sql.ErrNoRows) {
		_ = tx.Rollback()
		return nil, false, nil
	}
	if err != nil {
		_ = tx.Rollback()
		return nil, false, err
	}
	return t, true, nil
}

func lockLedger(ctx context.Context, tx *sql.Tx, uid int64) (*ledgerTx, error) {
	t := &ledgerTx{tx: tx, uid: uid}
	if err := tx.QueryRowContext(ctx, `SELECT credits_balance FROM users WHERE id=? FOR UPDATE`, uid).Scan(&t.balance); err != nil {
		return nil, err
	}
	err := tx.QueryRowContext(ctx, `SELECT COALESCE(SUM(GREATEST(reserved-charged,0)),0) FROM ai_credit_holds WHERE user_id=? AND status='open'`, uid).Scan(&t.reserved)
	return t, err
}

// ChargeRemix shares the caller's transaction with the new project and entitlement.
// Unlike a model estimate, this is a fixed purchase and cannot overdraw even in track mode.
func (s *Service) ChargeRemix(ctx context.Context, tx *sql.Tx, uid, postID int64, price int) error {
	if !s.Enabled() || price <= 0 {
		return errors.New("invalid remix charge")
	}
	t, err := lockLedger(ctx, tx, uid)
	if err != nil {
		return err
	}
	if float64(price) > t.available() {
		return &InsufficientError{Need: float64(price), Available: t.available(), Scope: "复刻画布"}
	}
	ref := Ref{Type: "community_remix", Key: strconv.FormatInt(postID, 10), Label: "社区画布复刻"}
	_, err = s.settleTx(ctx, t, nil, ref, float64(price), &Usage{Kind: ref.Type, Label: ref.Label})
	return err
}

func (t *ledgerTx) available() float64 { return round4(t.balance - t.reserved) }

func (t *ledgerTx) snapshot() Snapshot {
	return Snapshot{Balance: WholeCredits(t.balance), Reserved: WholeCredits(t.reserved), Available: WholeCredits(t.available())}
}

// entry appends a ledger row; delta moves the balance (0 for reserve / refund).
func (t *ledgerTx) entry(ctx context.Context, kind string, credits, delta float64, h *Hold, ref Ref, label string) error {
	delta = round4(delta)
	if delta != 0 {
		t.balance = round4(t.balance + delta)
		if _, err := t.tx.ExecContext(ctx, `UPDATE users SET credits_balance=? WHERE id=?`, t.balance, t.uid); err != nil {
			return err
		}
	}
	var holdID, refID any
	if h != nil && h.ID > 0 {
		holdID = h.ID
	}
	if n, err := strconv.ParseInt(ref.Key, 10, 64); err == nil && n > 0 {
		refID = n
	}
	var refType, refKey any
	if ref.Type != "" {
		refType = ref.Type
	}
	if ref.Key != "" {
		refKey = truncate(ref.Key, 64)
	}
	_, err := t.tx.ExecContext(ctx, `INSERT INTO ai_credit_transactions
		(user_id, delta, credits, balance_after, available_after, reason, label, ref_type, ref_id, ref_key, hold_id, note)
		VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
		t.uid, delta, round4(credits), t.balance, t.available(), kind, truncate(label, 191), refType, refID, refKey, holdID, nil)
	return err
}

func (t *ledgerTx) usage(ctx context.Context, credits, waived float64, u *Usage, h *Hold) error {
	ref := h.Ref
	if (credits <= 0 && waived <= 0) || u == nil || u.Kind == "" {
		return nil
	}
	d := map[string]any{"ref_type": ref.Type, "ref_key": ref.Key, "label": ref.Label}
	for k, v := range u.Details {
		d[k] = v
	}
	usd, _ := d["cost_usd"].(float64)
	if math.IsNaN(usd) || math.IsInf(usd, 0) || usd < 0 || usd > 1e10 {
		return errors.New("invalid procurement amount")
	}
	micro := int64(math.Round(usd * 1e6))
	d["cost_micro"] = micro
	b, err := json.Marshal(d)
	if err != nil {
		return err
	}
	result, err := t.tx.ExecContext(ctx, `INSERT INTO ai_usage_records (user_id, kind, credits, details_json) VALUES (?,?,?,?)`, t.uid, u.Kind, credits, string(b))
	if err != nil {
		return err
	}
	// A community entitlement is an internal purchase with no gateway request.
	if ref.Type == "community_remix" {
		return nil
	}
	id, err := result.LastInsertId()
	if err != nil {
		return err
	}
	_, err = t.tx.ExecContext(ctx, "INSERT INTO ai_gateway_usage(usage_id,hold_id,user_id,procurement_micro,credits,waived_credits) VALUES(?,?,?,?,?,?)", id, h.ID, t.uid, micro, credits, waived)
	return err
}

func (t *ledgerTx) commit() error { return t.tx.Commit() }
func (t *ledgerTx) rollback()     { _ = t.tx.Rollback() }

const holdCols = `id, user_id, ref_type, ref_key, label, reserved, charged, refunded, status`

func scanHold(row interface{ Scan(...any) error }) (*Hold, error) {
	h := &Hold{}
	var status string
	if err := row.Scan(&h.ID, &h.UserID, &h.Ref.Type, &h.Ref.Key, &h.Ref.Label, &h.Reserved, &h.Charged, &h.Refunded, &status); err != nil {
		return nil, err
	}
	h.Open = status == "open"
	return h, nil
}

func (t *ledgerTx) holdByID(ctx context.Context, id int64) (*Hold, error) {
	h, err := scanHold(t.tx.QueryRowContext(ctx, `SELECT `+holdCols+` FROM ai_credit_holds WHERE id=? AND user_id=? FOR UPDATE`, id, t.uid))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return h, err
}

func (t *ledgerTx) openHolds(ctx context.Context, ref Ref) ([]*Hold, error) {
	rows, err := t.tx.QueryContext(ctx, `SELECT `+holdCols+` FROM ai_credit_holds WHERE user_id=? AND ref_type=? AND ref_key=? AND status='open' ORDER BY id FOR UPDATE`, t.uid, ref.Type, ref.Key)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*Hold
	for rows.Next() {
		h, err := scanHold(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, h)
	}
	return out, rows.Err()
}

// reserve adds credits to h (h == nil → a new hold for ref). Enforce mode refuses beyond the available credits.
func (s *Service) reserveTx(ctx context.Context, t *ledgerTx, h *Hold, ref Ref, credits float64) (*Hold, error) {
	if s.Enforcing() && credits > t.available()+1e-9 {
		return nil, &InsufficientError{Need: credits, Available: t.available(), Scope: ref.scope()}
	}
	if h == nil {
		r, err := t.tx.ExecContext(ctx, `INSERT INTO ai_credit_holds (user_id, ref_type, ref_key, label, reserved) VALUES (?,?,?,?,?)`,
			t.uid, ref.Type, truncate(ref.Key, 64), truncate(ref.Label, 191), credits)
		if err != nil {
			return nil, err
		}
		id, _ := r.LastInsertId()
		h = &Hold{ID: id, UserID: t.uid, Ref: ref, Reserved: credits, Open: true}
	} else {
		if _, err := t.tx.ExecContext(ctx, `UPDATE ai_credit_holds SET reserved=reserved+? WHERE id=?`, credits, h.ID); err != nil {
			return nil, err
		}
		h.Reserved = round4(h.Reserved + credits)
	}
	t.reserved = round4(t.reserved + credits)
	return h, t.entry(ctx, "reserve", -credits, 0, h, h.Ref, h.Ref.Label+" · 预留")
}

// settleTx charges credits against h (consuming its reservation first). h == nil
// or closed → a direct charge, recorded as a closed hold of ref so per-ref totals stay complete.
func (s *Service) settleTx(ctx context.Context, t *ledgerTx, h *Hold, ref Ref, credits float64, u *Usage) (*Hold, error) {
	if credits <= 0 {
		return h, nil
	}
	waived := 0.0
	if s.Enforcing() {
		funds := t.available()
		if h != nil && h.Open {
			funds += h.Remaining()
		}
		maximum := math.Max(0, math.Floor(funds+1e-9))
		if credits > maximum {
			waived = credits - maximum
			credits = maximum
		}
	}
	if h == nil {
		r, err := t.tx.ExecContext(ctx, `INSERT INTO ai_credit_holds (user_id, ref_type, ref_key, label, charged, status, closed_at) VALUES (?,?,?,?,?,'closed',NOW())`,
			t.uid, ref.Type, truncate(ref.Key, 64), truncate(ref.Label, 191), credits)
		if err != nil {
			return nil, err
		}
		id, _ := r.LastInsertId()
		h = &Hold{ID: id, UserID: t.uid, Ref: ref, Charged: credits}
	} else if !h.Open {
		// A swept reservation may complete once. Charge only available credits and
		// retain the original hold id for the audit trail; no new funds are reserved.
		if _, err := t.tx.ExecContext(ctx, "UPDATE ai_credit_holds SET charged=charged+? WHERE id=?", credits, h.ID); err != nil {
			return nil, err
		}
		h.Charged = round4(h.Charged + credits)
	} else {
		consumed := math.Min(credits, h.Remaining())
		if _, err := t.tx.ExecContext(ctx, `UPDATE ai_credit_holds SET charged=charged+? WHERE id=?`, credits, h.ID); err != nil {
			return nil, err
		}
		h.Charged = round4(h.Charged + credits)
		t.reserved = round4(math.Max(0, t.reserved-consumed))
	}
	label := h.Ref.Label + " · 结算"
	if u != nil && u.Label != "" {
		label = u.Label
	}
	if err := t.entry(ctx, "settle", -credits, -credits, h, h.Ref, label); err != nil {
		return nil, err
	}
	return h, t.usage(ctx, credits, waived, u, h)
}

// releaseTx refunds what is left of an open hold and closes it.
func (s *Service) releaseTx(ctx context.Context, t *ledgerTx, h *Hold, why string) error {
	if h == nil || !h.Open {
		return nil
	}
	rest := h.Remaining()
	if _, err := t.tx.ExecContext(ctx, `UPDATE ai_credit_holds SET refunded=refunded+?, status='closed', closed_at=NOW() WHERE id=?`, rest, h.ID); err != nil {
		return err
	}
	h.Refunded = round4(h.Refunded + rest)
	h.Open = false
	if rest <= 0 {
		return nil
	}
	t.reserved = round4(math.Max(0, t.reserved-rest))
	return t.entry(ctx, "refund", rest, 0, h, h.Ref, h.Ref.Label+" · "+firstNonEmpty(why, "退回"))
}

// ─── public API ───

// Snapshot returns balance, reserved and available credits (zeros for an unknown user).
func (s *Service) Snapshot(ctx context.Context, uid int64) (Snapshot, error) {
	snap, _, err := s.snapshot(ctx, uid)
	return snap, err
}

func (s *Service) snapshot(ctx context.Context, uid int64) (Snapshot, bool, error) {
	var snap Snapshot
	if s == nil || s.DB == nil {
		return snap, false, nil
	}
	err := s.DB.QueryRowContext(ctx, `SELECT credits_balance,(SELECT COALESCE(SUM(GREATEST(reserved-charged,0)),0) FROM ai_credit_holds WHERE user_id=? AND status='open') FROM users WHERE id=?`, uid, uid).Scan(&snap.Balance, &snap.Reserved)
	if errors.Is(err, sql.ErrNoRows) {
		return snap, false, nil
	}
	if err != nil {
		return snap, false, err
	}
	snap.Balance, snap.Reserved = WholeCredits(snap.Balance), WholeCredits(snap.Reserved)
	snap.Available = WholeCredits(snap.Balance - snap.Reserved)
	return snap, true, nil
}

// Check refuses (enforce mode) when credits exceed what the user has available. No writes.
func (s *Service) Check(ctx context.Context, uid int64, ref Ref, credits float64) error {
	credits = ReserveAmount(credits)
	if !s.Enforcing() || credits <= 0 {
		return nil
	}
	snap, ok, err := s.snapshot(ctx, uid)
	if err != nil {
		return err
	}
	if !ok {
		return errors.New("积分账户不可用")
	}
	if credits > snap.Available+1e-9 {
		return &InsufficientError{Need: credits, Available: snap.Available, Scope: ref.scope()}
	}
	return nil
}

// Reserve opens a new hold of credits (rounded up to whole credits). Zero hold
// (ID 0) when the ledger is off, the amount is 0 or the user does not exist.
func (s *Service) Reserve(ctx context.Context, uid int64, ref Ref, credits float64) (Hold, error) {
	return s.reserve(ctx, uid, ref, credits, false)
}

// ReserveRef adds credits to the open hold of ref (one per flow run), or opens one.
func (s *Service) ReserveRef(ctx context.Context, uid int64, ref Ref, credits float64) (Hold, error) {
	return s.reserve(ctx, uid, ref, credits, true)
}

// ReserveFreshTx makes a new reservation atomic with a caller's checkpoint.
// A previous phase must have released its hold before another can start.
func (s *Service) ReserveFreshTx(ctx context.Context, tx *sql.Tx, uid int64, ref Ref, credits float64) error {
	credits = ReserveAmount(credits)
	if !s.Enabled() || credits <= 0 {
		return nil
	}
	t, err := lockLedger(ctx, tx, uid)
	if err != nil {
		return err
	}
	open, err := t.openHolds(ctx, ref)
	if err != nil {
		return err
	}
	if len(open) > 0 {
		return errors.New("积分预留失败，请稍后重试")
	}
	_, err = s.reserveTx(ctx, t, nil, ref, credits)
	return err
}

func (s *Service) reserve(ctx context.Context, uid int64, ref Ref, credits float64, merge bool) (Hold, error) {
	credits = ReserveAmount(credits)
	if !s.Enabled() || credits <= 0 {
		return Hold{Ref: ref}, nil
	}
	t, ok, err := s.begin(ctx, uid)
	if !ok && err == nil && s.Enforcing() {
		return Hold{Ref: ref}, errors.New("积分账户不可用")
	}
	if !ok || err != nil {
		return Hold{Ref: ref}, err
	}
	defer t.rollback()
	var h *Hold
	if merge {
		open, err := t.openHolds(ctx, ref)
		if err != nil {
			return Hold{Ref: ref}, err
		}
		if len(open) > 0 {
			h = open[0]
		}
	}
	h, err = s.reserveTx(ctx, t, h, ref, credits)
	if err != nil {
		return Hold{Ref: ref}, err
	}
	if err := t.commit(); err != nil {
		return Hold{Ref: ref}, err
	}
	return *h, nil
}

// EnsureHeld (enforce mode only) tops up the open hold of ref so at least need
// credits remain reserved; refuses with InsufficientError when the user cannot cover it.
func (s *Service) EnsureHeld(ctx context.Context, uid int64, ref Ref, need float64) error {
	need = ReserveAmount(need)
	if !s.Enforcing() || need <= 0 {
		return nil
	}
	t, ok, err := s.begin(ctx, uid)
	if !ok && err == nil {
		return errors.New("积分账户不可用")
	}
	if !ok || err != nil {
		return err
	}
	defer t.rollback()
	open, err := t.openHolds(ctx, ref)
	if err != nil {
		return err
	}
	var h *Hold
	have := 0.0
	if len(open) > 0 {
		h = open[0]
		have = h.Remaining()
	}
	if have+1e-9 >= need {
		return nil
	}
	if _, err := s.reserveTx(ctx, t, h, ref, ReserveAmount(need-have)); err != nil {
		return err
	}
	return t.commit()
}

// Finish closes a tool call: on success it settles actual credits (rounded up to
// whole credits) against the hold and refunds the rest; on failure it refunds everything.
// A zero hold with a positive actual cost is charged directly (tool estimated as free).
// Returns nil when nothing was recorded.
func (s *Service) Finish(ctx context.Context, uid int64, hold Hold, actual float64, success bool, u *Usage) (*Outcome, error) {
	actual = SettleAmount(actual)
	if !success {
		actual = 0
	}
	if hold.ID == 0 && (actual <= 0 || !s.Enabled()) {
		return nil, nil
	}
	t, ok, err := s.begin(ctx, uid)
	if !ok || err != nil {
		return nil, err
	}
	defer t.rollback()
	var h *Hold
	if hold.ID > 0 {
		if h, err = t.holdByID(ctx, hold.ID); err != nil {
			return nil, err
		}
		if h == nil {
			return nil, errors.New("积分预留不存在")
		}
		first, e := markStep(ctx, t.tx, uid, h.Ref, fmt.Sprintf("finish/%d", h.ID))
		if e != nil {
			return nil, e
		}
		if !first || (!h.Open && h.Charged > 0) {
			return &Outcome{Reserved: h.Reserved, Charged: h.Charged, Refunded: h.Refunded, Balance: t.balance, Available: t.available()}, nil
		}
	}
	if h, err = s.settleTx(ctx, t, h, hold.Ref, actual, u); err != nil {
		return nil, err
	}
	why := "退回"
	if !success {
		why = "失败退回"
	}
	if err := s.releaseTx(ctx, t, h, why); err != nil {
		return nil, err
	}
	if err := t.commit(); err != nil {
		return nil, err
	}
	out := &Outcome{Balance: WholeCredits(t.balance), Available: WholeCredits(t.available())}
	if h != nil {
		out.Reserved, out.Charged, out.Refunded = h.Reserved, h.Charged, h.Refunded
	}
	return out, nil
}

// SettleRef charges credits against the open hold of ref (a flow run step); without
// an open hold (swept, or never reserved) the amount is charged directly.
func (s *Service) SettleRef(ctx context.Context, uid int64, ref Ref, credits float64, u *Usage) error {
	credits = SettleAmount(credits)
	if credits <= 0 {
		return nil
	}
	t, ok, err := s.begin(ctx, uid)
	if !ok || err != nil {
		return err
	}
	defer t.rollback()
	open, err := t.openHolds(ctx, ref)
	if err != nil {
		return err
	}
	var h *Hold
	if len(open) > 0 {
		h = open[0]
	} else if !s.Enabled() {
		return nil
	}
	if u != nil && u.SettlementID != "" {
		first, e := markStep(ctx, t.tx, uid, ref, u.SettlementID)
		if e != nil || !first {
			return e
		}
	}
	if _, err := s.settleTx(ctx, t, h, ref, credits, u); err != nil {
		return err
	}
	return t.commit()
}

// ReleaseRef refunds and closes every open hold of ref (a flow run that ended).
func (s *Service) ReleaseRef(ctx context.Context, uid int64, ref Ref, why string) error {
	t, ok, err := s.begin(ctx, uid)
	if !ok || err != nil {
		return err
	}
	defer t.rollback()
	open, err := t.openHolds(ctx, ref)
	if err != nil || len(open) == 0 {
		return err
	}
	for _, h := range open {
		if err := s.releaseTx(ctx, t, h, why); err != nil {
			return err
		}
	}
	return t.commit()
}

// HasOpen reports whether ref has an open hold.
func (s *Service) HasOpen(ctx context.Context, uid int64, ref Ref) bool {
	if s == nil || s.DB == nil {
		return false
	}
	var one int
	return s.DB.QueryRowContext(ctx, `SELECT 1 FROM ai_credit_holds WHERE user_id=? AND ref_type=? AND ref_key=? AND status='open' LIMIT 1`, uid, ref.Type, ref.Key).Scan(&one) == nil
}

// Grant adds (or with a negative amount, deducts) credits. Works in every mode:
// granting is an explicit admin action. Returns the new position.
func (s *Service) Grant(ctx context.Context, uid int64, credits float64, note string) (Snapshot, error) {
	credits = WholeCredits(credits)
	if credits == 0 {
		return Snapshot{}, errors.New("发放数量不能为 0")
	}
	t, ok, err := s.begin(ctx, uid)
	if err != nil {
		return Snapshot{}, err
	}
	if !ok {
		return Snapshot{}, errors.New("用户不存在")
	}
	defer t.rollback()
	kind, label := "grant", "发放积分"
	if credits < 0 {
		kind, label = "adjust", "扣减积分"
	}
	if n := strings.TrimSpace(note); n != "" {
		label += " · " + n
	}
	if err := t.entry(ctx, kind, credits, credits, nil, Ref{Type: "admin"}, label); err != nil {
		return Snapshot{}, err
	}
	if err := t.commit(); err != nil {
		return Snapshot{}, err
	}
	return t.snapshot(), nil
}

// SweepStale refunds open holds with no activity for olderThan (a crash mid-run
// must not keep credits reserved forever). Runs in every mode.
func (s *Service) SweepStale(ctx context.Context, olderThan time.Duration) (int, error) {
	if s == nil || s.DB == nil {
		return 0, nil
	}
	rows, err := s.DB.QueryContext(ctx, `SELECT id, user_id FROM ai_credit_holds WHERE status='open' AND updated_at < NOW() - INTERVAL ? SECOND ORDER BY id LIMIT 500`, int64(olderThan.Seconds()))
	if err != nil {
		return 0, err
	}
	type pair struct{ id, uid int64 }
	var list []pair
	for rows.Next() {
		var p pair
		if rows.Scan(&p.id, &p.uid) == nil {
			list = append(list, p)
		}
	}
	rows.Close()
	n := 0
	for _, p := range list {
		t, ok, err := s.begin(ctx, p.uid)
		if err != nil {
			return n, err
		}
		if !ok {
			// Close the hold without a ledger entry if the account was deleted.
			_, _ = s.DB.ExecContext(ctx, `UPDATE ai_credit_holds SET status='closed', closed_at=NOW() WHERE id=?`, p.id)
			continue
		}
		h, err := t.holdByID(ctx, p.id)
		if err == nil && h != nil && h.Open {
			err = s.releaseTx(ctx, t, h, "超时退回")
		}
		if err != nil {
			t.rollback()
			return n, err
		}
		if err := t.commit(); err != nil {
			return n, err
		}
		n++
	}
	return n, nil
}

// RunSweeper sweeps stale holds now and every interval until ctx ends.
func (s *Service) RunSweeper(ctx context.Context, every time.Duration) {
	if s == nil {
		return
	}
	stale := s.StaleAfter
	if stale <= 0 {
		stale = 2 * time.Hour
	}
	sweep := func() {
		if n, err := s.SweepStale(ctx, stale); err != nil {
			log.Printf("[credits] sweep stale holds: %v", err)
		} else if n > 0 {
			log.Printf("[credits] refunded %d stale reservation(s)", n)
		}
	}
	sweep()
	tk := time.NewTicker(every)
	defer tk.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tk.C:
			sweep()
		}
	}
}

// RefTotals sums the holds of refs of one type (flow run ids → reserved / charged / refunded / held).
func (s *Service) RefTotals(ctx context.Context, uid int64, refType string, keys []string) map[string]Totals {
	out := map[string]Totals{}
	if s == nil || s.DB == nil || len(keys) == 0 {
		return out
	}
	marks := make([]string, len(keys))
	args := []any{uid, refType}
	for i, k := range keys {
		marks[i] = "?"
		args = append(args, k)
	}
	rows, err := s.DB.QueryContext(ctx, `SELECT ref_key, SUM(reserved), SUM(charged), SUM(refunded),
		SUM(CASE WHEN status='open' THEN GREATEST(reserved-charged,0) ELSE 0 END)
		FROM ai_credit_holds WHERE user_id=? AND ref_type=? AND ref_key IN (`+strings.Join(marks, ",")+`) GROUP BY ref_key`, args...)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var k string
		var t Totals
		if rows.Scan(&k, &t.Reserved, &t.Charged, &t.Refunded, &t.Held) == nil {
			out[k] = Totals{Reserved: WholeCredits(t.Reserved), Charged: WholeCredits(t.Charged), Refunded: WholeCredits(t.Refunded), Held: WholeCredits(t.Held)}
		}
	}
	return out
}

// Entry is one ledger row for GET /api/me/credit-ledger. Database ids (the row,
// its hold, and ref_id when the ref is a database row such as a flow run) are
// public ids (pubid); tool-call / chat refs are already opaque strings.
type Entry struct {
	ID             pubid.ID `json:"id"`
	Kind           string   `json:"kind"`
	Credits        float64  `json:"credits"`
	BalanceDelta   float64  `json:"balance_delta"`
	BalanceAfter   float64  `json:"balance_after"`
	AvailableAfter *float64 `json:"available_after"`
	Label          string   `json:"label"`
	RefType        *string  `json:"ref_type"`
	RefID          *string  `json:"ref_id"`
	HoldID         pubid.ID `json:"hold_id"`
	CreatedAt      string   `json:"created_at"`
}

var legacyLabels = map[string]string{
	"usage": "消耗", "refund": "退回", "monthly_grant": "套餐赠送", "topup": "充值", "adjust": "调整",
	"grant": "发放积分", "reserve": "预留", "settle": "结算",
}

// Entries returns ledger rows newest first (beforeID > 0 pages backwards).
func (s *Service) Entries(ctx context.Context, uid int64, limit int, beforeID int64) ([]Entry, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	q := `SELECT id, reason, delta, credits, balance_after, available_after, label, note, ref_type, ref_key, ref_id, hold_id, created_at
		FROM ai_credit_transactions WHERE user_id=?`
	args := []any{uid}
	if beforeID > 0 {
		q += ` AND id<?`
		args = append(args, beforeID)
	}
	q += ` ORDER BY id DESC LIMIT ?`
	args = append(args, limit)
	rows, err := s.DB.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Entry{}
	for rows.Next() {
		var e Entry
		var rowID int64
		var delta, after float64
		var credits, avail sql.NullFloat64
		var label, note, refType, refKey sql.NullString
		var refID, holdID sql.NullInt64
		if err := rows.Scan(&rowID, &e.Kind, &delta, &credits, &after, &avail, &label, &note, &refType, &refKey, &refID, &holdID, &e.CreatedAt); err != nil {
			continue
		}
		e.ID = pubid.ID(rowID)
		e.BalanceDelta, e.BalanceAfter = WholeCredits(delta), WholeCredits(after)
		e.Credits = e.BalanceDelta
		if credits.Valid {
			e.Credits = WholeCredits(credits.Float64)
		}
		if avail.Valid {
			v := WholeCredits(avail.Float64)
			e.AvailableAfter = &v
		}
		e.Label = label.String
		if e.Label == "" {
			e.Label = firstNonEmpty(legacyLabels[e.Kind], e.Kind)
		}
		if refType.Valid {
			v := refType.String
			e.RefType = &v
		}
		if v := PublicRefID(refType.String, refKey, refID); v != "" {
			e.RefID = &v
		}
		if holdID.Valid {
			e.HoldID = pubid.ID(holdID.Int64)
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// opaqueRefTypes carry string keys that are not database ids (tool call ids,
// generated chat ids); every other ref type points at a database row.
var opaqueRefTypes = map[string]bool{"tool_call": true, "chat": true}

// PublicRefID renders a ledger ref for the API: database-row refs (flow_run,
// legacy node_run / usage_record …) become public ids, opaque keys pass through.
func PublicRefID(refType string, refKey sql.NullString, refID sql.NullInt64) string {
	if refKey.Valid && refKey.String != "" {
		if !opaqueRefTypes[refType] {
			if n, err := strconv.ParseInt(refKey.String, 10, 64); err == nil && n > 0 {
				return pubid.Encode(n)
			}
		}
		return refKey.String
	}
	if refID.Valid && refID.Int64 > 0 {
		return pubid.Encode(refID.Int64)
	}
	return ""
}

func truncate(s string, n int) string {
	r := []rune(s)
	if len(r) > n {
		return string(r[:n])
	}
	return s
}

var ErrTopupClosed = errors.New("request closed or mismatched")

// Adjust records the operator, receipt and ledger entry in a single transaction.
// Retrying an already committed receipt must never credit the account twice.
func (s *Service) Adjust(ctx context.Context, actor, uid int64, amount float64, action, receipt, note string, order int64) (Snapshot, error) {
	amount = WholeCredits(amount)
	t, ok, err := s.begin(ctx, uid)
	if err != nil {
		return Snapshot{}, err
	}
	if !ok {
		return Snapshot{}, sql.ErrNoRows
	}
	defer t.rollback()
	if order > 0 {
		result, err := t.tx.ExecContext(ctx, "UPDATE ai_topups SET status='credited',receipt=?,resolved_at=NOW() WHERE id=? AND user_id=? AND status='pending' AND credits=?", receipt, order, uid, amount)
		if err != nil {
			return Snapshot{}, err
		}
		if n, _ := result.RowsAffected(); n != 1 {
			return Snapshot{}, ErrTopupClosed
		}
		note = "申请 " + pubid.Encode(order) + " · " + note
	}
	if amount < 0 && -amount > t.available() {
		return Snapshot{}, &InsufficientError{Need: -amount, Available: t.available()}
	}
	kind := "grant"
	if action == "人工充值" {
		kind = "topup"
	}
	if amount < 0 {
		kind = "adjust"
	}
	_, err = t.tx.ExecContext(ctx, "INSERT INTO ai_bm_operations(actor_id,action,target,detail,receipt) VALUES(?,?,?,?,?)", actor, action, pubid.Encode(uid), FormatCredits(amount)+" 积分 · "+note, receipt)
	if err != nil {
		return Snapshot{}, err
	}
	if err = t.entry(ctx, kind, amount, amount, nil, Ref{Type: "admin", Key: receipt}, action+" · "+note); err != nil {
		return Snapshot{}, err
	}
	if err = t.commit(); err != nil {
		return Snapshot{}, err
	}
	return t.snapshot(), nil
}

package billing

import (
	"context"
	"database/sql"
	"errors"
)

// Transfer uses the caller's transaction so that the enterprise grant, receipt
// and both ledger entries commit together. Lock in ID order, including holds.
func Transfer(ctx context.Context, tx *sql.Tx, from, to, amount int64, receipt, sender, recipient string) error {
	if from == to || amount < 1 || amount > 999999 {
		return errors.New("invalid transfer")
	}
	first, err := lockLedger(ctx, tx, min(from, to))
	if err != nil {
		return err
	}
	second, err := lockLedger(ctx, tx, max(from, to))
	if err != nil {
		return err
	}
	if from > to {
		first, second = second, first
	}
	n := float64(amount)
	if first.available() < n {
		return &InsufficientError{Need: n, Available: first.available(), Scope: "企业划拨"}
	}
	ref := Ref{Type: "enterprise_transfer", Key: receipt}
	if err = first.entry(ctx, "transfer_out", -n, -n, nil, ref, "划拨给 "+recipient); err != nil {
		return err
	}
	return second.entry(ctx, "transfer_in", n, n, nil, ref, "来自 "+sender+" 的划拨")
}

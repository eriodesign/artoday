package billing

import (
	"context"
	"errors"
	"fmt"
	"testing"
)

func TestTransferRespectsHoldsAndRecordsBothSides(t *testing.T) {
	ctx := context.Background()
	_, recipient, db := ledgerEnv(t, 0)
	s, manager, _ := ledgerEnv(t, 100)
	if _, err := s.Reserve(ctx, manager, Ref{Type: "generation", Key: "reserved"}, 35); err != nil {
		t.Fatal(err)
	}
	transfer := func(amount int64) error {
		tx, err := db.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		defer tx.Rollback()
		if err = Transfer(ctx, tx, manager, recipient, amount, "et_test", "经理", "员工"); err != nil {
			return err
		}
		return tx.Commit()
	}
	var insufficient *InsufficientError
	if err := transfer(66); !errors.As(err, &insufficient) {
		t.Fatalf("expected held credits to be unavailable, got %v", err)
	}
	if err := transfer(65); err != nil {
		t.Fatal(err)
	}
	if snap, err := s.Snapshot(ctx, manager); err != nil || snap.Balance != 35 || snap.Available != 0 {
		t.Fatalf("unexpected manager balance %+v, %v", snap, err)
	}
	if got := fmt.Sprint(kinds(t, s, manager)); got != "[reserve -35 transfer_out -65]" {
		t.Fatalf("manager ledger %s", got)
	}
	if got := fmt.Sprint(kinds(t, s, recipient)); got != "[transfer_in 65]" {
		t.Fatalf("recipient ledger %s", got)
	}
}

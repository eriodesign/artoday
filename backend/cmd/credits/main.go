// Command credits grants (or deducts) credits and shows a user's ledger.
//
//	go run ./cmd/credits -user 2 -grant 500 -note "First purchase bonus"
//	go run ./cmd/credits -user someone@example.com -grant -20 -note "Correction"
//	go run ./cmd/credits -user 2            # Show balance and recent entries only
//
// Round the magnitude of each credit adjustment up. Read backend/.env and run pending migrations first.
package main

import (
	"context"
	"database/sql"
	"flag"
	"fmt"
	"os"
	"strings"

	"creator-backend/internal/billing"
	"creator-backend/internal/config"
	"creator-backend/internal/db"
	"creator-backend/internal/pubid"
)

func main() {
	user := flag.String("user", "", "user id (internal or public) or email")
	grant := flag.Float64("grant", 0, "credits to add (negative deducts)")
	note := flag.String("note", "", "note shown in the ledger, e.g. 首充赠送")
	limit := flag.Int("n", 10, "ledger rows to show")
	flag.Parse()
	if strings.TrimSpace(*user) == "" {
		fmt.Fprintln(os.Stderr, "usage: go run ./cmd/credits -user <id|email> [-grant <n>] [-note \"...\"]")
		os.Exit(2)
	}

	cfg := config.Load()
	pubid.SetKey(cfg.AppKey) // Show public run IDs in the ledger and accept public IDs for -user.
	conn, err := db.Open(cfg)
	if err != nil {
		fail("数据库连接失败：%v", err)
	}
	defer conn.Close()
	ctx := context.Background()
	if err := db.Migrate(ctx, conn, cfg.MigrationsDir); err != nil {
		fail("迁移失败：%v", err)
	}

	uid, email, err := findUser(ctx, conn, strings.TrimSpace(*user))
	if err != nil {
		fail("%v", err)
	}
	bill := billing.New(conn)
	bill.Mode = billing.ParseMode(cfg.CreditsMode)
	bill.PerUSD = cfg.CreditsPerUSD

	if *grant != 0 {
		n := strings.TrimSpace(*note)
		if n == "" {
			n = "命令行发放"
		}
		snap, err := bill.Grant(ctx, uid, *grant, n)
		if err != nil {
			fail("发放失败：%v", err)
		}
		fmt.Printf("已为用户 %d（%s）%s %s 积分\n", uid, email, map[bool]string{true: "发放", false: "扣减"}[*grant > 0], billing.FormatCredits(abs(*grant)))
		printSnap(snap, bill)
	} else {
		snap, _ := bill.Snapshot(ctx, uid)
		fmt.Printf("用户 %d（%s）\n", uid, email)
		printSnap(snap, bill)
	}

	rows, err := bill.Entries(ctx, uid, *limit, 0)
	if err != nil || len(rows) == 0 {
		return
	}
	fmt.Println("最近流水：")
	for _, r := range rows {
		ref := ""
		if r.RefType != nil && r.RefID != nil {
			ref = fmt.Sprintf("  [%s %s]", *r.RefType, *r.RefID)
		}
		fmt.Printf("  #%-6d %s  %-8s %10s  余额 %s  %s%s\n", r.ID, r.CreatedAt, r.Kind, signed(r.Credits), billing.FormatCredits(r.BalanceAfter), r.Label, ref)
	}
}

func findUser(ctx context.Context, conn *sql.DB, v string) (int64, string, error) {
	var id int64
	var email string
	var err error
	if n, ok := pubid.Parse(v); ok { // Accept either an internal number or a public API ID.
		err = conn.QueryRowContext(ctx, `SELECT id, email FROM users WHERE id=?`, n).Scan(&id, &email)
	} else {
		err = conn.QueryRowContext(ctx, `SELECT id, email FROM users WHERE email=?`, v).Scan(&id, &email)
	}
	if err != nil {
		return 0, "", fmt.Errorf("找不到用户 %s", v)
	}
	return id, email, nil
}

func printSnap(s billing.Snapshot, b *billing.Service) {
	fmt.Printf("余额 %s · 预留中 %s · 可用 %s（模式 %s，1 美元 = %s 积分）\n",
		billing.FormatCredits(s.Balance), billing.FormatCredits(s.Reserved), billing.FormatCredits(s.Available), b.Mode, billing.FormatCredits(b.CreditsPerUSD()))
}

func signed(v float64) string {
	if v > 0 {
		return "+" + billing.FormatCredits(v)
	}
	return billing.FormatCredits(v)
}

func abs(v float64) float64 {
	if v < 0 {
		return -v
	}
	return v
}

func fail(format string, a ...any) {
	fmt.Fprintf(os.Stderr, format+"\n", a...)
	os.Exit(1)
}

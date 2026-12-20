package agent

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"math"
	"math/rand"
	"testing"
	"time"

	"creator-backend/internal/billing"
	"creator-backend/internal/config"
	"creator-backend/internal/db"
	"creator-backend/internal/rustai"
	"creator-backend/internal/storage"
)

// Run billing tests with a mock provider and an empty key. Call ExecuteTool or withCredits directly to bypass system keys.
func creditsEngine(t *testing.T, balance float64) (*Engine, int64, *sql.DB) {
	t.Helper()
	cfg := config.Load()
	cfg.MigrationsDir = "../../database/migrations"
	conn, err := db.Open(cfg)
	if err != nil {
		t.Skipf("no database: %v", err)
	}
	if err := db.Migrate(context.Background(), conn, cfg.MigrationsDir); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	email := fmt.Sprintf("agent-credits-%d-%d@example.test", time.Now().UnixNano(), rand.Intn(1e6))
	r, err := conn.Exec(`INSERT INTO users (email, password_hash, credits_balance) VALUES (?, '', ?)`, email, balance)
	if err != nil {
		t.Fatal(err)
	}
	uid, _ := r.LastInsertId()
	t.Cleanup(func() {
		for _, q := range []string{
			`DELETE FROM ai_credit_transactions WHERE user_id=?`, `DELETE FROM ai_credit_holds WHERE user_id=?`,
			`DELETE FROM ai_usage_records WHERE user_id=?`, `DELETE FROM ai_assets WHERE user_id=?`, `DELETE FROM users WHERE id=?`,
		} {
			_, _ = conn.Exec(q, uid)
		}
		conn.Close()
	})
	e := &Engine{
		Cfg:     &config.Config{AIProvider: "mock"},
		DB:      conn,
		Storage: storage.New(t.TempDir(), 20<<20),
		RustAI:  rustai.NewClient("", ""),
		Credits: billing.New(conn),
	}
	return e, uid, conn
}

func ledgerRows(t *testing.T, conn *sql.DB, uid int64) (holds, txs int) {
	t.Helper()
	_ = conn.QueryRow(`SELECT COUNT(*) FROM ai_credit_holds WHERE user_id=?`, uid).Scan(&holds)
	_ = conn.QueryRow(`SELECT COUNT(*) FROM ai_credit_transactions WHERE user_id=?`, uid).Scan(&txs)
	return
}

func creditsOf(t *testing.T, res map[string]any) map[string]any {
	t.Helper()
	c, ok := res["credits"].(map[string]any)
	if !ok {
		t.Fatalf("result has no credits: %v", res)
	}
	return c
}

func TestToolCallReservesAndRefundsInDemoMode(t *testing.T) {
	e, uid, conn := creditsEngine(t, 100)
	stream := NewSinkStream(func(map[string]any) {})
	defer stream.Close()
	// Reserve two images at fallback prices with the automatic routing multiplier. Demo mode refunds both.
	prices, err := e.Credits.Prices(context.Background(), 0)
	if err != nil {
		t.Fatal(err)
	}
	want := billing.ReserveAmount(e.Credits.ToCredits(2 * 0.045 * prices.Factor("image", "auto", "")))
	if want <= 0 {
		t.Fatal("expected a positive hold")
	}
	res, err := e.ExecuteTool(context.Background(), stream, &StreamRequest{Surface: "board"}, uid, "", "tc_demo_1", "generate_image", map[string]any{"prompt": "a red chair", "count": 2.0})
	if err != nil {
		t.Fatal(err)
	}
	c := creditsOf(t, res)
	if c["reserved"] != want || c["charged"] != 0.0 || c["refunded"] != want || c["balance"] != 100.0 || c["available"] != 100.0 {
		t.Fatalf("credits %v", c)
	}
	rows, _ := e.Credits.Entries(context.Background(), uid, 10, 0)
	if len(rows) != 2 || rows[1].Kind != "reserve" || rows[1].Credits != -want || rows[1].Label != "图像生成 · 预留" || rows[0].Kind != "refund" || *rows[0].RefID != "tc_demo_1" {
		t.Fatalf("ledger %+v", rows)
	}
	if holds, _ := ledgerRows(t, conn, uid); holds != 1 {
		t.Fatalf("one reservation per tool call, got %d", holds)
	}
}

func TestWithCreditsSettlesActualCost(t *testing.T) {
	e, uid, _ := creditsEngine(t, 100)
	ctx := context.Background()
	req := &StreamRequest{Surface: "board"}
	args := map[string]any{"mode": "remove_bg", "image": "图1"}

	prices, err := e.Credits.Prices(ctx, 0)
	if err != nil {
		t.Fatal(err)
	}
	factor := prices.Factor("image", "auto", "")
	reserve := billing.WholeCredits(e.Credits.ToCredits(0.045 * factor))
	actual := billing.WholeCredits(e.Credits.ToCredits(0.0312 * factor))
	res, err := e.withCredits(ctx, nil, req, uid, "tc_cost", "edit_image", args, func(context.Context) (map[string]any, error) {
		return map[string]any{"kind": "image", "cost_usd": 0.0312}, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	c := creditsOf(t, res)
	if c["reserved"] != reserve || c["charged"] != actual || c["refunded"] != reserve-actual || c["balance"] != 100-actual || c["available"] != 100-actual {
		t.Fatalf("credits %v", c)
	}

	// Refund failures in full and propagate the original error without a credits field.
	boom := errors.New("引擎出错")
	res, err = e.withCredits(ctx, nil, req, uid, "tc_fail", "edit_image", args, func(context.Context) (map[string]any, error) { return nil, boom })
	if !errors.Is(err, boom) || res != nil {
		t.Fatalf("failure: %v %v", res, err)
	}
	// A panic during execution must also release the full reservation.
	func() {
		defer func() { _ = recover() }()
		_, _ = e.withCredits(ctx, nil, req, uid, "tc_panic", "edit_image", args, func(context.Context) (map[string]any, error) { panic("boom") })
	}()
	snap, _ := e.Credits.Snapshot(ctx, uid)
	if snap.Balance != 100-actual || snap.Reserved != 0 || snap.Available != 100-actual {
		t.Fatalf("failures must refund everything: %+v", snap)
	}
	rows, _ := e.Credits.Entries(ctx, uid, 3, 0)
	if rows[0].Label != "智能抠图 · 失败退回" || rows[0].Credits != reserve {
		t.Fatalf("panic refund row %+v", rows[0])
	}
}

func TestEnforceModeRefusesToolCall(t *testing.T) {
	e, uid, conn := creditsEngine(t, 2)
	e.Credits.Mode = billing.ModeEnforce
	var custom map[string]any
	stream := NewSinkStream(func(ev map[string]any) {
		if ev["type"] == "CUSTOM" && ev["name"] == "credits" {
			custom, _ = ev["value"].(map[string]any)
		}
	})
	defer stream.Close()
	ran := false
	_, err := e.withCredits(context.Background(), stream, &StreamRequest{Surface: "board"}, uid, "tc_poor", "generate_image", map[string]any{"prompt": "x"}, func(context.Context) (map[string]any, error) {
		ran = true
		return map[string]any{}, nil
	})
	var ie *billing.InsufficientError
	prices, priceErr := e.Credits.Prices(context.Background(), 0)
	if priceErr != nil {
		t.Fatal(priceErr)
	}
	reserve := billing.WholeCredits(e.Credits.ToCredits(0.045 * prices.Factor("image", "auto", "")))
	if !errors.As(err, &ie) || err.Error() != fmt.Sprintf("积分不足：这一步预计 %.0f 积分，可用 2 积分", reserve) {
		t.Fatalf("enforce: %v", err)
	}
	if ran {
		t.Fatal("the tool must not run without credits")
	}
	stream.Close()
	if custom == nil || custom["code"] != billing.ErrCodeInsufficient || custom["tool_call_id"] != "tc_poor" {
		t.Fatalf("custom event %v", custom)
	}
	if holds, txs := ledgerRows(t, conn, uid); holds != 0 || txs != 0 {
		t.Fatalf("refused call wrote %d holds / %d rows", holds, txs)
	}
	// Local processing still works with credit enforcement enabled.
	if _, err := e.ExecuteTool(context.Background(), stream, &StreamRequest{}, uid, "", "tc_plan", "update_plan", map[string]any{"steps": []any{"a"}}); err != nil {
		t.Fatal(err)
	}
}

func TestFreeAndCoveredToolsWriteNothing(t *testing.T) {
	e, uid, conn := creditsEngine(t, 100)
	ctx := context.Background()
	img := image.NewNRGBA(image.Rect(0, 0, 40, 30))
	for i := range img.Pix {
		img.Pix[i] = 200
	}
	img.SetNRGBA(1, 1, color.NRGBA{A: 255})
	var buf bytes.Buffer
	_ = png.Encode(&buf, img)
	sf, err := e.Storage.SaveBytes(buf.Bytes(), "png", "image/png", "p.png", "uploads")
	if err != nil {
		t.Fatal(err)
	}
	refs := []Reference{{ID: "p", Kind: "image", URL: sf.URL, Width: 40, Height: 30}}
	res, err := e.RunHeadless(ctx, uid, "", &StreamRequest{References: refs}, "shape_mask", map[string]any{"image": "p", "shape": "ellipse"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, has := res["credits"]; has {
		t.Fatal("free tools carry no credits")
	}
	if _, err := e.RunHeadless(ctx, uid, "", &StreamRequest{References: refs}, "transform_image", map[string]any{"image": "p", "op": "flip_h"}, nil); err != nil {
		t.Fatal(err)
	}
	// Workflow steps share the run reservation.
	if _, err := e.RunHeadless(billing.MarkCovered(ctx), uid, "", &StreamRequest{}, "generate_image", map[string]any{"prompt": "x"}, nil); err != nil {
		t.Fatal(err)
	}
	if holds, txs := ledgerRows(t, conn, uid); holds != 0 || txs != 0 {
		t.Fatalf("free / covered tools wrote %d holds / %d rows", holds, txs)
	}
	// Disabled billing skips the ledger even for paid tools.
	e.Credits.Mode = billing.ModeOff
	if _, err := e.RunHeadless(ctx, uid, "", &StreamRequest{}, "generate_image", map[string]any{"prompt": "x"}, nil); err != nil {
		t.Fatal(err)
	}
	if holds, txs := ledgerRows(t, conn, uid); holds != 0 || txs != 0 {
		t.Fatalf("off mode wrote %d holds / %d rows", holds, txs)
	}
}

func TestEstimateToolUSDMirrorsFrontend(t *testing.T) {
	e := &Engine{Cfg: &config.Config{AIProvider: "mock"}, RustAI: rustai.NewClient("", "")}
	req := &StreamRequest{}
	cases := []struct {
		tool string
		args map[string]any
		want float64
	}{
		{"generate_image", map[string]any{"count": 3.0}, 0.135},
		{"edit_image", map[string]any{"mode": "upscale"}, 0.045},
		{"edit_image", map[string]any{"mode": "model_swap"}, 0.1},                                                  // Two edits and one recognition pass
		{"edit_image", map[string]any{"mode": "model_swap", "lock_mask_url": "/m.png", "keep_spec": "wig"}, 0.045}, // With a cached mask, only inpainting remains.
		{"reference_transfer", map[string]any{"targets": []any{"图2", "图3", "图4"}}, 0.145},                          // Three images at 0.045 each and one analysis
		{"reference_transfer", map[string]any{"attribute_spec": "x", "candidates": 2.0}, 0.09},
		{"generate_video", map[string]any{"duration": 10.0}, 1.96},
		{"storyboard", map[string]any{"shots": 4.0}, 0.19},
		{"detail_page", map[string]any{}, 0.235},
		{"split_layers", nil, 0.1},
		{"split_layers", map[string]any{"subject": false, "texts": true}, 0.055},
		{"analyze_image", nil, 0.01},
		{"qa_check", nil, 0.01},
		{"generate_text", nil, 0.01},
		{"key_mask", nil, 0},
		{"composite", nil, 0},
		{"transform_image", nil, 0},
		{"stitch_images", nil, 0},
		{"update_plan", nil, 0},
	}
	for _, c := range cases {
		if got := e.EstimateToolUSD(req, c.tool, c.args); math.Abs(got-c.want) > 1e-9 {
			t.Errorf("%s %v: got %v want %v", c.tool, c.args, got, c.want)
		}
	}
}

func TestDirectInsufficientPreventsUpstream(t *testing.T) {
	e, uid, _ := creditsEngine(t, 0)
	e.Credits.Mode = billing.ModeEnforce
	// A call reaching the nil client would panic.
	_, err := BilledChat(context.Background(), e.Credits, uid, "文本对话", nil, "unused", rustai.ChatRequest{}, nil)
	var insufficient *billing.InsufficientError
	if !errors.As(err, &insufficient) {
		t.Fatalf("wanted insufficient credits, got %v", err)
	}
}

func TestReserveDirect(t *testing.T) {
	e, uid, conn := creditsEngine(t, 10)
	e.Credits.Mode = billing.ModeEnforce
	ctx := context.Background()
	for _, tc := range []struct {
		ctx     context.Context
		cost    float64
		success bool
	}{
		{ctx, .002, true},
		{billing.MarkCovered(ctx), .5, true},
		{ctx, .5, false},
	} {
		_, finish, err := beginDirect(tc.ctx, e.Credits, uid, "智能体规划", "auto")
		if err != nil {
			t.Fatal(err)
		}
		finish(tc.cost, tc.success)
	}
	var bal float64
	if err := conn.QueryRow(`SELECT credits_balance FROM users WHERE id=?`, uid).Scan(&bal); err != nil {
		t.Fatal(err)
	}
	if math.Abs(bal-9) > 1e-6 {
		t.Fatalf("balance %.4f, want 9 (1 credit charged once)", bal)
	}
	// Direct charges leave a closed row for attribution and no outstanding holds.
	snap, err := e.Credits.Snapshot(ctx, uid)
	if err != nil {
		t.Fatal(err)
	}
	holds := 0
	if snap.Reserved != 0 {
		holds = 1
	}
	var label string
	_ = conn.QueryRow(`SELECT label FROM ai_credit_transactions WHERE user_id=? ORDER BY id DESC LIMIT 1`, uid).Scan(&label)
	if holds != 0 || label == "" {
		t.Fatalf("holds %d label %q", holds, label)
	}
	t.Logf("ledger label: %s", label)
}

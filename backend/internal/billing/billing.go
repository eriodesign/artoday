package billing

import (
	"context"
	"database/sql"
	"errors"
	"math"
	"strings"
	"time"
)

type Service struct {
	DB *sql.DB

	// Ledger mode, credits per USD and release of expired reservations
	Mode       Mode
	PerUSD     float64
	StaleAfter time.Duration
}

func New(db *sql.DB) *Service {
	return &Service{DB: db, Mode: ModeTrack, PerUSD: 100, StaleAfter: 2 * time.Hour}
}

func (s *Service) Balance(ctx context.Context, userID int64) (float64, error) {
	var bal float64
	err := s.DB.QueryRowContext(ctx, "SELECT credits_balance FROM users WHERE id = ?", userID).Scan(&bal)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil
	}
	return bal, err
}

// EstimateNodeCredits returns a deterministic credit estimate for a workflow node.
func EstimateNodeCredits(nodeType string, cfg map[string]any) float64 {
	nt := strings.ToLower(strings.TrimSpace(nodeType))
	n := intParam(cfg, "count", intParam(cfg, "n", 1))
	if n < 1 {
		n = 1
	}
	dur := floatParam(cfg, "duration", floatParam(cfg, "duration_s", 5))
	if dur < 1 {
		dur = 5
	}

	switch {
	case nt == "rust_ai_llm" || nt == "rust_ai_qa" || nt == "llm_prompt_expand" || nt == "llm_copywriter" || nt == "run_any_llm" || nt == "llm_chat" || nt == "llm_structured" || nt == "prompt_enhancer" || nt == "image_describer" || nt == "rust_ai_vision":
		return 0.1
	case nt == "rust_ai_video" || nt == "video_gen" || nt == "t2v" || nt == "i2v" || nt == "model_kling" || nt == "model_veo" || nt == "model_sora" || nt == "model_luma" || nt == "model_seedance" || strings.Contains(nt, "video"):
		return math.Round((dur/5.0)*5.0*100) / 100
	case nt == "rust_ai_image" || nt == "image_gen" || nt == "t2i" || nt == "i2i" || nt == "inpaint" || nt == "outpaint" || nt == "remove_bg" || nt == "upscale" || nt == "controlnet" || nt == "image_edit" || nt == "model_flux_pro" || nt == "model_nano_banana" || nt == "model_gpt_image" || nt == "model_seedream" || nt == "model_ideogram" || nt == "model_recraft" || nt == "model_imagen":
		return float64(n) * 1.0
	default:
		return 0
	}
}

func NodeUsageKind(nodeType string) string {
	nt := strings.ToLower(nodeType)
	switch {
	case strings.Contains(nt, "video") || nt == "t2v" || nt == "i2v" || nt == "model_kling" || nt == "model_veo" || nt == "model_sora" || nt == "model_luma" || nt == "model_seedance":
		return "video_gen"
	case strings.Contains(nt, "llm") || strings.Contains(nt, "prompt") || strings.Contains(nt, "describer") || strings.Contains(nt, "vision") || nt == "rust_ai_qa":
		return "llm"
	default:
		return "image_gen"
	}
}

func intParam(m map[string]any, key string, def int) int {
	if m == nil {
		return def
	}
	switch v := m[key].(type) {
	case float64:
		return int(v)
	case int:
		return v
	case int64:
		return int(v)
	default:
		return def
	}
}

func floatParam(m map[string]any, key string, def float64) float64 {
	if m == nil {
		return def
	}
	switch v := m[key].(type) {
	case float64:
		return v
	case int:
		return float64(v)
	case int64:
		return float64(v)
	default:
		return def
	}
}

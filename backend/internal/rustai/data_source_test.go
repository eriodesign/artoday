package rustai

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestDataQueryAndVideoRefCaps(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/data/query" {
			if r.Header.Get("Authorization") != "Bearer sk-test" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Fatalf("decode: %v", err)
			}
			if body["source"] != "tiktok.video" {
				t.Fatalf("unexpected source: %v", body["source"])
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"source": "tiktok.video",
				"data": map[string]any{
					"aweme_detail": map[string]any{
						"aweme_id": "7251387037834595630",
						"desc":     "Viral product demo",
					},
				},
				"usage": map[string]any{
					"cost_micro": 1500,
					"cost_usd":   "0.0015",
				},
			})
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer srv.Close()

	c := NewClient(srv.URL, "sk-test")
	res, err := c.DataQuery(context.Background(), "", "tiktok.video", map[string]any{"url": "https://www.tiktok.com/@a/video/1"}, 5000)
	if err != nil {
		t.Fatalf("DataQuery failed: %v", err)
	}
	if res.CostMicro != 1500 || res.CostUSD != 0.0015 {
		t.Fatalf("unexpected cost: %+v", res)
	}
	if detail := asMap(res.Data["aweme_detail"]); detail["aweme_id"] != "7251387037834595630" {
		t.Fatalf("unexpected aweme_detail: %+v", res.Data)
	}

	h3, ok := parseV1Model(map[string]any{
		"id":       "minimax-h3-v2",
		"code":     "zhenzhen-minimax-h3-v2",
		"modality": "video",
		"pricing":  map[string]any{"per_second_tiers_usd": map[string]any{"768p": "0.064287"}},
	})
	if !ok || h3.MaxReferenceVideos != 3 || h3.BillReferenceVideo {
		t.Fatalf("unexpected minimax-h3-v2 caps: %+v", h3)
	}
	if q := h3.QuoteVideo("768p", 10, 15); q != 0.64287 {
		t.Fatalf("minimax-h3-v2 should not bill ref video seconds, got %v", q)
	}

	sd, ok := parseV1Model(map[string]any{
		"id":       "seedance-2.0-mini",
		"code":     "argolink-seedance-2-mini",
		"modality": "video",
		"pricing":  map[string]any{"per_second_tiers_usd": map[string]any{"720p": "0.09646"}},
	})
	if !ok || sd.MaxReferenceVideos != 3 || !sd.BillReferenceVideo {
		t.Fatalf("unexpected seedance-2.0-mini caps: %+v", sd)
	}
	if q := sd.QuoteVideo("720p", 10, 8); q != 1.73628 {
		t.Fatalf("seedance-2.0-mini should bill 10+8=18s, got %v", q)
	}
}

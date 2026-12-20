package rustai

import (
	"context"
	"encoding/json"
	"io"
	"log"
	"math"
	"net/http"
	"sort"
	"strings"
	"time"
)

// SuanXi publishes both rough per-request figures and resolution-specific
// rates. An unmetered request price is not a five-second video price.
type Pricing struct {
	Unit            string             `json:"unit,omitempty"`
	PerRef          float64            `json:"ref,omitempty"`
	PerImage        map[string]float64 `json:"image,omitempty"`
	PerSecond       map[string]float64 `json:"second,omitempty"`
	ReferenceSecond map[string]float64 `json:"reference_second,omitempty"`
	PerSecondFlat   float64            `json:"per_second,omitempty"`
	Per1KChars      float64            `json:"per_1k_chars,omitempty"`
	Input           float64            `json:"input,omitempty"`
	Output          float64            `json:"output,omitempty"`
}
type catalogEntry struct {
	models  []ModelInfo
	expires time.Time
}

func parsePricing(p map[string]any) Pricing {
	tiers := func(key string) map[string]float64 {
		m := asMap(p[key])
		out := map[string]float64{}
		for k := range m {
			v := extractFloat(m, k, -1)
			if v >= 0 && !math.IsInf(v, 0) {
				out[strings.ToLower(k)] = v
			}
		}
		return out
	}
	return Pricing{
		Unit:            extractString(p, "unit"),
		PerRef:          extractFloat(p, "per_ref_image_usd", 0),
		PerImage:        tiers("per_image_tiers_usd"),
		PerSecond:       tiers("per_second_tiers_usd"),
		ReferenceSecond: tiers("reference_per_second_tiers_usd"),
		PerSecondFlat:   extractFloat(p, "per_second_usd", 0),
		Per1KChars:      extractFloat(p, "per_1000_chars_usd", 0),
		Input:           extractFloat(p, "input_per_1m_tokens_usd", 0),
		Output:          extractFloat(p, "output_per_1m_tokens_usd", 0),
	}
}
func (m ModelInfo) Quote(res string, seconds int) float64 {
	return m.QuoteVideo(res, seconds, 0)
}

func (m ModelInfo) QuoteVideo(res string, seconds int, refVideoSeconds float64) float64 {
	tiers, def, n := m.Pricing.PerImage, "2k", float64(1)
	if m.Modality == "video" {
		tiers, def, n = m.Pricing.PerSecond, "720p", float64(seconds)
		if n <= 0 {
			n = 5
		}
		if m.BillReferenceVideo && refVideoSeconds > 0 {
			capSec := float64(m.MaxReferenceVideoSeconds)
			if capSec <= 0 {
				capSec = 30
			}
			ref := math.Min(math.Ceil(refVideoSeconds), capSec)
			if Seedance26(m.Code) || Seedance26(m.ID) {
				if len(m.Pricing.ReferenceSecond) > 0 {
					tiers = m.Pricing.ReferenceSecond
				}
				if strings.HasSuffix(m.Code, "-edit") || strings.HasSuffix(m.Code, "-motion-control") || strings.HasSuffix(m.ID, "-edit") || strings.HasSuffix(m.ID, "-motion-control") {
					ref = math.Max(4, ref)
					n = ref
				} else {
					ref = math.Max(ref, math.Ceil(n*2/3))
				}
			} else if m.ID == "muse-video-2-edit" || m.Code == "sx-muse-video-2-edit" {
				n = ref
			}
			n += ref
		}
	}
	if len(tiers) == 0 {
		return m.EstimatedUSD
	}
	price, ok := tiers[strings.ToLower(strings.TrimSpace(res))]
	if !ok {
		price, ok = tiers[def]
	}
	if !ok {
		keys := make([]string, 0, len(tiers))
		for k := range tiers {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		price = tiers[keys[0]]
	}
	return math.Round(price*n*1e6) / 1e6
}

func Blocked(list []ModelInfo, blocks map[string]bool, role, model string) bool {
	auto := model == "" || model == "auto" || model == "default" || strings.HasSuffix(model, "/default")
	found := false
	for _, m := range list {
		if m.Modality != role && !(role == "text" && m.Modality == "vision") {
			continue
		}
		if m.Code == model || m.ID == model || (auto && m.IsDefault && m.Modality == role) {
			found = true
			if blocks[m.Modality+":"+m.ID] {
				return true
			}
		}
	}
	// With no known default or alias we cannot enforce a disabled route.
	if !found {
		for k := range blocks {
			if strings.HasPrefix(k, role+":") || (role == "text" && strings.HasPrefix(k, "vision:")) {
				return true
			}
		}
	}
	return blocks[role+":"+model]
}
func (c *Client) checkPolicy(ctx context.Context, key, role, model string) error {
	if c.AllowModel == nil {
		return nil
	}
	return c.AllowModel(ctx, key, role, model)
}

// Never add the header and body together. A billed amount, including zero,
// is authoritative. A streaming preauthorization header is not a settlement.
func billed(data map[string]any, fallback float64) float64 {
	for _, k := range []string{"billed_usd", "charged_usd", "cost_usd"} {
		for _, m := range []map[string]any{data, asMap(data["usage"]), asMap(data["data"]), asMap(data["billing"]), asMap(data["result"])} {
			if value := extractFloat(m, k, -1); value >= 0 && !math.IsInf(value, 0) {
				return value
			}
		}
	}
	return fallback
}

// ConfirmedFree distinguishes an explicit zero settlement from a missing
// amount. Only the former makes it safe to request another image after
// receiving a technically valid response that failed content checks.
func (r *ImageResult) ConfirmedFree() bool {
	return r != nil && r.CostUSD == 0 && billed(r.Raw, -1) == 0
}

// Only completed jobs carry the final charge. Missing data never authorizes
// billing the preauthorization in X-AI-Cost-USD.
func (c *Client) streamSettlement(ctx context.Context, key, id string) (float64, bool) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
	defer cancel()
	for _, delay := range []time.Duration{0, 150 * time.Millisecond, 450 * time.Millisecond, 900 * time.Millisecond} {
		select {
		case <-ctx.Done():
			return 0, false
		case <-time.After(delay):
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.BaseURL+"/v1/jobs/job_"+id, nil)
		if err != nil {
			break
		}
		req.Header.Set("Authorization", "Bearer "+key)
		resp, err := c.HTTP.Do(req)
		if err != nil {
			continue
		}
		var data map[string]any
		err = json.NewDecoder(io.LimitReader(resp.Body, 2<<20)).Decode(&data)
		_ = resp.Body.Close()
		if resp.StatusCode == 401 || resp.StatusCode == 403 || resp.StatusCode == 404 {
			break
		}
		if err != nil || resp.StatusCode != 200 {
			continue
		}
		if extractString(data, "job_id") != id {
			break
		}
		switch extractString(data, "status") {
		case "succeeded", "completed", "done", "success":
			if amount := billed(data, -1); amount >= 0 {
				return amount, true
			}
		case "failed", "cancelled", "canceled":
			return 0, false
		}
	}
	log.Printf("[credits] no final bill for stream job %s", id)
	return 0, false
}

package rustai

import (
	"context"
	"errors"
	"math"
	"strings"
)

// HasImagePolicy signals that the shared client owns automatic image recovery.
// A concrete selection by a user, an app or BM always stays pinned.
func (c *Client) HasImagePolicy() bool {
	return c != nil && c.ImagePrimary != ""
}

func autoImage(model string) bool {
	switch strings.ToLower(strings.TrimSpace(model)) {
	case "", "auto", "default", "image/default":
		return true
	}
	return false
}

func imageRoute(list []ModelInfo, code string) int {
	if code == "" || code == "off" {
		return -1
	}
	for i, m := range list {
		if m.Modality != "image" || m.MediaTool != "" || m.Deprecated {
			continue
		}
		if m.Code == code || (m.PriceSource == "public" && m.ID == publicImageID(code)) {
			return i
		}
	}
	return -1
}

func (c *Client) setImageDefault(list []ModelInfo) {
	if !c.HasImagePolicy() {
		ensureImageDefault(list)
		return
	}
	index := imageRoute(list, c.ImagePrimary)
	if index < 0 {
		index = imageRoute(list, c.ImageFallback)
	}
	for i := range list {
		if list[i].Modality == "image" {
			list[i].IsDefault = i == index
		}
	}
}

type imageBackup struct {
	primaryID, code           string
	primaryMicro, backupMicro int64
}

// Use the same account and resolution as the original quote. The caller's
// own explicit limit is never loosened, even when Creator covers a difference.
func imagePriceMicro(model ModelInfo, req ImageRequest) int64 {
	tier := strings.ToLower(strings.TrimSpace(req.Resolution))
	if tier == "" || tier == "auto" {
		tier = "2k"
	}
	price := model.Pricing.PerImage[tier]
	if price <= 0 || model.PriceSource != "account" || len(req.ReferenceImages) > model.MaxRefs {
		return 0
	}
	return int64(math.Round((price + model.Pricing.PerRef*float64(len(req.ReferenceImages))) * 1e6))
}

func (c *Client) planImage(ctx context.Context, key string, req *ImageRequest) (*imageBackup, error) {
	if key == "" || !autoImage(req.Model) {
		return nil, nil
	}
	list, err := c.ListModels(ctx, key, false)
	if !c.HasImagePolicy() {
		for _, m := range list {
			if m.Modality == "image" && m.IsDefault && !m.Deprecated && m.MediaTool == "" {
				req.Model = m.Code
				break
			}
		}
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	for _, m := range list {
		if !m.IsDefault || m.Modality != "image" || m.PriceSource != "account" {
			continue
		}
		req.Model = m.Code
		if m.MaxRefs > 0 && len(req.ReferenceImages) > m.MaxRefs {
			return nil, errors.New("参考图数量超出默认模型上限，请减少参考图后再试")
		}
		limit := req.MaxCostMicro
		price := imagePriceMicro(m, *req)
		if price > 0 && (limit == 0 || price < limit) {
			req.MaxCostMicro = price
		}
		index := imageRoute(list, c.ImageFallback)
		if index < 0 || m.Code != c.ImagePrimary || price == 0 || req.EditOperation != "" || req.MaskURL != "" ||
			req.TargetLanguage != "" || (c.SyncImages && !req.Async) {
			return nil, nil
		}
		backup := list[index]
		other := imagePriceMicro(backup, *req)
		if backup.ID == m.ID || other == 0 || (limit > 0 && other > limit) {
			return nil, nil
		}
		return &imageBackup{
			primaryID: m.ID, code: backup.Code,
			primaryMicro: price, backupMicro: other,
		}, nil
	}
	return nil, errors.New("无法确认平台默认生图模型和价格，请刷新模型目录后重试")
}

// Accept the refund signal only from a poll of the precise failed image job.
// A generic 5xx, lost submit response, timeout, cancellation or moderation
// failure is never sufficient evidence for a second generation.
func refundedImage(job map[string]any, id string, failure *GatewayError) string {
	switch failure.Code {
	case "ai_image_no_output", "ai_image_unavailable", "ai_provider_rate_limited":
	default:
		return ""
	}
	detail := asMap(job["error"])
	if extractString(detail, "code") != failure.Code || detail["fallback_allowed"] != true {
		return ""
	}
	if !failure.Terminal || extractString(job, "status") != "failed" || extractString(job, "modality") != "image" ||
		extractString(job, "job_id") != strings.TrimPrefix(id, "job_") || extractFloat(job, "cost_usd", -1) != 0 ||
		billed(job, -1) != 0 || job["output"] != nil || extractString(job, "result_media_url") != "" ||
		job["result"] != nil || extractString(job, "result_poster_url") != "" || IsContentRejection(failure.Message) {
		return ""
	}
	return extractString(job, "model")
}

// BillableUSD is the user-facing cost basis, before the normal BM multiplier.
// CostUSD and Raw always retain the actual gateway settlement.
func (r *ImageResult) BillableUSD() float64 {
	if r.absorbedMicro == 0 {
		return r.CostUSD
	}
	return float64(max(0, int64(math.Round(r.CostUSD*1e6))-r.absorbedMicro)) / 1e6
}

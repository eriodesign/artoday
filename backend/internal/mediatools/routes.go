// Package mediatools binds Creator operations to an account's live Suanxi catalog.
package mediatools

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"strings"

	"creator-backend/internal/rustai"
)

type Route struct {
	Configured bool    `json:"-"`
	ID         string  `json:"id"`
	Name       string  `json:"name"`
	Native     string  `json:"native"`
	Enabled    bool    `json:"enabled"`
	Primary    string  `json:"primary"`
	Fallback   string  `json:"fallback"`
	Resolution string  `json:"resolution"`
	Limit      float64 `json:"limit"`
	Prompt     string  `json:"prompt"`
}

func Defaults() []Route {
	const flash = "seedream-5.0-flash"
	const flare = "gpt-image-2.6-flare"
	const nano = "nano-banana-2.1"
	var out []Route
	add := func(id, name, op, model, backup, res, prompt string) {
		out = append(out, Route{ID: id, Name: name, Native: op, Enabled: true, Primary: model, Fallback: backup, Resolution: res, Prompt: prompt})
	}
	// Keep BM and the workbench in the same order. Background presets use
	// the cutout provider and finish the requested background locally.
	add("cutout", "透明抠图", "cutout", "wavespeed-ai/image-background-remover", "", "", "")
	add("white", "电商白底图", "cutout", "wavespeed-ai/image-background-remover", "", "", "")
	add("color", "纯色换背景", "cutout", "wavespeed-ai/image-background-remover", "", "", "")
	add("standard", "主图标准化", "cutout", "wavespeed-ai/image-background-remover", "", "", "")
	add("upscale", "高清增强", "upscale", "wavespeed-ai/image-upscaler", "", "4k", "")
	add("watermark", "一键去水印", "watermark", "wavespeed-ai/image-watermark-remover", "", "", "")
	add("erase", "精准消除", "erase", "wavespeed-ai/image-eraser", "", "", "")
	add("fill", "局部重绘", "fill", "wavespeed-ai/flux-fill-dev", "", "", "")
	add("remove_text", "清除文字", "remove_text", "wavespeed-ai/image-text-remover", "", "", "")
	add("translate", "图片翻译", "translate", flare, "gpt-image-2.6-sunburst", "2k", "翻译画面中的文案，保留商标、数字、字号、布局和包装细节。")
	add("try_on", "虚拟试衣", "try_on", "bria/virtual-try-on", nano, "2k", "让第一张人物穿戴后续参考服饰，保持脸部、服饰版型、图案与材质。")
	add("scene", "商品场景", "", flash, nano, "2k", "仅替换场景，保留商品形状、比例、包装文字和标识，光影自然。")
	add("video_upscale", "视频增强", "video_upscale", "wavespeed-ai/video-upscaler", "", "1080p", "")
	add("video_watermark", "视频去水印", "video_watermark", "wavespeed-ai/video-watermark-remover", "", "1080p", "")
	add("video_background", "视频换背景", "video_background", "wavespeed-ai/video-background-remover", "", "1080p", "")
	add("video_erase", "视频消除", "video_erase", "wavespeed-ai/video-eraser", "", "1080p", "")
	return out
}

func (r Route) Video() bool { return strings.HasPrefix(r.ID, "video_") }

func (r Route) General() bool {
	return r.Native == "" || r.ID == "translate" || r.ID == "try_on" || r.ID == "watermark"
}

func (r Route) Supports(m rustai.ModelInfo) bool {
	if m.PriceSource == "public" || m.Deprecated {
		return false
	}
	if m.Modality != "image" && m.Modality != "video" || r.Video() != (m.Modality == "video") {
		return false
	}
	if m.MediaTool == "" {
		return r.General() && m.Pricing.Input == 0 && m.Pricing.Output == 0
	}
	return r.Native == m.MediaTool
}

func (r Route) Check(list []rustai.ModelInfo) error {
	if r.Limit < 0 || r.Limit > 1000 || len(r.Prompt) > 2400 || r.Primary == "" || r.Primary == r.Fallback {
		return errors.New("请核对价格上限、提示词和主备线路")
	}
	for _, id := range []string{r.Primary, r.Fallback} {
		if id == "" {
			continue
		}
		found := false
		for _, m := range list {
			if (id == m.ID || id == m.Code) && r.Supports(m) && accepts(m, r.Resolution) {
				found = true
				break
			}
		}
		if !found {
			return errors.New("模型未授权或不支持当前操作和分辨率")
		}
	}
	return nil
}

func accepts(m rustai.ModelInfo, res string) bool {
	if res == "" {
		return m.MediaTool != "" && m.MediaTool != "upscale" && !strings.HasPrefix(m.MediaTool, "video_")
	}
	switch res {
	case "1k", "2k", "4k", "8k", "720p", "1080p":
	default:
		return false
	}
	if m.Modality == "video" {
		return m.Pricing.PerSecond[res] > 0
	}
	if res == "8k" && m.MediaTool != "upscale" {
		return false
	}
	if res == "720p" || res == "1080p" {
		return false
	}
	return len(m.Pricing.PerImage) == 0 || m.Pricing.PerImage[res] > 0
}

func Allowed(ctx context.Context, db *sql.DB, list []rustai.ModelInfo) ([]rustai.ModelInfo, error) {
	if db == nil {
		return list, nil
	}
	rows, err := db.QueryContext(ctx, "SELECT modality,model FROM ai_bm_model_blocks")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	blocked := map[string]bool{}
	for rows.Next() {
		var role, id string
		if err = rows.Scan(&role, &id); err != nil {
			return nil, err
		}
		blocked[role+":"+id] = true
	}
	out := make([]rustai.ModelInfo, 0, len(list))
	for _, m := range list {
		if !blocked[m.Modality+":"+m.ID] && !m.Deprecated && m.PriceSource != "public" {
			out = append(out, m)
		}
	}
	return out, rows.Err()
}

func Read(ctx context.Context, db *sql.DB) ([]Route, error) {
	defs := Defaults()
	if db == nil {
		return defs, nil
	}
	rows, err := db.QueryContext(ctx, "SELECT operation,config_json FROM ai_media_routes")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var op string
		var buf []byte
		if err = rows.Scan(&op, &buf); err != nil {
			return nil, err
		}
		for i, d := range defs {
			if d.ID == op {
				if err = json.Unmarshal(buf, &defs[i]); err != nil {
					return nil, err
				}
				defs[i].Configured = true
				defs[i].ID, defs[i].Name, defs[i].Native = d.ID, d.Name, d.Native
			}
		}
	}
	return defs, rows.Err()
}

type Plan struct {
	Route      Route
	Candidates []rustai.ModelInfo
	Resolution string
	USD        float64
}

func (r Route) Resolve(list []rustai.ModelInfo, res string, seconds, refs int) (Plan, error) {
	p := Plan{Route: r, Resolution: r.Resolution}
	if !r.Enabled {
		return p, errors.New("此工具已由管理员停用")
	}
	if res != "" && (r.ID == "upscale" || r.ID == "video_upscale" || r.General() && r.Resolution != "") {
		p.Resolution = strings.ToLower(res)
	}
	if r.Video() && (seconds < 3 || seconds > 600) {
		return p, errors.New("请检查视频时长")
	}
	for _, id := range []string{r.Primary, r.Fallback} {
		if id == "" {
			continue
		}
		for _, m := range list {
			if (m.ID != id && m.Code != id) || !r.Supports(m) || !accepts(m, p.Resolution) || m.MaxSeconds > 0 && seconds > m.MaxSeconds || m.MaxRefs > 0 && refs > m.MaxRefs {
				continue
			}
			price := math.Round((m.Quote(p.Resolution, seconds)+m.Pricing.PerRef*float64(refs))*1e6) / 1e6
			if price <= 0 || r.Limit > 0 && price > r.Limit+1e-9 {
				continue
			}
			if len(p.Candidates) > 0 && p.Candidates[0].Code == m.Code {
				continue
			}
			p.Candidates = append(p.Candidates, m)
			p.USD = math.Max(price, p.USD)
			break
		}
	}
	if len(p.Candidates) == 0 {
		return p, errors.New("无可用工具线路，请检查授权、分辨率、素材数量、时长与单次费用上限")
	}
	return p, nil
}

// DefaultPlan uses the same minimal input as the media workbench.
func (r Route) DefaultPlan(list []rustai.ModelInfo) (Plan, error) {
	refs := 1
	if r.Video() {
		refs = 0
	} else if r.ID == "try_on" {
		refs = 2
	}
	return r.Resolve(list, r.Resolution, 3, refs)
}

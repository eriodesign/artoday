package rustai

import "strings"

// MuseSourceVideo distinguishes operations that require an original clip from R2V.
func MuseSourceVideo(model string) bool {
	switch strings.TrimPrefix(model, "sx-") {
	case "muse-video-2-edit", "muse-video-2-extend":
		return true
	}
	return false
}

func MuseVideo(model string) bool {
	switch strings.TrimPrefix(model, "sx-") {
	case "muse-video-2", "muse-video-2-backup":
		return true
	}
	return MuseSourceVideo(model)
}

func Seedance26(code string) bool {
	id := strings.TrimPrefix(code, "sx-")
	return id == "seedance-2.6" || strings.HasPrefix(id, "seedance-2.6-")
}
func ReferenceGeneration(code string) bool {
	switch strings.TrimPrefix(code, "sx-") {
	case "muse-video-2-reference", "seedance-2.6", "seedance-2.6-flash":
		return true
	}
	return false
}
func SeedanceSource(code string) bool {
	return Seedance26(code) && (strings.HasSuffix(code, "-edit") || strings.HasSuffix(code, "-extend") || strings.HasSuffix(code, "-motion-control"))
}

// CachedModels returns the last fetched catalog without any network call.
func (c *Client) CachedModels() []ModelInfo {
	c.mu.RLock()
	defer c.mu.RUnlock()
	out := make([]ModelInfo, len(c.cachedModels))
	copy(out, c.cachedModels)
	return out
}

// ModelLabel returns a vendor-neutral display label for a model code or id,
// using only the cached catalog.
func (c *Client) ModelLabel(model string) string {
	model = strings.TrimSpace(model)
	low := strings.ToLower(model)
	if low == "" || low == "auto" || low == "default" || strings.HasSuffix(low, "/default") {
		return "默认模型"
	}
	switch publicImageID(low) {
	case "gpt-image-2.6-sunburst":
		return "GPT Image 2.6 Sunburst"
	case "nano-banana-3":
		return "Nano Banana 3"
	}
	for _, m := range c.CachedModels() {
		if m.Code == model || m.ID == model {
			return m.DisplayName
		}
	}
	return formatModelName(model)
}

// stageLabel translates gateway job stages for progress text.
func stageLabel(stage string) string {
	switch strings.ToLower(stage) {
	case "queued":
		return "排队中"
	case "prompting":
		return "解析提示词"
	case "submitting":
		return "提交任务"
	case "generating", "running":
		return "生成中"
	case "polling":
		return "渲染中"
	case "uploading":
		return "上传结果"
	case "done":
		return "完成"
	case "":
		return "处理中"
	default:
		return stage
	}
}

func extractPosterURL(data map[string]any) string {
	for _, container := range []map[string]any{data, asMap(data["output"]), asMap(data["result"]), asMap(data["data"])} {
		if u := extractString(container, "poster_url"); u != "" {
			return u
		}
	}
	return ""
}

package workflow

import (
	"encoding/json"
	"fmt"
	"strings"

	"creator-backend/internal/pubid"
)

type NodeRow struct {
	ID        int64          `json:"id"`
	NodeKey   string         `json:"node_key"`
	Type      string         `json:"type"`
	PositionX int            `json:"position_x"`
	PositionY int            `json:"position_y"`
	GroupID   *int64         `json:"group_id,omitempty"`
	Config    map[string]any `json:"config_json"`
}

type EdgeRow struct {
	ID            int64  `json:"id"`
	SourceNodeKey string `json:"source_node_key"`
	TargetNodeKey string `json:"target_node_key"`
	SourceHandle  string `json:"source_handle"`
	TargetHandle  string `json:"target_handle"`
}

// ResolvedInputs holds normalized typed inputs gathered from all incoming edges
// to a workflow node, eliminating the legacy PortResolver drop bug.
type ResolvedInputs struct {
	ByHandle map[string]any `json:"by_handle"`
	Texts    []string       `json:"texts"`
	Images   []string       `json:"images"`
	Videos   []string       `json:"videos"`
	Masks    []string       `json:"masks"`
	AssetIDs []int64        `json:"-"` // Internal ID. ToMap exposes public IDs in asset_ids.
	BrandKit map[string]any `json:"brand_kit,omitempty"`
	Palette  []any          `json:"palette,omitempty"`
	RawUp    []any          `json:"raw_up,omitempty"`
}

// ResolveInputs collects all incoming edge outputs for targetNodeKey regardless of
// whether the node type is registered in static catalogs or uses dynamic handles.
func ResolveInputs(targetNodeKey string, edges []EdgeRow, outputs map[string]map[string]any) *ResolvedInputs {
	res := &ResolvedInputs{
		ByHandle: map[string]any{},
	}

	seenImg := map[string]bool{}
	seenVid := map[string]bool{}
	seenMask := map[string]bool{}
	addImg := func(u string) {
		u = strings.TrimSpace(u)
		if u != "" && !seenImg[u] {
			seenImg[u] = true
			res.Images = append(res.Images, u)
		}
	}
	addVid := func(u string) {
		u = strings.TrimSpace(u)
		if u != "" && !seenVid[u] {
			seenVid[u] = true
			res.Videos = append(res.Videos, u)
		}
	}
	addMask := func(u string) {
		u = strings.TrimSpace(u)
		if u != "" && !seenMask[u] {
			seenMask[u] = true
			res.Masks = append(res.Masks, u)
		}
	}

	for _, e := range edges {
		if e.TargetNodeKey != targetNodeKey {
			continue
		}
		upOut, ok := outputs[e.SourceNodeKey]
		if !ok || upOut == nil {
			continue
		}

		srcHandle := normalizeHandle(e.SourceHandle)
		tgtHandle := normalizeHandle(e.TargetHandle)

		// Determine value extracted from upstream output
		var val any
		if srcHandle != "" {
			if v, exists := upOut[srcHandle]; exists {
				val = v
			}
		}
		if val == nil {
			val = upOut
		}

		// Record under target handle (if multiple edges target same handle, merge into slice)
		hKey := tgtHandle
		if hKey == "" {
			hKey = "default"
		}
		if existing, exists := res.ByHandle[hKey]; exists {
			if arr, ok := existing.([]any); ok {
				res.ByHandle[hKey] = append(arr, val)
			} else {
				res.ByHandle[hKey] = []any{existing, val}
			}
		} else {
			res.ByHandle[hKey] = val
		}
		res.RawUp = append(res.RawUp, val)

		// Route into typed buckets by handle semantics + payload inspection
		isMaskHandle := strings.Contains(tgtHandle, "mask") || strings.Contains(srcHandle, "mask")

		// Extract texts / prompts
		if s := extractTextValue(upOut, srcHandle); s != "" {
			res.Texts = append(res.Texts, s)
		}

		// Extract images
		for _, imgURL := range extractImageURLs(upOut) {
			if isMaskHandle {
				addMask(imgURL)
			} else {
				addImg(imgURL)
			}
		}
		if mURL := strField(upOut, "mask_url"); mURL != "" {
			addMask(mURL)
		}

		// Extract videos
		for _, vURL := range extractVideoURLs(upOut) {
			addVid(vURL)
		}

		// Extract asset_id
		if aid := int64Field(upOut, "asset_id"); aid > 0 {
			res.AssetIDs = append(res.AssetIDs, aid)
		}

		// Extract brand kit / palette
		if bk, ok := upOut["brand_kit"].(map[string]any); ok {
			res.BrandKit = bk
		} else if upOut["primary_color"] != nil && upOut["name"] != nil {
			res.BrandKit = upOut
		}
		if pal, ok := upOut["palette"].([]any); ok {
			res.Palette = append(res.Palette, pal...)
		} else if cols, ok := upOut["colors"].([]any); ok {
			res.Palette = append(res.Palette, cols...)
		}
	}

	return res
}

func (r *ResolvedInputs) CombinedPrompt(configPrompt string) string {
	parts := make([]string, 0, len(r.Texts)+2)
	for _, t := range r.Texts {
		t = strings.TrimSpace(t)
		if t != "" {
			parts = append(parts, t)
		}
	}
	if cp := strings.TrimSpace(configPrompt); cp != "" {
		// Avoid duplicating identical text
		dup := false
		for _, p := range parts {
			if p == cp {
				dup = true
				break
			}
		}
		if !dup {
			parts = append(parts, cp)
		}
	}
	if r.BrandKit != nil {
		if name := strField(r.BrandKit, "name"); name != "" {
			color := strField(r.BrandKit, "primary_color")
			sec := strField(r.BrandKit, "secondary_color")
			brandHint := fmt.Sprintf("Brand: %s", name)
			if color != "" {
				brandHint += fmt.Sprintf(", primary color %s", color)
			}
			if sec != "" {
				brandHint += fmt.Sprintf(", secondary color %s", sec)
			}
			parts = append(parts, brandHint)
		}
	}
	return strings.Join(parts, "\n")
}

func (r *ResolvedInputs) FirstImage() string {
	if len(r.Images) > 0 {
		return r.Images[0]
	}
	return ""
}

func (r *ResolvedInputs) FirstMask() string {
	if len(r.Masks) > 0 {
		return r.Masks[0]
	}
	return ""
}

func (r *ResolvedInputs) FirstVideo() string {
	if len(r.Videos) > 0 {
		return r.Videos[0]
	}
	return ""
}

func (r *ResolvedInputs) ToMap() map[string]any {
	return map[string]any{
		"texts":     r.Texts,
		"images":    r.Images,
		"videos":    r.Videos,
		"masks":     r.Masks,
		"asset_ids": pubid.List(r.AssetIDs),
		"by_handle": r.ByHandle,
	}
}

func normalizeHandle(h string) string {
	h = strings.TrimSpace(strings.ToLower(h))
	h = strings.TrimPrefix(h, "in-")
	h = strings.TrimPrefix(h, "out-")
	h = strings.TrimPrefix(h, "in_")
	h = strings.TrimPrefix(h, "out_")
	return h
}

func extractTextValue(m map[string]any, preferredHandle string) string {
	if preferredHandle != "" {
		if s := strField(m, preferredHandle); s != "" && !looksLikeMediaURL(s) {
			return s
		}
	}
	for _, k := range []string{"prompt", "text", "expanded_prompt", "description", "content", "copy", "output_text", "summary", "answer"} {
		if s := strField(m, k); s != "" && !looksLikeMediaURL(s) {
			return s
		}
	}
	if j, ok := m["json"]; ok && j != nil {
		if b, err := json.Marshal(j); err == nil {
			return string(b)
		}
	}
	return ""
}

func extractImageURLs(m map[string]any) []string {
	var out []string
	for _, k := range []string{"image_url", "output_url"} {
		if s := strField(m, k); s != "" && !looksLikeVideoURL(s) {
			out = append(out, s)
		}
	}
	if s := strField(m, "url"); s != "" && !looksLikeVideoURL(s) {
		if t := strField(m, "type"); t == "" || t == "image" {
			out = append(out, s)
		}
	}
	for _, k := range []string{"images", "urls", "image_urls", "files"} {
		if arr, ok := m[k].([]any); ok {
			for _, item := range arr {
				switch x := item.(type) {
				case string:
					if x != "" && !looksLikeVideoURL(x) {
						out = append(out, x)
					}
				case map[string]any:
					if u := strField(x, "url"); u != "" && !looksLikeVideoURL(u) {
						out = append(out, u)
					} else if u := strField(x, "image_url"); u != "" {
						out = append(out, u)
					}
				}
			}
		}
		if arr, ok := m[k].([]string); ok {
			for _, s := range arr {
				if s != "" && !looksLikeVideoURL(s) {
					out = append(out, s)
				}
			}
		}
	}
	return out
}

func extractVideoURLs(m map[string]any) []string {
	var out []string
	if s := strField(m, "video_url"); s != "" {
		out = append(out, s)
	}
	if s := strField(m, "url"); s != "" && (looksLikeVideoURL(s) || strField(m, "type") == "video") {
		out = append(out, s)
	}
	if arr, ok := m["videos"].([]any); ok {
		for _, item := range arr {
			if s, ok := item.(string); ok && s != "" {
				out = append(out, s)
			}
		}
	}
	return out
}

func looksLikeMediaURL(s string) bool {
	return strings.HasPrefix(s, "http://") || strings.HasPrefix(s, "https://") || strings.HasPrefix(s, "/storage/") || strings.HasPrefix(s, "data:image/") || strings.HasPrefix(s, "data:video/")
}

func looksLikeVideoURL(s string) bool {
	ls := strings.ToLower(s)
	return strings.Contains(ls, ".mp4") || strings.Contains(ls, ".webm") || strings.Contains(ls, ".mov") || strings.HasPrefix(ls, "data:video/")
}

func strField(m map[string]any, key string) string {
	if m == nil {
		return ""
	}
	if s, ok := m[key].(string); ok {
		return strings.TrimSpace(s)
	}
	return ""
}

// int64Field reads a database id (asset_id, brand_kit_id …) from node config /
// upstream output: a public id or a legacy number.
func int64Field(m map[string]any, key string) int64 {
	if m == nil {
		return 0
	}
	return pubid.FromAny(m[key])
}

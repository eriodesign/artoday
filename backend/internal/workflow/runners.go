package workflow

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	_ "image/gif"
	_ "image/jpeg"
	"image/png"
	"math"
	"strings"

	"creator-backend/internal/pubid"
	"creator-backend/internal/storage"
	xdraw "golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

// IsInlineNode returns true for deterministic/non-AI nodes that execute directly
// inside Go without calling remote AI providers.
func IsInlineNode(nodeType string) bool {
	switch strings.ToLower(strings.TrimSpace(nodeType)) {
	case "text_prompt", "prompt", "design_brief", "sticky_note", "number", "toggle", "list", "seed",
		"image_upload", "upload_image", "upload_video", "upload_file", "product_image", "reference_image", "style_reference", "model_reference",
		"brand_kit", "color_palette", "prompt_concatenator", "router", "save_prompt", "preview", "export", "output",
		"crop", "resize", "rotate_flip", "color_adjust", "blur", "invert", "layer_compose", "watermark", "add_text":
		return true
	default:
		return false
	}
}

// RunInline executes deterministic in-process nodes natively in Go.
func RunInline(ctx context.Context, db *sql.DB, store *storage.Service, userID, projectID int64, node NodeRow, in *ResolvedInputs) (map[string]any, error) {
	nt := strings.ToLower(strings.TrimSpace(node.Type))
	cfg := node.Config
	if cfg == nil {
		cfg = map[string]any{}
	}

	switch nt {
	case "text_prompt", "prompt", "design_brief", "sticky_note":
		txt := firstNonEmpty(strField(cfg, "text"), strField(cfg, "prompt"), strField(cfg, "value"), strField(cfg, "brief"), in.CombinedPrompt(""))
		return map[string]any{
			"text":   txt,
			"prompt": txt,
		}, nil

	case "number", "seed", "toggle", "list":
		return map[string]any{
			"value": cfg["value"],
			"text":  fmt.Sprintf("%v", cfg["value"]),
		}, nil

	case "image_upload", "upload_image", "upload_video", "upload_file", "product_image", "reference_image", "style_reference", "model_reference":
		return runUploadNode(ctx, db, store, userID, projectID, nt, cfg, in)

	case "brand_kit":
		return runBrandKitNode(ctx, db, userID, cfg)

	case "color_palette":
		colors := cfg["colors"]
		if colors == nil {
			colors = cfg["palette"]
		}
		if colors == nil {
			colors = []string{"#0284c7", "#d97706", "#f59e0b", "#10b981"}
		}
		return map[string]any{
			"palette": colors,
			"colors":  colors,
		}, nil

	case "prompt_concatenator":
		sep := strField(cfg, "separator")
		if sep == "" {
			sep = ", "
		}
		parts := make([]string, 0, len(in.Texts)+2)
		if prefix := strField(cfg, "prefix"); prefix != "" {
			parts = append(parts, prefix)
		}
		for _, t := range in.Texts {
			if strings.TrimSpace(t) != "" {
				parts = append(parts, strings.TrimSpace(t))
			}
		}
		if suffix := strField(cfg, "suffix"); suffix != "" {
			parts = append(parts, suffix)
		}
		if extra := strField(cfg, "text"); extra != "" && len(in.Texts) == 0 {
			parts = append(parts, extra)
		}
		joined := strings.Join(parts, sep)
		return map[string]any{
			"text":   joined,
			"prompt": joined,
		}, nil

	case "save_prompt":
		txt := in.CombinedPrompt(strField(cfg, "text"))
		return map[string]any{"text": txt, "prompt": txt, "saved": true}, nil

	case "router", "preview", "export", "output":
		out := map[string]any{}
		if txt := in.CombinedPrompt(""); txt != "" {
			out["text"] = txt
			out["prompt"] = txt
		}
		if img := in.FirstImage(); img != "" {
			out["image_url"] = img
			out["url"] = img
			out["images"] = in.Images
		}
		if vid := in.FirstVideo(); vid != "" {
			out["video_url"] = vid
			out["url"] = vid
		}
		if len(in.AssetIDs) > 0 {
			out["asset_id"] = pubid.Of(in.AssetIDs[0])
		}
		return out, nil

	case "crop", "resize", "rotate_flip", "color_adjust", "blur", "invert", "layer_compose", "watermark", "add_text":
		return runImageTransform(ctx, db, store, userID, projectID, nt, cfg, in)

	default:
		return map[string]any{"ok": true}, nil
	}
}

func runUploadNode(ctx context.Context, db *sql.DB, store *storage.Service, userID, projectID int64, nt string, cfg map[string]any, in *ResolvedInputs) (map[string]any, error) {
	// 1. Legacy asset_id lookup
	if aid := int64Field(cfg, "asset_id"); aid > 0 && db != nil {
		var url, typ string
		var w, h sql.NullInt64
		err := db.QueryRowContext(ctx, `SELECT url, type, width, height FROM ai_assets WHERE id = ? AND user_id = ?`, aid, userID).Scan(&url, &typ, &w, &h)
		if err == nil && url != "" {
			res := map[string]any{
				"asset_id": pubid.Of(aid),
				"url":      url,
				"type":     typ,
				"width":    w.Int64,
				"height":   h.Int64,
			}
			if typ == "video" {
				res["video_url"] = url
			} else {
				res["image_url"] = url
				res["images"] = []string{url}
			}
			return res, nil
		}
	}

	// 2. Frontend `config.files: [{url, name, ...}]` or direct `url`/`image_url`/`video_url`
	var urls []string
	if files, ok := cfg["files"].([]any); ok {
		for _, item := range files {
			if fm, ok := item.(map[string]any); ok {
				if u := strField(fm, "url"); u != "" {
					urls = append(urls, u)
				}
			}
		}
	}
	for _, k := range []string{"url", "image_url", "video_url"} {
		if u := strField(cfg, k); u != "" {
			urls = append(urls, u)
		}
	}
	if len(urls) == 0 && in.FirstImage() != "" {
		urls = append(urls, in.FirstImage())
	}
	if len(urls) == 0 && in.FirstVideo() != "" {
		urls = append(urls, in.FirstVideo())
	}

	if len(urls) == 0 {
		return nil, errors.New("上传节点缺少素材，请先在节点内上传图片/视频或选择资源")
	}

	// Persist data: URLs to local storage so downstream Rust AI / preview / assets work cleanly
	persisted := make([]string, 0, len(urls))
	var firstAssetID int64
	for i, u := range urls {
		if strings.HasPrefix(u, "data:") && store != nil {
			sf, err := store.SaveBase64(u, "", "uploads")
			if err == nil {
				u = sf.URL
				if db != nil && i == 0 {
					res, err := db.ExecContext(ctx,
						`INSERT INTO ai_assets (user_id, project_id, type, source, filename, mime_type, file_size, width, height, url)
						 VALUES (?, ?, ?, 'upload', ?, ?, ?, ?, ?, ?)`,
						userID, nullableID(projectID), sf.AssetType, sf.Filename, sf.MimeType, sf.FileSize, sf.Width, sf.Height, sf.URL,
					)
					if err == nil {
						firstAssetID, _ = res.LastInsertId()
					}
				}
			}
		}
		persisted = append(persisted, u)
	}

	isVideo := nt == "upload_video" || looksLikeVideoURL(persisted[0])
	out := map[string]any{
		"url":   persisted[0],
		"urls":  persisted,
		"files": persisted,
	}
	if firstAssetID > 0 {
		out["asset_id"] = pubid.Of(firstAssetID)
	}
	if isVideo {
		out["type"] = "video"
		out["video_url"] = persisted[0]
	} else {
		out["type"] = "image"
		out["image_url"] = persisted[0]
		out["images"] = persisted
	}
	return out, nil
}

func runBrandKitNode(ctx context.Context, db *sql.DB, userID int64, cfg map[string]any) (map[string]any, error) {
	bkID := int64Field(cfg, "brand_kit_id")
	if bkID <= 0 {
		bkID = int64Field(cfg, "id")
	}
	if bkID > 0 && db != nil {
		var name string
		var primary, secondary, paletteJ, fontsJ, voiceJ sql.NullString
		err := db.QueryRowContext(ctx,
			`SELECT name, primary_color, secondary_color, palette_json, fonts_json, voice_json
			 FROM ai_brand_kits WHERE id = ? AND owner_id = ?`,
			bkID, userID,
		).Scan(&name, &primary, &secondary, &paletteJ, &fontsJ, &voiceJ)
		if err == nil {
			kit := map[string]any{
				"id":              pubid.Of(bkID),
				"name":            name,
				"primary_color":   primary.String,
				"secondary_color": secondary.String,
			}
			if paletteJ.Valid {
				var v any
				_ = json.Unmarshal([]byte(paletteJ.String), &v)
				kit["palette"] = v
			}
			if fontsJ.Valid {
				var v any
				_ = json.Unmarshal([]byte(fontsJ.String), &v)
				kit["fonts"] = v
			}
			if voiceJ.Valid {
				var v any
				_ = json.Unmarshal([]byte(voiceJ.String), &v)
				kit["voice"] = v
			}
			return map[string]any{
				"brand_kit": kit,
				"text":      fmt.Sprintf("Brand %s (%s / %s)", name, primary.String, secondary.String),
			}, nil
		}
	}
	return map[string]any{"brand_kit": cfg}, nil
}

func runImageTransform(ctx context.Context, db *sql.DB, store *storage.Service, userID, projectID int64, nt string, cfg map[string]any, in *ResolvedInputs) (map[string]any, error) {
	srcURL := in.FirstImage()
	if srcURL == "" {
		srcURL = firstNonEmpty(strField(cfg, "image_url"), strField(cfg, "url"))
	}
	if srcURL == "" {
		return nil, fmt.Errorf("节点 %s 需要输入图像", nt)
	}
	raw, _, err := store.ReadBytes(srcURL)
	if err != nil {
		return nil, fmt.Errorf("读取输入图像失败: %w", err)
	}
	srcImg, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return nil, fmt.Errorf("解码输入图像失败: %w", err)
	}

	var dst image.Image = srcImg
	b := srcImg.Bounds()
	w, h := b.Dx(), b.Dy()

	switch nt {
	case "resize":
		tw := int(floatCfg(cfg, "width", float64(w)))
		th := int(floatCfg(cfg, "height", float64(h)))
		if tw <= 0 {
			tw = w
		}
		if th <= 0 {
			th = h
		}
		if tw > 4096 {
			tw = 4096
		}
		if th > 4096 {
			th = 4096
		}
		outImg := image.NewRGBA(image.Rect(0, 0, tw, th))
		xdraw.CatmullRom.Scale(outImg, outImg.Bounds(), srcImg, b, xdraw.Over, nil)
		dst = outImg

	case "crop":
		x := int(floatCfg(cfg, "x", 0))
		y := int(floatCfg(cfg, "y", 0))
		cw := int(floatCfg(cfg, "width", float64(w)))
		ch := int(floatCfg(cfg, "height", float64(h)))
		if x < 0 {
			x = 0
		}
		if y < 0 {
			y = 0
		}
		if cw <= 0 || x+cw > w {
			cw = w - x
		}
		if ch <= 0 || y+ch > h {
			ch = h - y
		}
		if cw < 1 {
			cw = 1
		}
		if ch < 1 {
			ch = 1
		}
		outImg := image.NewRGBA(image.Rect(0, 0, cw, ch))
		xdraw.Copy(outImg, image.Point{}, srcImg, image.Rect(b.Min.X+x, b.Min.Y+y, b.Min.X+x+cw, b.Min.Y+y+ch), xdraw.Src, nil)
		dst = outImg

	case "rotate_flip":
		deg := int(floatCfg(cfg, "rotate", floatCfg(cfg, "angle", 0))) % 360
		if deg < 0 {
			deg += 360
		}
		flipH := boolCfg(cfg, "flip_h", false) || boolCfg(cfg, "flip_x", false)
		flipV := boolCfg(cfg, "flip_v", false) || boolCfg(cfg, "flip_y", false)
		outImg := rotateFlipRGBA(srcImg, deg, flipH, flipV)
		dst = outImg

	case "invert":
		outImg := image.NewRGBA(image.Rect(0, 0, w, h))
		for y := 0; y < h; y++ {
			for x := 0; x < w; x++ {
				r, g, bl, a := srcImg.At(b.Min.X+x, b.Min.Y+y).RGBA()
				outImg.SetRGBA(x, y, color.RGBA{
					R: uint8(255 - r>>8),
					G: uint8(255 - g>>8),
					B: uint8(255 - bl>>8),
					A: uint8(a >> 8),
				})
			}
		}
		dst = outImg

	case "color_adjust":
		bright := floatCfg(cfg, "brightness", 1.0)
		contrast := floatCfg(cfg, "contrast", 1.0)
		sat := floatCfg(cfg, "saturation", 1.0)
		// Handle -100..100 slider conventions gracefully
		if bright > 5 || bright < 0 {
			bright = 1.0 + bright/100.0
		}
		if contrast > 5 || contrast < 0 {
			contrast = 1.0 + contrast/100.0
		}
		if sat > 5 || sat < 0 {
			sat = 1.0 + sat/100.0
		}
		outImg := image.NewRGBA(image.Rect(0, 0, w, h))
		for y := 0; y < h; y++ {
			for x := 0; x < w; x++ {
				r16, g16, b16, a16 := srcImg.At(b.Min.X+x, b.Min.Y+y).RGBA()
				rf := float64(r16>>8) / 255.0
				gf := float64(g16>>8) / 255.0
				bf := float64(b16>>8) / 255.0
				// Brightness & contrast
				rf = ((rf-0.5)*contrast + 0.5) * bright
				gf = ((gf-0.5)*contrast + 0.5) * bright
				bf = ((bf-0.5)*contrast + 0.5) * bright
				// Saturation
				luma := 0.299*rf + 0.587*gf + 0.114*bf
				rf = luma + (rf-luma)*sat
				gf = luma + (gf-luma)*sat
				bf = luma + (bf-luma)*sat
				outImg.SetRGBA(x, y, color.RGBA{
					R: clampU8(rf * 255),
					G: clampU8(gf * 255),
					B: clampU8(bf * 255),
					A: uint8(a16 >> 8),
				})
			}
		}
		dst = outImg

	case "blur":
		radius := int(floatCfg(cfg, "radius", 3))
		if radius < 1 {
			radius = 1
		}
		if radius > 12 {
			radius = 12
		}
		dst = boxBlurRGBA(srcImg, radius)

	case "layer_compose":
		outImg := image.NewRGBA(image.Rect(0, 0, w, h))
		xdraw.Copy(outImg, image.Point{}, srcImg, b, xdraw.Src, nil)
		if len(in.Images) > 1 {
			if raw2, _, err := store.ReadBytes(in.Images[1]); err == nil {
				if over, _, err := image.Decode(bytes.NewReader(raw2)); err == nil {
					xdraw.CatmullRom.Scale(outImg, outImg.Bounds(), over, over.Bounds(), xdraw.Over, nil)
				}
			}
		}
		dst = outImg
	}

	var buf bytes.Buffer
	if err := png.Encode(&buf, dst); err != nil {
		return nil, err
	}
	sf, err := store.SaveBytes(buf.Bytes(), "png", "image/png", nt+".png", "workflow")
	if err != nil {
		return nil, err
	}

	var assetID int64
	if db != nil {
		res, err := db.ExecContext(ctx,
			`INSERT INTO ai_assets (user_id, project_id, type, source, filename, mime_type, file_size, width, height, url)
			 VALUES (?, ?, 'image', 'ai_generated', ?, ?, ?, ?, ?, ?)`,
			userID, nullableID(projectID), sf.Filename, sf.MimeType, sf.FileSize, sf.Width, sf.Height, sf.URL,
		)
		if err == nil {
			assetID, _ = res.LastInsertId()
		}
	}

	return map[string]any{
		"asset_id":  pubid.Of(assetID),
		"url":       sf.URL,
		"image_url": sf.URL,
		"images":    []string{sf.URL},
		"width":     sf.Width,
		"height":    sf.Height,
		"type":      "image",
	}, nil
}

func rotateFlipRGBA(src image.Image, deg int, flipH, flipV bool) *image.RGBA {
	b := src.Bounds()
	w, h := b.Dx(), b.Dy()
	dstW, dstH := w, h
	if deg == 90 || deg == 270 {
		dstW, dstH = h, w
	}
	out := image.NewRGBA(image.Rect(0, 0, dstW, dstH))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			sx, sy := x, y
			if flipH {
				sx = w - 1 - sx
			}
			if flipV {
				sy = h - 1 - sy
			}
			var dx, dy int
			switch deg {
			case 90:
				dx, dy = h-1-sy, sx
			case 180:
				dx, dy = w-1-sx, h-1-sy
			case 270:
				dx, dy = sy, w-1-sx
			default:
				dx, dy = sx, sy
			}
			out.Set(dx, dy, src.At(b.Min.X+x, b.Min.Y+y))
		}
	}
	return out
}

func boxBlurRGBA(src image.Image, radius int) *image.RGBA {
	b := src.Bounds()
	w, h := b.Dx(), b.Dy()
	rgba := image.NewRGBA(image.Rect(0, 0, w, h))
	xdraw.Copy(rgba, image.Point{}, src, b, xdraw.Src, nil)
	tmp := image.NewRGBA(image.Rect(0, 0, w, h))
	out := image.NewRGBA(image.Rect(0, 0, w, h))

	// Horizontal pass
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			var sr, sg, sb, sa, cnt int
			for k := -radius; k <= radius; k++ {
				nx := x + k
				if nx < 0 {
					nx = 0
				} else if nx >= w {
					nx = w - 1
				}
				c := rgba.RGBAAt(nx, y)
				sr += int(c.R)
				sg += int(c.G)
				sb += int(c.B)
				sa += int(c.A)
				cnt++
			}
			tmp.SetRGBA(x, y, color.RGBA{uint8(sr / cnt), uint8(sg / cnt), uint8(sb / cnt), uint8(sa / cnt)})
		}
	}
	// Vertical pass
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			var sr, sg, sb, sa, cnt int
			for k := -radius; k <= radius; k++ {
				ny := y + k
				if ny < 0 {
					ny = 0
				} else if ny >= h {
					ny = h - 1
				}
				c := tmp.RGBAAt(x, ny)
				sr += int(c.R)
				sg += int(c.G)
				sb += int(c.B)
				sa += int(c.A)
				cnt++
			}
			out.SetRGBA(x, y, color.RGBA{uint8(sr / cnt), uint8(sg / cnt), uint8(sb / cnt), uint8(sa / cnt)})
		}
	}
	return out
}

func clampU8(v float64) uint8 {
	if v < 0 {
		return 0
	}
	if v > 255 {
		return 255
	}
	return uint8(math.Round(v))
}

func floatCfg(m map[string]any, key string, def float64) float64 {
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

func boolCfg(m map[string]any, key string, def bool) bool {
	if m == nil {
		return def
	}
	if b, ok := m[key].(bool); ok {
		return b
	}
	return def
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

func nullableID(id int64) any {
	if id <= 0 {
		return nil
	}
	return id
}

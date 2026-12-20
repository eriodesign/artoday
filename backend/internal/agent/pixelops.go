package agent

import (
	"context"
	"errors"
	"fmt"
	"image/color"
	"math"
	"strings"

	"creator-backend/internal/storage"
)

// Mask and composite nodes run locally and consume no model credits.
// Combine them with generation nodes to retain product pixels and expose each intermediate image on the board.

var pixelOpTitles = map[string]string{
	"key_mask":        "幕布转遮罩",
	"mask_adjust":     "遮罩调整",
	"mask_combine":    "遮罩运算",
	"place_on_screen": "放到幕布",
	"composite":       "遮罩合成",
	"shape_mask":      "区域遮罩",
	"stitch_images":   "拼接长图",
	"fit_canvas":      "白底主图",
	"slice_image":     "切图",
}

func isPixelOp(name string) bool {
	_, ok := pixelOpTitles[name]
	return ok
}

func (e *Engine) toolPixelOp(ctx context.Context, stream *AGUIStream, req *StreamRequest, userID int64, tcID, name string, args map[string]any) (map[string]any, error) {
	need := func(label string, keys ...string) (resolvedRef, error) {
		r, ok := e.sourceImage(req, args, keys...)
		if !ok {
			return r, fmt.Errorf("缺少输入：%s", label)
		}
		return r, nil
	}
	stream.ToolCallProgress(tcID, fmt.Sprintf("正在本地执行「%s」…", pixelOpTitles[name]), 40)
	if name == "slice_image" {
		src, err := need("要切的长图", "image")
		if err != nil {
			return nil, err
		}
		return e.toolSliceImage(ctx, req, userID, src, args)
	}

	var (
		sf          *storage.StoredFile
		op          = "mask"
		srcs        []resolvedRef
		summary     string
		transparent bool // Keep cutouts and transparent fills transparent on the board.
	)
	switch name {
	case "key_mask":
		src, err := need("纯色幕布图", "image")
		if err != nil {
			return nil, err
		}
		srcs = []resolvedRef{src}
		if strArg(args, "output") == "cutout" {
			cut, err := e.Storage.KeyToCutout(src.URL, 0, 0, false, "generated")
			if err != nil {
				return nil, err
			}
			sf, op, transparent = cut.File, "remove_bg", true
			break
		}
		a, W, H, err := e.Storage.KeyMask(src.URL)
		if err != nil {
			return nil, err
		}
		sf, err = e.Storage.SaveMask(a, W, H, "generated")
		if err != nil {
			return nil, err
		}
	case "mask_adjust":
		src, err := need("遮罩", "image", "mask")
		if err != nil {
			return nil, err
		}
		srcs = []resolvedRef{src}
		a, W, H, err := e.Storage.LoadMask(src.URL, 0, 0)
		if err != nil {
			return nil, err
		}
		grow := clampInt(intArg(args, "grow", 0), -300, 300)
		feather := clampInt(intArg(args, "feather", 0), 0, 200)
		threshold := floatArg(args, "threshold", 0) / 100
		a = storage.AdjustMask(a, W, H, grow, feather, threshold, boolArg(args, "invert", false))
		if sf, err = e.Storage.SaveMask(a, W, H, "generated"); err != nil {
			return nil, err
		}
	case "mask_combine":
		ra, err := need("遮罩 A", "mask_a")
		if err != nil {
			return nil, err
		}
		rb, err := need("遮罩 B", "mask_b")
		if err != nil {
			return nil, err
		}
		srcs = []resolvedRef{ra, rb}
		a, W, H, err := e.Storage.LoadMask(ra.URL, 0, 0)
		if err != nil {
			return nil, err
		}
		b, _, _, err := e.Storage.LoadMask(rb.URL, W, H)
		if err != nil {
			return nil, err
		}
		if sf, err = e.Storage.SaveMask(storage.CombineMasks(a, b, strArg(args, "mode")), W, H, "generated"); err != nil {
			return nil, err
		}
	case "shape_mask":
		src, err := need("图片（决定遮罩尺寸）", "image")
		if err != nil {
			return nil, err
		}
		srcs = []resolvedRef{src}
		_, W, H, err := e.Storage.LoadMask(src.URL, 0, 0)
		if err != nil {
			return nil, err
		}
		pct := func(k string, def float64) float64 { return math.Max(0, math.Min(100, floatArg(args, k, def))) / 100 }
		a := storage.ShapeMask(W, H, pct("left", 25), pct("top", 25), pct("width", 50), pct("height", 50), strArg(args, "shape") == "ellipse")
		a = storage.AdjustMask(a, W, H, 0, clampInt(intArg(args, "feather", 0), 0, 200), 0, boolArg(args, "invert", false))
		if sf, err = e.Storage.SaveMask(a, W, H, "generated"); err != nil {
			return nil, err
		}
	case "place_on_screen":
		img, err := need("原图", "image")
		if err != nil {
			return nil, err
		}
		mask, err := need("遮罩", "mask")
		if err != nil {
			return nil, err
		}
		srcs, op = []resolvedRef{img, mask}, "composite"
		if strArg(args, "color") == "transparent" {
			sf, err = e.Storage.ApplyMask(img.URL, mask.URL, "generated")
			transparent = true
		} else {
			sf, err = e.Storage.PlaceOnScreen(img.URL, mask.URL, storage.ScreenRGB(strArg(args, "color")), "generated")
		}
		if err != nil {
			return nil, err
		}
	case "composite":
		base, err := need("底图", "base")
		if err != nil {
			return nil, err
		}
		over, err := need("叠加图", "overlay")
		if err != nil {
			return nil, err
		}
		srcs, op = []resolvedRef{base, over}, "composite"
		maskURL := ""
		if m, ok := e.sourceImage(req, args, "mask"); ok {
			maskURL = m.URL
			srcs = append(srcs, m)
		}
		// Reject misaligned images before compositing to prevent a visible offset inside the mask.
		if minAlign := floatArg(args, "align_min", 0); minAlign > 0 {
			score, err := e.Storage.Alignment(base.URL, over.URL, maskURL)
			if err != nil {
				return nil, fmt.Errorf("对齐校验失败：%w", err)
			}
			if score < minAlign {
				return nil, fmt.Errorf("对齐度 %.2f 低于阈值 %.2f：底图和叠加图在遮罩区域对不上（生成结果改了构图或姿势），合成会错位。重新运行生成底图的步骤，或调低阈值", score, minAlign)
			}
			summary = fmt.Sprintf("对齐度 %.2f（阈值 %.2f）", score, minAlign)
		}
		// In check-only mode, return the original base after validating alignment, for example after relighting.
		if boolArg(args, "check_only", false) {
			img, err := e.Storage.LoadImage(base.URL)
			if err != nil {
				return nil, err
			}
			res := e.imageResult("composite", []persistedImage{{Local: base.URL, Remote: base.Remote, W: img.Rect.Dx(), H: img.Rect.Dy()}}, "", "", "local", nearestAspect(img.Rect.Dx(), img.Rect.Dy()), "", 0, refIDs(srcs))
			res["operation"], res["model_label"], res["summary"] = name, "本地处理", firstNonEmpty(summary, "未设置对齐阈值")
			return res, nil
		}
		opacity := floatArg(args, "opacity", 100) / 100
		if opacity <= 0 {
			return nil, errors.New("不透明度为 0，合成结果和底图一样")
		}
		if sf, err = e.Storage.Composite(base.URL, over.URL, maskURL, min(1, opacity), strArg(args, "size") == "overlay", "generated"); err != nil {
			return nil, err
		}
	case "stitch_images":
		list, err := e.orderedImageRefs(req, args["images"])
		if err != nil {
			return nil, err
		}
		if len(list) < 2 {
			return nil, errors.New("拼接至少需要 2 张图片")
		}
		if len(list) > 14 {
			return nil, errors.New("一次最多拼接 14 张图片")
		}
		srcs, op = list, "composite"
		horizontal := strArg(args, "direction") == "horizontal"
		sizeKey := "width"
		if horizontal {
			sizeKey = "height"
		}
		urls := make([]string, len(list))
		for i, r := range list {
			urls[i] = r.URL
		}
		var info storage.StitchInfo
		if sf, info, err = e.Storage.StitchImages(urls, storage.StitchOptions{
			Horizontal: horizontal,
			Size:       intArg(args, sizeKey, 0),
			Gap:        intArg(args, "gap", 0),
			Background: storage.ParseHexColor(strArg(args, "background"), color.NRGBA{255, 255, 255, 255}),
		}, "generated"); err != nil {
			return nil, err
		}
		transparent = strings.HasSuffix(sf.URL, ".png")
		summary = fmt.Sprintf("拼接 %d 张 · %d×%d", len(list), sf.Width, sf.Height)
		if info.Shrunk {
			summary += fmt.Sprintf("（超过长度上限，统一尺寸缩小到 %d px）", info.Size)
		}
	case "fit_canvas":
		src, err := need("商品图（建议先去背景）", "image")
		if err != nil {
			return nil, err
		}
		srcs, op = []resolvedRef{src}, "composite"
		// Accept a percentage such as 85 for fill.
		fill := floatArg(args, "fill", 0.85)
		if fill > 1 {
			fill /= 100
		}
		fill = math.Max(0.3, math.Min(1, fill))
		W := clampInt(intArg(args, "width", 2000), 200, 4000)
		H := clampInt(intArg(args, "height", 2000), 200, 4000)
		bg := storage.ParseHexColor(strArg(args, "background"), color.NRGBA{255, 255, 255, 255})
		var trimmed bool
		if sf, trimmed, err = e.Storage.FitCanvas(src.URL, storage.FitOptions{
			Width: W, Height: H, Fill: fill, Background: bg, Bottom: strArg(args, "align") == "bottom",
		}, "generated"); err != nil {
			return nil, err
		}
		transparent = bg.A < 255
		summary = fmt.Sprintf("%d×%d · 商品占 %d%%", W, H, int(math.Round(fill*100)))
		if !trimmed {
			summary += "；输入不是透明抠图，已按整张图缩放（先「去背景」才能得到纯色底主图）"
		}
	default:
		return nil, fmt.Errorf("未知工具：%s", name)
	}
	e.insertAsset(ctx, userID, req.ProjectID.Int64(), sf, 0)
	result := e.imageResult(op, []persistedImage{{Local: sf.URL, W: sf.Width, H: sf.Height}}, "", "", "local", nearestAspect(sf.Width, sf.Height), "", 0, refIDs(srcs))
	result["operation"] = name
	result["model_label"] = "本地处理"
	if transparent {
		result["transparent"] = true
	}
	if summary != "" {
		result["summary"] = summary
	}
	return result, nil
}

// orderedImageRefs resolves an ordered image list arg (duplicates kept, order
// matters for stitching). In the board chat an empty list falls back to the
// @-referenced images in order; canvas nodes pass their connections explicitly.
func (e *Engine) orderedImageRefs(req *StreamRequest, raw any) ([]resolvedRef, error) {
	items := stringList(raw)
	if s, ok := raw.(string); ok {
		items = stringList(strings.Split(s, ","))
	}
	var out []resolvedRef
	for i, it := range items {
		r, ok := e.resolveRefArg(req, it)
		if !ok {
			return nil, fmt.Errorf("第 %d 张图片找不到：%s", i+1, it)
		}
		out = append(out, r)
	}
	if len(out) == 0 && req.Surface == "board" && req.Source != "node" {
		for _, r := range req.plainImageRefs() {
			out = append(out, resolvedRef{URL: firstNonEmpty(r.URL, r.RemoteURL), Remote: r.RemoteURL, ID: r.ID})
		}
	}
	return out, nil
}

// toolSliceImage cuts one long image into ordered pieces (several outputs, so it
// does not go through the single-file tail of toolPixelOp).
func (e *Engine) toolSliceImage(ctx context.Context, req *StreamRequest, userID int64, src resolvedRef, args map[string]any) (map[string]any, error) {
	opt := storage.SliceOptions{
		Horizontal: strArg(args, "direction") == "horizontal",
		Mode:       strArg(args, "mode"),
		Count:      intArg(args, "count", 4),
		Size:       intArg(args, "height", 0),
		MinGap:     intArg(args, "min_gap", 12),
		MaxPieces:  intArg(args, "max_pieces", 14),
	}
	files, info, err := e.Storage.SliceImage(src.URL, opt, "generated")
	if err != nil {
		return nil, err
	}
	imgs := make([]persistedImage, len(files))
	for i, sf := range files {
		e.insertAsset(ctx, userID, req.ProjectID.Int64(), sf, 0)
		imgs[i] = persistedImage{Local: sf.URL, W: sf.Width, H: sf.Height}
	}
	result := e.imageResult("slice_image", imgs, "", "", "local", nearestAspect(imgs[0].W, imgs[0].H), "", 0, refIDs([]resolvedRef{src}))
	result["operation"] = "slice_image"
	result["model_label"] = "本地处理"
	result["mode"] = info.Mode
	if info.Transparent {
		result["transparent"] = true
	}
	summary := fmt.Sprintf("切成 %d 段", len(files))
	switch {
	case info.Mode == "grid2" || info.Mode == "grid3":
		summary = fmt.Sprintf("已按从左到右、从上到下拆出 %d 张图片", len(files))
	case info.Fallback:
		summary += "（没有识别到段落之间的分隔留白，已按等分切）"
	case info.Enlarged:
		summary += fmt.Sprintf("（按设定高度会超过段数上限，每段加长到 %d px）", info.Size)
	}
	result["summary"] = summary
	return result, nil
}

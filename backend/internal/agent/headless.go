package agent

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	"image/png"
	"strings"
	"time"
)

// Server jobs call tools directly and send progress to a callback without browser SSE.
// Use the same board surface and node source as the canvas so app runs honor the exact parameters.

// The offline simulator produces tinted source images. Never present them as
// completed market work through the canvas or a persisted flow.
var ErrAppEngineUnavailable = errors.New("应用需要真实模型，请联系管理员检查平台密钥。配置完成后请重新估价。")

func IsAppStep(args map[string]any) bool {
	return strArg(args, "market_app") != ""
}

// RunHeadless runs one tool without an HTTP stream. Errors come back already
// rendered for end users (vendor names scrubbed).
func (e *Engine) RunHeadless(ctx context.Context, userID int64, apiKey string, req *StreamRequest, tool string, args map[string]any, onProgress func(text string, percent int)) (map[string]any, error) {
	if req == nil {
		req = &StreamRequest{}
	}
	req.Surface = "board"
	req.Source = "node"
	if args == nil {
		args = map[string]any{}
	}
	if err := e.prepareRefs(ctx, userID, req); err != nil {
		return nil, err
	}
	stream := NewSinkStream(func(ev map[string]any) {
		if ev["type"] != "TOOL_CALL_PROGRESS" {
			return
		}
		text, _ := ev["statusText"].(string)
		pct, _ := ev["percent"].(int)
		if report := videoProgressFrom(ctx); report != nil {
			provider, _ := ev["providerPercent"].(bool)
			report(VideoProgress{Text: text, Percent: pct, Provider: provider})
		} else if onProgress != nil {
			onProgress(text, pct)
		}
	})
	defer stream.Close()
	res, err := e.safeExecute(ctx, stream, req, userID, apiKey, fmt.Sprintf("hl_%d", time.Now().UnixNano()), tool, args)
	if err != nil {
		return nil, errors.New(e.errText(err))
	}
	return res, nil
}

// ResolveKey returns the engine API key for a user ("" with AI_PROVIDER=mock = demo mode).
func (e *Engine) ResolveKey(ctx context.Context, userID int64) string {
	if e == nil || e.Executor == nil {
		return ""
	}
	return e.Executor.ResolveRustAIKey(ctx, userID)
}

// IsMock reports whether calls with this key run in demo mode.
func (e *Engine) IsMock(apiKey string) bool { return e.isMock(apiKey) }

// saveMockEdit is the demo-mode edit: derived from the source image so pixel
// chains (key_mask → place_on_screen → composite) still work without a key.
// "Keep ONLY … #00FF00" → a centre ellipse of the source on green; a green-screen
// source → green areas repainted; anything else → a warm tint.
func (e *Engine) saveMockEdit(ctx context.Context, userID, projectID int64, srcURL, prompt string) persistedImage {
	img, err := e.Storage.LoadImage(srcURL)
	if err != nil {
		return persistedImage{}
	}
	W, H := img.Rect.Dx(), img.Rect.Dy()
	out := image.NewNRGBA(img.Rect)
	keepOnly := strings.Contains(prompt, "#00FF00") && strings.Contains(strings.ToLower(prompt), "keep only")
	for y := 0; y < H; y++ {
		for x := 0; x < W; x++ {
			i := img.PixOffset(x, y)
			r, g, b := float64(img.Pix[i]), float64(img.Pix[i+1]), float64(img.Pix[i+2])
			switch {
			case keepOnly:
				dx, dy := (float64(x)-float64(W)/2)/(float64(W)*0.3), (float64(y)-float64(H)*0.4)/(float64(H)*0.3)
				if dx*dx+dy*dy > 1 {
					r, g, b = 0, 255, 0
				}
			case g > 200 && r < 60 && b < 60:
				r, g, b = 120+float64(x%40), 80+float64(y%30), 60
			default:
				r, b = min(255, r*1.06+8), b*0.94
			}
			out.Pix[i], out.Pix[i+1], out.Pix[i+2], out.Pix[i+3] = uint8(r), uint8(g), uint8(b), 255
		}
	}
	var buf bytes.Buffer
	if png.Encode(&buf, out) != nil {
		return persistedImage{}
	}
	sf, err := e.Storage.SaveBytes(buf.Bytes(), "png", "image/png", "demo_edit.png", "generated")
	if err != nil {
		return persistedImage{}
	}
	e.insertAsset(ctx, userID, projectID, sf, 0)
	return persistedImage{Local: sf.URL, W: sf.Width, H: sf.Height}
}

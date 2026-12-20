package agent

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"creator-backend/internal/config"
	"creator-backend/internal/rustai"
	"creator-backend/internal/storage"
)

// Replay the first provider response. A second call would debit the same node
// twice even if the second image happened to be a better fit.
func replayMarketFrame(t *testing.T, raw []byte, target image.Point, bleed bool, charge float64) ([]byte, error) {
	t.Helper()
	var calls atomic.Int32
	model := "nano-banana-3"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/models":
			json.NewEncoder(w).Encode(map[string]any{"data": []any{map[string]any{"id": model, "modality": "image"}}})
		case "/v1/images/generations":
			calls.Add(1)
			json.NewEncoder(w).Encode(map[string]any{
				"data":     []any{map[string]string{"b64_json": base64.StdEncoding.EncodeToString(raw)}},
				"cost_usd": charge,
			})
		default:
			t.Errorf("unexpected request %s", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	e := &Engine{Storage: storage.New(t.TempDir(), 0), Cfg: &config.Config{AIProvider: "ifashop_rust_ai"}, RustAI: rustai.NewClient(srv.URL, "test")}
	req := rustai.ImageRequest{Model: model, AspectRatio: ratioLabel(target), Prompt: "test", ReferenceImages: []string{"https://example.org/test.png"}}
	frame := storage.EditFrame{Output: target, KeepLayout: true, Bleed: bleed}
	got, _, cost, err := e.generateFramedEdit(context.Background(), 1, 0, "test", req, nil, nil, frame, true)
	if calls.Load() != 1 || cost != charge {
		t.Fatalf("requested %d times, billed %v (want %.3f), err=%v", calls.Load(), cost, charge, err)
	}
	if err != nil {
		return nil, err
	}
	if len(got) != 1 {
		t.Fatal("missing output")
	}
	result, w, h, _ := e.Storage.InspectEdit(got[0].Local)
	if w*h == 0 || w*target.Y != h*target.X || w != got[0].W || h != got[0].H {
		t.Fatalf("delivered %dx%d for %v", w, h, target)
	}
	return result, nil
}

func TestMarketBannerFrameOnePaidRequest(t *testing.T) {
	for _, tc := range []struct {
		name               string
		size               image.Point
		bleed, ignored, ok bool
	}{
		{"native poster", image.Pt(384, 216), false, false, true},
		{"native free margins", image.Pt(384, 256), true, false, true},
		{"no free margins", image.Pt(384, 256), false, false, false},
		{"unrelated square", image.Pt(384, 384), true, false, false},
		{"wrong orientation", image.Pt(216, 384), true, false, false},
		{"source dropped", image.Pt(384, 256), true, true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			src := image.NewNRGBA(image.Rectangle{Max: tc.size})
			for y := range tc.size.Y {
				for x := range tc.size.X {
					src.SetNRGBA(x, y, color.NRGBA{R: byte(x), G: byte(y), B: 88, A: 255})
				}
			}
			var data bytes.Buffer
			if err := png.Encode(&data, src); err != nil {
				t.Fatal(err)
			}
			if tc.ignored {
				data.WriteString("c2pa Created by Google Generative AI")
			}
			out, err := replayMarketFrame(t, data.Bytes(), image.Pt(16, 9), tc.bleed, 0.015)
			if !tc.ok {
				if err == nil || !strings.Contains(err.Error(), "已停止自动重试") || len(out) != 0 {
					t.Fatalf("unexpected result %v", err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			cfg, err := png.DecodeConfig(bytes.NewReader(out))
			if err != nil || cfg.Width != 384 || cfg.Height != 216 {
				t.Fatalf("expected 384x216, got %v %v", cfg, err)
			}
		})
	}
}

func TestMarketLayoutReferenceRoles(t *testing.T) {
	for _, tc := range []struct {
		app, role string
		refs      []string
		want      int
	}{
		{"product_poster", "reference", []string{"primary", "primary", "reference", "reference"}, 2},
		{"product_poster", "", []string{"primary", "reference"}, -1},
		{"sku", "anchor", []string{"anchor", "variant"}, 0},
		{"sku", "aux", []string{"aux", "primary"}, 0},
		{"clone_detail", "", []string{"aux", "primary"}, 0},
	} {
		index, err := marketLayoutSource(tc.app, tc.role, tc.refs, len(tc.refs))
		if err != nil || index != tc.want {
			t.Fatalf("%v: %d %v", tc, index, err)
		}
		binding, err := marketBindingWithLayout(tc.app, tc.refs, len(tc.refs), index)
		if err != nil {
			t.Fatal(err)
		}
		if tc.role == "reference" && (!strings.Contains(binding, "图3：唯一版式底稿") || !strings.Contains(binding, "图4：仅补充色彩") || strings.Count(binding, "唯一版式底稿") != 1) {
			t.Fatal(binding)
		}
	}
	for _, tc := range []struct {
		app, role string
		refs      []string
	}{
		{"sku", "reference", []string{"primary", "reference"}},
		{"sku", "anchor", []string{"primary", "aux"}},
		{"product_poster", "reference", []string{"reference"}},
		{"product_poster", "primary", []string{"primary", "reference"}},
	} {
		if _, err := marketLayoutSource(tc.app, tc.role, tc.refs, len(tc.refs)); err == nil {
			t.Fatalf("accepted %v", tc)
		}
	}
}

func TestMarketOverlayBoundariesAndApprovedCopy(t *testing.T) {
	plan := "【第1屏】\n场景层：午后\n**VISIBLE_TEXT_OVERLAY**：\nFirst line\nSecond line\n内容层：商品居中\n" +
		"【第2屏】\n文案层：主标题：无糖；副标题：无；标签：无。\n场景层：山间\nVISIBLE_TEXT_OVERLAY：过期标题\n过期价格\n" +
		"【第3屏】\n文案层：主标题：无；副标题：无文字。\n场景层：海边\nVISIBLE_TEXT_OVERLAY：过期标题\n"
	for i, text := range []string{"First line\nSecond line", "主标题：无糖", "本屏无文字，不添加"} {
		prompt := MarketPrompt(plan+"\n"+renderRequirements+"\n字体要求紧凑", i+1)
		if prompt == "" || MarketPrompt(prompt, i+1) != prompt {
			t.Fatalf("lost screen on second pass: %s", prompt)
		}
		render, err := renderMarketScreen("商品", prompt, "")
		if err != nil || !strings.Contains(render, text) || !strings.Contains(render, "字体要求紧凑") || strings.Contains(render, "过期") || strings.Contains(render, "VISIBLE_TEXT_OVERLAY") {
			t.Fatalf("screen %d: %s %v", i+1, render, err)
		}
		if i == 0 && !strings.Contains(render, "商品居中") {
			t.Fatal("lost scene after overlay")
		}
		approved := prompt + "\n" + confirmedCopy + "\n限定版\n¥29.90\n完整文案清单：不要印出"
		render, err = renderMarketScreen("商品", approved, "")
		if err != nil || !strings.Contains(render, "限定版\n¥29.90") || strings.Contains(render, text) || strings.Contains(render, "不要印出") || strings.Contains(render, "过期") {
			t.Fatalf("old copy survived: %s %v", render, err)
		}
	}
}

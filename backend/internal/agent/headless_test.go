package agent

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/png"
	"testing"

	"creator-backend/internal/config"
	"creator-backend/internal/rustai"
	"creator-backend/internal/storage"
)

func mockEngine(t *testing.T) *Engine {
	t.Helper()
	return &Engine{
		Cfg:     &config.Config{AIProvider: "mock"},
		Storage: storage.New(t.TempDir(), 20<<20),
		RustAI:  rustai.NewClient("", ""),
	}
}

// Exercise product isolation, masking, placement, inpainting and compositing without a browser or paid calls.
func TestRunHeadlessPixelLockChainInDemoMode(t *testing.T) {
	e := mockEngine(t)
	ctx := context.Background()
	photo := image.NewNRGBA(image.Rect(0, 0, 120, 160))
	for y := 0; y < 160; y++ {
		for x := 0; x < 120; x++ {
			photo.SetNRGBA(x, y, color.NRGBA{R: uint8(40 + x), G: uint8(30 + y/2), B: 90, A: 255})
		}
	}
	var buf bytes.Buffer
	_ = png.Encode(&buf, photo)
	sf, err := e.Storage.SaveBytes(buf.Bytes(), "png", "image/png", "photo.png", "uploads")
	if err != nil {
		t.Fatal(err)
	}
	ref := func(id, url string) Reference {
		return Reference{ID: id, Kind: "image", URL: url, Width: 120, Height: 160}
	}
	run := func(tool string, args map[string]any, refs ...Reference) map[string]any {
		t.Helper()
		var progress []string
		res, err := e.RunHeadless(ctx, 1, "", &StreamRequest{References: refs}, tool, args, func(s string, _ int) { progress = append(progress, s) })
		if err != nil {
			t.Fatalf("%s: %v", tool, err)
		}
		if len(progress) == 0 {
			t.Fatalf("%s: no progress reported", tool)
		}
		return res
	}
	url := func(res map[string]any) string { return res["url"].(string) }

	keep := run("edit_image", map[string]any{"image": "p", "mode": "edit", "raw": true, "instruction": "Keep ONLY the hair. Replace everything else with flat pure green #00FF00."}, ref("p", sf.URL))
	mask := run("key_mask", map[string]any{"image": "k"}, ref("k", url(keep)))
	screen := run("place_on_screen", map[string]any{"image": "p", "mask": "m", "color": "green"}, ref("p", sf.URL), ref("m", url(mask)))
	fill := run("edit_image", map[string]any{"image": "s", "mode": "edit", "raw": true, "instruction": "Repaint ALL the green areas."}, ref("s", url(screen)), ref("p", sf.URL))
	comp := run("composite", map[string]any{"base": "f", "overlay": "p", "mask": "m", "size": "overlay", "align_min": 0.5}, ref("f", url(fill)), ref("p", sf.URL), ref("m", url(mask)))

	out, err := e.Storage.LoadImage(url(comp))
	if err != nil {
		t.Fatal(err)
	}
	if out.Rect.Dx() != 120 || out.Rect.Dy() != 160 {
		t.Fatalf("composite size %v", out.Rect)
	}
	// The locked center of the ellipse must retain its original pixels.
	c := out.NRGBAAt(60, 64)
	if o := photo.NRGBAAt(60, 64); c != o {
		t.Fatalf("locked centre should be the original pixel: %v vs %v", c, o)
	}
}

func TestRunHeadlessRefusesUnknownTalent(t *testing.T) {
	e := mockEngine(t)
	_, err := e.RunHeadless(context.Background(), 1, "", &StreamRequest{References: []Reference{{ID: "t", Kind: "image", URL: "/storage/x.png", TalentID: 9}}}, "key_mask", map[string]any{"image": "t"}, nil)
	if err == nil {
		t.Fatal("a talent reference without a usable talent must be refused")
	}
}

func TestMarketCanvasCannotRenderTintAsRetouch(t *testing.T) {
	e := mockEngine(t)
	stream := NewSinkStream(func(map[string]any) {})
	defer stream.Close()
	result, err := e.runToolCard(context.Background(), stream, &StreamRequest{Surface: "board", Source: "node"}, 1, "", "test", "edit_image", map[string]any{"market_app": "product_retouch", "mode": "edit"}, nil)
	if err != ErrAppEngineUnavailable || result != nil {
		t.Fatalf("expected missing key error, got %v %v", result, err)
	}
}

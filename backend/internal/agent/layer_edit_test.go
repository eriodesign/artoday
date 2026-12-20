package agent

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"creator-backend/internal/rustai"
)

func TestSplitPromptsPreserveUnselectedDetails(t *testing.T) {
	analysis := &layerAnalysis{Subject: "orange tin on the left"}
	plate, cut := splitPrompts(analysis, "green")
	for _, text := range []string{plate, cut} {
		if !strings.Contains(text, analysis.Subject) || !strings.Contains(text, "lettering") {
			t.Fatal(text)
		}
	}
	if strings.Contains(plate, "No text") || !strings.Contains(plate, "captions") || !strings.Contains(cut, "#00FF00") {
		t.Fatalf("lost subject or captions: %s / %s", plate, cut)
	}
	analysis.Subject = ""
	analysis.Texts = []TextItem{{Text: "夏日 20%", Box: [4]float64{.1, .2, .5, .3}}}
	plate, _ = splitPrompts(analysis, "blue")
	if strings.Contains(plate, "only this object") || !strings.Contains(plate, "夏日 20%") || !strings.Contains(plate, "0.1 0.2 0.5 0.3") {
		t.Fatal(plate)
	}
}

// The HTTP server replaces only the provider. Reference resolution, both edit
// requests, keying, cropping and reconstruction of layer coordinates are real.
func TestLayerSplitGateway(t *testing.T) {
	e := mockEngine(t)
	sample := func(c color.RGBA, subject bool) []byte {
		img := image.NewRGBA(image.Rect(0, 0, 256, 256))
		draw.Draw(img, img.Bounds(), image.NewUniform(c), image.Point{}, draw.Src)
		if subject {
			draw.Draw(img, image.Rect(32, 64, 96, 192), image.NewUniform(color.RGBA{220, 70, 28, 255}), image.Point{}, draw.Src)
		}
		var buf bytes.Buffer
		if err := png.Encode(&buf, img); err != nil {
			t.Fatal(err)
		}
		return buf.Bytes()
	}
	white := color.RGBA{245, 245, 245, 255}
	src, err := e.Storage.SaveBytes(sample(white, true), "png", "image/png", "test.png", "uploads")
	if err != nil {
		t.Fatal(err)
	}
	plate := sample(white, false)
	green := sample(color.RGBA{0, 255, 0, 255}, true)
	blue := sample(color.RGBA{0, 0, 255, 255}, true)
	var edits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/chat/completions":
			var req rustai.ChatRequest
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				t.Error(err)
				return
			}
			prompt := mustJSON(req.Messages)
			answer := `{"subject":"left tin","subject_box":[125,250,375,750],"texts":[{"text":"A-1","box":[100,50,800,110]}]}`
			if strings.Contains(prompt, "absent cup") {
				answer = `{"subject":""}`
			} else if !strings.Contains(prompt, "orange tin") {
				t.Error("target not sent to analysis")
			}
			json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"message": map[string]string{"role": "assistant", "content": answer}}}})
		case "/v1/images/generations":
			edits.Add(1)
			var req rustai.ImageRequest
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				t.Error(err)
				return
			}
			if len(req.ReferenceImages) != 1 || !strings.Contains(req.Prompt, "left tin") || !strings.Contains(req.Prompt, "[0.125 0.25 0.375 0.75]") {
				t.Errorf("missing source or position: %s", req.Prompt)
			}
			data := plate
			if strings.Contains(req.Prompt, "#00FF00") {
				data = green
			} else if strings.Contains(req.Prompt, "#0000FF") {
				data = blue
			}
			json.NewEncoder(w).Encode(map[string]any{"data": []any{map[string]string{"b64_json": base64.StdEncoding.EncodeToString(data)}}})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	e.RustAI = rustai.NewClient(srv.URL, "test")
	req := &StreamRequest{References: []Reference{{ID: "tin", Kind: "image", URL: src.URL, Width: 256, Height: 256}}}
	run := func(target string) (map[string]any, error) {
		return e.toolSplitLayers(context.Background(), NewSinkStream(func(map[string]any) {}), req, 1, "test", "call", map[string]any{"image": "tin", "target": target, "model": "nano-banana-3"})
	}
	if _, err := run("absent cup"); err == nil || edits.Load() != 0 {
		t.Fatalf("absent target should stop before edits: %v", err)
	}
	result, err := run("orange tin")
	if err != nil {
		t.Fatal(err)
	}
	layers := result["layers"].([]map[string]any)
	if edits.Load() != 2 || len(layers) != 3 || layers[0]["role"] != "background" || layers[1]["role"] != "subject" || layers[2]["text"] != "A-1" || result["source_id"] != "tin" {
		t.Fatalf("unexpected split: %+v", result)
	}
	box := layers[1]["box"].([]float64)
	if box[0] < .1 || box[2] > .41 || box[1] < .22 || box[3] > .78 {
		t.Fatalf("incorrect subject bounds: %v", box)
	}
}

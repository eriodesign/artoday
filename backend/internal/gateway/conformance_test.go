package gateway_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"strings"
	"testing"
	"time"

	"creator-backend/internal/gateway"
	"creator-backend/internal/gateway/catalog"
	"creator-backend/internal/gateway/provider"
	"creator-backend/internal/gateway/providers/mock"
	"creator-backend/internal/rustai"
)

// newMockGateway serves the built-in registry with the mock provider and
// returns the production client wired to it in-process.
func newMockGateway(t *testing.T, keys ...string) (*gateway.Gateway, *rustai.Client) {
	t.Helper()
	file, err := catalog.Load("")
	if err != nil {
		t.Fatal(err)
	}
	reg := catalog.NewRegistry(file.Models, func(p string) bool { return p == "mock" }, nil)
	g := gateway.New(gateway.Options{
		Registry:  reg,
		Providers: map[string]provider.Provider{"mock": mock.New()},
		Files:     gateway.DirFiles{Dir: t.TempDir(), BaseURL: gateway.InprocBaseURL},
		FileRoute: gateway.DirFiles{Dir: t.TempDir()},
		Keys:      keys,
		PollEvery: 10 * time.Millisecond,
		Logf:      t.Logf,
	})
	t.Cleanup(g.Close)
	key := "test-key"
	if len(keys) > 0 {
		key = keys[0]
	}
	c := rustai.NewClient(gateway.InprocBaseURL, key)
	c.HTTP.Transport = gateway.Transport(g)
	return g, c
}

func TestCatalog(t *testing.T) {
	_, c := newMockGateway(t)
	models, err := c.ListModels(context.Background(), "", true)
	if err != nil {
		t.Fatal(err)
	}
	byCode := map[string]rustai.ModelInfo{}
	for _, m := range models {
		byCode[m.Code] = m
	}
	img, ok := byCode["mock-image"]
	if !ok || img.Modality != "image" || !img.IsDefault || img.MaxRefs != 14 {
		t.Fatalf("mock-image = %+v", img)
	}
	if img.EstimatedUSD <= 0 {
		t.Fatalf("image models need a price for estimates: %+v", img)
	}
	agent := byCode["mock-agent"]
	if agent.Modality != "text" || !agent.IsDefault {
		t.Fatalf("mock-agent = %+v", agent)
	}
	if v := byCode["mock-video"]; v.Modality != "video" || !v.IsDefault {
		t.Fatalf("mock-video = %+v", v)
	}
	public, err := c.PublicModels(context.Background())
	if err != nil || len(public) != len(models) {
		t.Fatalf("public catalog: %d models, %v", len(public), err)
	}
}

func TestChatSyncAndStream(t *testing.T) {
	_, c := newMockGateway(t)
	ctx := context.Background()
	res, err := c.ChatCompletion(ctx, "", rustai.ChatRequest{Model: "auto", Messages: []rustai.ChatMessage{{Role: "user", Content: "写一句口号"}}}, nil)
	if err != nil || !strings.Contains(res.Text, "演示模式") || res.CostUSD <= 0 {
		t.Fatalf("sync chat: %+v %v", res, err)
	}
	var streamed strings.Builder
	res, err = c.ChatCompletion(ctx, "", rustai.ChatRequest{Model: "mock-agent", Messages: []rustai.ChatMessage{{Role: "user", Content: "写一句口号"}}}, func(s string) { streamed.WriteString(s) })
	if err != nil || streamed.String() != res.Text || res.Text == "" || res.CostUSD <= 0 {
		t.Fatalf("stream chat: %q / %+v %v", streamed.String(), res, err)
	}
}

func TestChatToolsPlanAndFinish(t *testing.T) {
	_, c := newMockGateway(t)
	tools := []map[string]any{
		{"type": "function", "function": map[string]any{"name": "generate_image", "parameters": map[string]any{"type": "object"}}},
		{"type": "function", "function": map[string]any{"name": "update_plan", "parameters": map[string]any{"type": "object"}}},
	}
	var deltas int
	res, err := c.ChatCompletionStream(context.Background(), "", rustai.ChatRequest{
		Model:    "argolink-text-claude-sonnet-55", // unknown codes fall back to the agent role
		Tools:    tools,
		Messages: []rustai.ChatMessage{{Role: "user", Content: "做一张夏日海报"}},
	}, rustai.ChatStreamCallbacks{OnToolCallDelta: func(int, string, string, string) { deltas++ }})
	if err != nil {
		t.Fatal(err)
	}
	if len(res.ToolCalls) != 2 || res.ToolCalls[0].Function.Name != "update_plan" || res.ToolCalls[1].Function.Name != "generate_image" || deltas != 2 {
		t.Fatalf("tool calls = %+v (deltas %d)", res.ToolCalls, deltas)
	}
	if !strings.Contains(res.ToolCalls[1].Function.Arguments, "夏日海报") {
		t.Fatalf("arguments = %s", res.ToolCalls[1].Function.Arguments)
	}
	history := []rustai.ChatMessage{
		{Role: "user", Content: "做一张夏日海报"},
		{Role: "assistant", ToolCalls: res.ToolCalls},
		{Role: "tool", ToolCallID: res.ToolCalls[1].ID, Content: `{"ok":true}`},
	}
	res, err = c.ChatCompletion(context.Background(), "", rustai.ChatRequest{Tools: tools, Messages: history}, nil)
	if err != nil || len(res.ToolCalls) != 1 || res.ToolCalls[0].Function.Name != "update_plan" || !strings.Contains(res.ToolCalls[0].Function.Arguments, `"done"`) {
		t.Fatalf("the plan should be closed after the tools return: %+v %v", res, err)
	}
	history = append(history,
		rustai.ChatMessage{Role: "assistant", ToolCalls: res.ToolCalls},
		rustai.ChatMessage{Role: "tool", ToolCallID: res.ToolCalls[0].ID, Content: `{"ok":true}`})
	res, err = c.ChatCompletion(context.Background(), "", rustai.ChatRequest{Tools: tools, Messages: history}, nil)
	if err != nil || len(res.ToolCalls) != 0 || res.Text == "" {
		t.Fatalf("after the plan is closed: %+v %v", res, err)
	}
}

func TestPlannerPrompts(t *testing.T) {
	_, c := newMockGateway(t)
	res, err := c.ChatCompletion(context.Background(), "", rustai.ChatRequest{Messages: []rustai.ChatMessage{
		{Role: "system", Content: "You are an e-commerce art director."},
		{Role: "user", Content: "屏数：3"},
	}}, nil)
	if err != nil || strings.Count(res.Text, `"headline"`) != 3 {
		t.Fatalf("detail page plan: %s %v", res.Text, err)
	}
}

func decodePNG(t *testing.T, b64 string) image.Image {
	t.Helper()
	raw, err := base64.StdEncoding.DecodeString(b64)
	if err != nil {
		t.Fatal(err)
	}
	img, err := png.Decode(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	return img
}

func TestImageGenerateAndEdit(t *testing.T) {
	_, c := newMockGateway(t)
	ctx := context.Background()
	res, err := c.GenerateImage(ctx, "", rustai.ImageRequest{Model: "image/default", Prompt: "a poster", AspectRatio: "3:4", Resolution: "2K"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(res.B64s) != 1 || res.CostUSD != 0.03 || res.Model != "mock-image" {
		t.Fatalf("generate: %d images, cost %v, model %q", len(res.B64s), res.CostUSD, res.Model)
	}
	if b := decodePNG(t, res.B64s[0]).Bounds(); b.Dx() != 768 || b.Dy() != 1024 {
		t.Fatalf("3:4 image is %v", b)
	}

	src := image.NewRGBA(image.Rect(0, 0, 40, 40))
	for i := range src.Pix {
		src.Pix[i] = 200
	}
	var buf bytes.Buffer
	_ = png.Encode(&buf, src)
	ref := "data:image/png;base64," + base64.StdEncoding.EncodeToString(buf.Bytes())
	res, err = c.GenerateImage(ctx, "", rustai.ImageRequest{
		Prompt: "Keep ONLY the wig and replace everything else with a flat #00FF00 chroma-key backdrop", ReferenceImages: []string{ref}, AspectRatio: "1:1",
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	out := decodePNG(t, res.B64s[0])
	corner := color.RGBAModel.Convert(out.At(2, 2)).(color.RGBA)
	center := color.RGBAModel.Convert(out.At(512, 512)).(color.RGBA)
	if corner != (color.RGBA{0, 255, 0, 255}) || center.R < 190 || center.G > 210 {
		t.Fatalf("cutout: corner %v center %v", corner, center)
	}
}

func TestImageBudget(t *testing.T) {
	_, c := newMockGateway(t)
	_, err := c.GenerateImage(context.Background(), "", rustai.ImageRequest{Prompt: "x", Resolution: "4k", MaxCostMicro: 10000}, nil)
	var ge *rustai.GatewayError
	if !errors.As(err, &ge) || ge.Status != http.StatusPaymentRequired || ge.Code != "max_cost_exceeded" {
		t.Fatalf("over budget: %v", err)
	}
}

func TestVideoJob(t *testing.T) {
	if testing.Short() {
		t.Skip("polls a job")
	}
	_, c := newMockGateway(t)
	res, err := c.GenerateVideo(context.Background(), "", rustai.VideoRequest{Prompt: "slow push in", AspectRatio: "9:16", Duration: 5, Resolution: "720p"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(res.URL, gateway.InprocBaseURL+"/v1/files/") || !strings.HasSuffix(res.URL, ".mp4") || res.CostUSD != 0.5 || res.JobID == "" {
		t.Fatalf("video: %+v", res)
	}
}

func TestAuthAndErrors(t *testing.T) {
	g, _ := newMockGateway(t, "secret")
	bad := rustai.NewClient(gateway.InprocBaseURL, "wrong")
	bad.HTTP.Transport = gateway.Transport(g)
	_, err := bad.ChatCompletion(context.Background(), "", rustai.ChatRequest{Messages: []rustai.ChatMessage{{Role: "user", Content: "hi"}}}, nil)
	var ge *rustai.GatewayError
	if !errors.As(err, &ge) || ge.Status != http.StatusUnauthorized {
		t.Fatalf("wrong key: %v", err)
	}
	if _, err := bad.Health(context.Background()); err != nil {
		t.Fatalf("health must not need a key: %v", err)
	}
	if public, err := bad.PublicModels(context.Background()); err != nil || len(public) == 0 {
		t.Fatalf("public catalog must not need a key: %v", err)
	}
}

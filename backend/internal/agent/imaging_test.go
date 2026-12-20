package agent

import (
	"creator-backend/internal/rustai"
	"strings"
	"testing"
	"time"
)

func TestClampAspect(t *testing.T) {
	cases := []struct{ aspect, key, want string }{
		{"4:5", "argolink-image-nano-banana-3 nano-banana-3", "4:5"},
		{"1:8", "argolink-image-nano-banana-3 nano-banana-3", "1:8"},
		{"4:5", "argolink-image-seedream-55 seedream-5.5", "3:4"},
		{"8:1", "argolink-image-gpt26-sunburst gpt-image-2.6-sunburst", "21:9"},
		{"16:9", "argolink-image-seedream-55 seedream-5.5", "16:9"},
	}
	for _, c := range cases {
		if got := clampAspect(c.aspect, c.key); got != c.want {
			t.Errorf("clampAspect(%s, %s) = %s, want %s", c.aspect, c.key, got, c.want)
		}
	}
}

func TestClampImageResolution(t *testing.T) {
	if got := clampImageResolution("2K", "nano-banana-2-lite"); got != "1K" {
		t.Errorf("lite should clamp to 1K, got %s", got)
	}
	if got := clampImageResolution("8K", "wavespeed-image-nano-banana-3 google/nano-banana-3/edit"); got != "8K" {
		t.Errorf("wavespeed nb3 keeps 8K, got %s", got)
	}
	if got := clampImageResolution("8K", "argolink-image-nano-banana-3 nano-banana-3"); got != "4K" {
		t.Errorf("argolink nb3 tops at 4K, got %s", got)
	}
}

func TestCameraPrompt(t *testing.T) {
	p := cameraPrompt(map[string]any{"camera_angle": "high", "lighting": "golden"}, "")
	if !strings.Contains(p, "high-angle") || !strings.Contains(p, "golden-hour") {
		t.Fatalf("presets missing: %s", p)
	}
	p = cameraPrompt(map[string]any{}, "make it moody")
	if strings.Contains(p, "changing only the .") || !strings.HasSuffix(p, "make it moody") {
		t.Fatalf("instruction-only prompt malformed: %s", p)
	}
}

func TestRetextPrompt(t *testing.T) {
	p, err := retextPrompt(map[string]any{"text_edits": []any{
		map[string]any{"from": "夏日限定", "to": "秋季限定"},
		map[string]any{"from": "NEW", "to": ""},
		map[string]any{"from": "same", "to": "same"},
	}}, "")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(p, `Replace the text "夏日限定" with "秋季限定"`) || !strings.Contains(p, `Remove the text "NEW"`) || strings.Contains(p, `"same"`) {
		t.Fatalf("unexpected prompt: %s", p)
	}
	if _, err := retextPrompt(map[string]any{}, ""); err == nil {
		t.Fatal("empty retext should error")
	}
}

func TestModelSwapIntent(t *testing.T) {
	yes := []string{"@图1 換一個黑人模特", "换成亚洲模特，头发不变", "帮我换个人", "替换模特为男性"}
	no := []string{"把图1的头发换成图2的", "换背景为海边", "生成一个模特穿搭图"}
	for _, s := range yes {
		if !modelSwapIntent(s) {
			t.Errorf("should detect swap: %s", s)
		}
	}
	for _, s := range no {
		if modelSwapIntent(s) {
			t.Errorf("should not detect swap: %s", s)
		}
	}
	if inferKeep("换模特，假发不变") != "hair" || inferKeep("换模特，衣服保持") != "outfit" || inferKeep("换一个黑人模特") != "hair_outfit" {
		t.Error("inferKeep")
	}
}

func TestLiveEditLinesSkipsCoolingLines(t *testing.T) {
	models := []rustai.ModelInfo{
		{Code: "edit-a", Modality: "image", Roles: []string{"edit"}},
		{Code: "plain", Modality: "image"},
		{Code: "edit-b", Modality: "image", Roles: []string{"image_default", "edit"}},
	}
	if got := editLines(models); len(got) != 2 || got[0] != "edit-a" || got[1] != "edit-b" {
		t.Fatalf("edit lines follow the catalog's edit role: %v", got)
	}
	defer lineCooldown.Delete("edit-a")
	lineCooldown.Store("edit-a", time.Now().Add(time.Minute))
	if got := liveEditLines(models); len(got) != 1 || got[0] != "edit-b" {
		t.Fatalf("cooling line should be skipped: %v", got)
	}
	lineCooldown.Store("edit-a", time.Now().Add(-time.Second))
	if got := liveEditLines(models); got[0] != "edit-a" {
		t.Fatalf("expired cooldown should restore the line: %v", got)
	}
}

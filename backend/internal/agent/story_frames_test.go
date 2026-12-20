package agent

import (
	"strings"
	"testing"
)

func TestStoryReferencePurpose(t *testing.T) {
	text, err := marketBinding("story_frames", []string{"scene", "primary"}, 2)
	if err != nil || !strings.Contains(text, "图1：只采用场景") || !strings.Contains(text, "图2：唯一道具") || strings.Contains(text, "唯一角色") {
		t.Fatal(text, err)
	}
	for _, roles := range [][]string{{"model", "model"}, {"aux"}, {"unknown"}} {
		if _, err := marketBinding("story_frames", roles, len(roles)); err == nil {
			t.Fatal("bad roles", roles)
		}
	}
}

func TestStoryOptics(t *testing.T) {
	for _, args := range []map[string]any{nil, {"focal_mm": "auto", "aperture": "auto"}} {
		if note, err := StoryOptics(args); err != nil || note != "" {
			t.Fatal(note, err)
		}
	}
	note, err := StoryOptics(map[string]any{"focal_mm": "85", "aperture": "1.8"})
	if err != nil || !strings.Contains(note, "全画幅等效焦距 85 mm、光圈 f/1.8") {
		t.Fatal(note, err)
	}
	for _, bad := range []map[string]any{{"aperture": 5.6}, {"focal_mm": 42}, {"focal_mm": "35 mm"}, {"aperture": []any{"1.8"}}} {
		if _, err := StoryOptics(bad); err == nil {
			t.Fatalf("accepted %v", bad)
		}
	}
}

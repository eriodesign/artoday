package agent

import "testing"

func TestSingleProgressValue(t *testing.T) {
	for _, tc := range []struct {
		stage    string
		fallback int
		label    string
		want     int
	}{
		{"生成中 35%", 60, "生成中", 35},
		{"生成中 7%（上游重试中）", 65, "生成中（上游重试中）", 7},
		{"渲染中 98%", 55, "渲染中", 98},
		{"排队中", 0, "排队中", 0},
		{"正在生成 3 张关键帧…", 20, "正在生成 3 张关键帧…", 20},
	} {
		var got map[string]any
		stream := NewSinkStream(func(event map[string]any) { got = event })
		stream.ToolCallProgress("test", tc.stage, tc.fallback)
		if got["statusText"] != tc.label || got["percent"] != tc.want || (got["providerPercent"] == true) != (tc.want != tc.fallback) {
			t.Errorf("%q: %v", tc.stage, got)
		}
	}
}

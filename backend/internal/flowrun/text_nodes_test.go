package flowrun

import "testing"

func TestCanvasTextOperations(t *testing.T) {
	for _, tc := range []struct {
		args map[string]any
		want string
	}{
		{map[string]any{"template": "{2} · {1}"}, "B · A\n\nC"},
		{map[string]any{"text_mode": "line", "position": 2.0}, "C"},
		{map[string]any{"text_mode": "pick", "position": 2}, "B"},
		{map[string]any{"text_mode": "join", "separator": " / "}, "A\n\nC / B"},
		{map[string]any{"text_mode": "replace", "find_text": "C", "replacement": "$&"}, "A\n\n$&\nB"},
	} {
		got, err := renderText(tc.args, []string{"A\n\nC", "B"})
		if err != nil || got != tc.want {
			t.Errorf("args %v got %q (%v)", tc.args, got, err)
		}
	}
	for _, args := range []map[string]any{
		{"text_mode": "pick", "position": 0}, {"text_mode": "line", "position": 3},
		{"text_mode": "replace"}, {"text_mode": "unknown"}, {"template": "{2}"},
	} {
		if _, err := renderText(args, []string{"A"}); err == nil {
			t.Errorf("invalid text args accepted %v", args)
		}
	}
}

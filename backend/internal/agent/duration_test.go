package agent

import (
	"encoding/json"
	"testing"
)

func TestDurationArgParsing(t *testing.T) {
	cases := []struct {
		name string
		val  any
		want int
	}{
		{"string_10", "10", 10},
		{"string_trimmed", " 8 ", 8},
		{"int_12", 12, 12},
		{"float_6", 6.0, 6},
		{"json_number", json.Number("15"), 15},
		{"invalid_string", "abc", 5},
		{"zero_falls_back", "0", 5},
		{"negative_falls_back", -3, 5},
		{"missing_falls_back", nil, 5},
	}
	for _, tc := range cases {
		m := map[string]any{}
		if tc.val != nil {
			m["duration"] = tc.val
		}
		if got := durationArg(m, 5); got != tc.want {
			t.Errorf("%s: durationArg(%v, 5) = %d, want %d", tc.name, tc.val, got, tc.want)
		}
	}
	// intArg must stay strict on strings so pixel_filters (tone_curve) rejects string coordinates.
	if got := intArg(map[string]any{"v": "10"}, "v", 7); got != 7 {
		t.Fatalf("intArg must remain strict for strings, got %d", got)
	}
}

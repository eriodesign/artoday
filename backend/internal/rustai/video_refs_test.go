package rustai

import "testing"

func TestMissingVideoImageLimitIsDistinctFromZero(t *testing.T) {
	for _, test := range []struct {
		caps    map[string]any
		unknown bool
	}{
		{map[string]any{}, true},
		{map[string]any{"max_reference_images": 0.}, false},
		{map[string]any{"max_reference_images": 9.}, false},
	} {
		m, ok := parseV1Model(map[string]any{"id": "video/model", "modality": "video", "capabilities": test.caps})
		if !ok || m.MaxRefsUnknown != test.unknown {
			t.Fatalf("bad capability %+v: %+v", test, m)
		}
	}
}

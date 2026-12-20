package ws

import (
	"testing"

	"creator-backend/internal/pubid"
)

func TestParseRoom(t *testing.T) {
	h := pubid.Encode(42)
	for raw, want := range map[string][2]string{
		"workflow:" + h: {"workflow:42", "workflow:" + h},
		"workflow:42":   {"workflow:42", "workflow:" + h}, // Numeric IDs from older clients.
		"canvas:" + h:   {"canvas:42", "canvas:" + h},
	} {
		in, pub, ok := parseRoom(raw)
		if !ok || in != want[0] || pub != want[1] {
			t.Fatalf("parseRoom(%q) = %q %q %v", raw, in, pub, ok)
		}
	}
	for _, bad := range []string{"", "workflow:", "workflow:zzzzzzzzz", "other:42", "workflow:-1", "workflow:1;drop"} {
		if _, _, ok := parseRoom(bad); ok {
			t.Fatalf("parseRoom(%q) should fail", bad)
		}
	}
}

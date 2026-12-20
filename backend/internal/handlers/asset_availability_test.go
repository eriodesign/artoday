package handlers

import "testing"

func TestRestorablePath(t *testing.T) {
	if !restorablePath("/storage/generated/scene.png") {
		t.Fatal("normal media must be accepted")
	}
	for _, u := range []string{"https://example.com/storage/a.png", "/storage/private/talents/1/a.png", "/storage/../a.png", "/storage/a.png?sig=x", "/storage/a//b", "/storage/%2e%2e"} {
		if restorablePath(u) {
			t.Errorf("unexpected media path %q", u)
		}
	}
}

package agent

import "testing"

func TestResolveRef(t *testing.T) {
	e := &Engine{}
	req := &StreamRequest{References: []Reference{
		{ID: "el_a1", Label: "图1", Kind: "image", URL: "/storage/uploads/a.png", RemoteURL: "https://cdn.example.com/a.png"},
		{ID: "el_b2", Label: "图2", Kind: "image", URL: "/storage/uploads/b.png"},
		{ID: "el_empty", Label: "图3", Kind: "image"},
	}}

	cases := []struct {
		in              string
		url, remote, id string
		ok              bool
	}{
		{"图1", "/storage/uploads/a.png", "https://cdn.example.com/a.png", "el_a1", true},
		{"@图1", "/storage/uploads/a.png", "https://cdn.example.com/a.png", "el_a1", true},
		{" @图 2 ", "/storage/uploads/b.png", "", "el_b2", true},
		{"el_b2", "/storage/uploads/b.png", "", "el_b2", true},
		{"https://cdn.example.com/a.png", "/storage/uploads/a.png", "https://cdn.example.com/a.png", "el_a1", true},
		{"https://img.example.org/x.jpg", "https://img.example.org/x.jpg", "https://img.example.org/x.jpg", "", true},
		{"http://127.0.0.1:8788/storage/x.png", "http://127.0.0.1:8788/storage/x.png", "", "", true},
		{"/storage/generated/z.png", "/storage/generated/z.png", "", "", true},
		{"图3", "", "", "", false},
		{"图9", "", "", "", false},
		{"", "", "", "", false},
	}
	for _, c := range cases {
		url, remote, id, ok := e.resolveRef(req, c.in)
		if url != c.url || remote != c.remote || id != c.id || ok != c.ok {
			t.Errorf("resolveRef(%q) = (%q, %q, %q, %v), want (%q, %q, %q, %v)", c.in, url, remote, id, ok, c.url, c.remote, c.id, c.ok)
		}
	}
}

func TestResolveRefList(t *testing.T) {
	e := &Engine{}
	req := &StreamRequest{References: []Reference{
		{ID: "el_a1", Label: "图1", Kind: "image", URL: "/storage/a.png"},
		{ID: "el_b2", Label: "图2", Kind: "image", URL: "/storage/b.png"},
	}}
	got := e.resolveRefList(req, []any{"图1", "图2", "@图1", "nope"})
	if len(got) != 2 || got[0].ID != "el_a1" || got[1].ID != "el_b2" {
		t.Fatalf("unexpected list: %+v", got)
	}
}

func TestNearestAspect(t *testing.T) {
	cases := map[[2]int]string{
		{1024, 1024}: "1:1",
		{1080, 1440}: "3:4",
		{1920, 1080}: "16:9",
		{1080, 1920}: "9:16",
		{2560, 1080}: "21:9",
		{1000, 1500}: "2:3",
		{0, 10}:      "",
	}
	for in, want := range cases {
		if got := nearestAspect(in[0], in[1]); got != want {
			t.Errorf("nearestAspect(%d,%d) = %q, want %q", in[0], in[1], got, want)
		}
	}
}

func TestPickModel(t *testing.T) {
	if got := pickModel("", "auto", "argolink-image-x", "image/default"); got != "argolink-image-x" {
		t.Fatalf("got %q", got)
	}
	if got := pickModel("", "", "image/default", "image/default"); got != "image/default" {
		t.Fatalf("got %q", got)
	}
	if got := pickModel("auto", "", "fallback-model"); got != "fallback-model" {
		t.Fatalf("got %q", got)
	}
}

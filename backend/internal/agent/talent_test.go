package agent

import (
	"context"
	"strings"
	"testing"
)

func TestRefRolePreambleGroupsIdentityPack(t *testing.T) {
	req := &StreamRequest{References: []Reference{
		{ID: "p", Kind: "image", URL: "/storage/p.png", Role: "product"},
		{ID: "f", Kind: "image", URL: "/storage/f.png", Role: "character", Group: "talent:7", View: "front", identity: "oval face, warm brown skin"},
		{ID: "l", Kind: "image", URL: "/storage/l.png", Role: "character", Group: "talent:7", View: "profile_left", identity: "oval face, warm brown skin"},
		{ID: "c", Kind: "image", URL: "/storage/c.png", Role: "character"},
	}}
	refs := []resolvedRef{{ID: "p"}, {ID: "f"}, {ID: "l"}, {ID: "c"}}
	got := refRolePreamble(req, refs, 1)
	want := "Image 2 is a product/object reference: reproduce its shape, proportions, materials, colours, logos and printed text exactly. " +
		"Images 3 and 4 show the SAME person (front, left profile). Keep this person's face, facial features, skin tone, body type and identity exactly the same; ignore the hair and clothing in these references. Person: oval face, warm brown skin. " +
		"Image 5 is a character reference: keep this person's face, hairstyle, body type and identity exactly the same.\n"
	if got != want {
		t.Fatalf("preamble:\n got %q\nwant %q", got, want)
	}
	if v := videoIdentityPreamble(req, refs); !strings.Contains(v, "every frame") || !strings.Contains(v, "oval face") {
		t.Fatalf("video preamble: %q", v)
	}
	if v := videoIdentityPreamble(req, []resolvedRef{{ID: "p"}}); v != "" {
		t.Fatalf("no person refs → no video preamble: %q", v)
	}
}

func TestTalentViewLimit(t *testing.T) {
	for _, tc := range []struct {
		value any
		want  int
	}{
		{nil, 3}, {"", 3}, {"invalid", 3}, {" 1 ", 1}, {2.0, 2}, {4, 4}, {0, 1}, {"7", 6},
	} {
		if got := TalentViewLimit(map[string]any{"max_views": tc.value}); got != tc.want {
			t.Errorf("max_views=%#v: got %d, want %d", tc.value, got, tc.want)
		}
	}
}

func TestPickTalentViews(t *testing.T) {
	views := []talentView{{View: "front", Canonical: true}, {View: "3q_left"}, {View: "profile_left"}, {View: "profile_right"}, {View: "back"}, {View: "front"}}
	names := func(vs []talentView) string {
		var out []string
		for _, v := range vs {
			out = append(out, v.View)
		}
		return strings.Join(out, ",")
	}
	if got := names(pickTalentViews(views, "profile_left", nil, 3, false)); got != "front,profile_left,3q_left" {
		t.Fatalf("profile_left pose: %s", got)
	}
	if got := names(pickTalentViews(views, "back", nil, 2, false)); got != "front,back" {
		t.Fatalf("back pose: %s", got)
	}
	if got := names(pickTalentViews(views, "", []string{"back", "profile_right"}, 3, false)); got != "back,profile_right" {
		t.Fatalf("explicit views: %s", got)
	}
	// A real person: their own photos anchor identity right after the front, ahead of generated views.
	real := append([]talentView{{View: "source_photo", URL: "a"}, {View: "source_photo", URL: "b"}, {View: "source_photo", URL: "c"}}, views...)
	if got := names(pickTalentViews(real, "profile_left", nil, 4, true)); got != "front,source_photo,source_photo,profile_left" {
		t.Fatalf("real person: %s", got)
	}
	if got := names(pickTalentViews(real[:2], "", nil, 3, true)); got != "source_photo,source_photo" {
		t.Fatalf("real person without generated views: %s", got)
	}
	uploaded := talentView{View: "front", Uploaded: true, URL: "original"}
	replaced := []talentView{{View: "front", Canonical: true, URL: "generated"}, real[0], real[1], uploaded}
	if got := pickTalentViews(replaced, "", nil, 2, true); len(got) != 2 || got[0].URL != "generated" || got[1].URL != "original" {
		t.Fatalf("promoted upload must still anchor a replacement front: %+v", got)
	}
	if got := pickTalentViews([]talentView{uploaded, real[0]}, "", nil, 3, true); len(got) != 2 || got[1].URL != "a" {
		t.Fatalf("avoid duplicating uploaded front: %+v", got)
	}
	if !strings.Contains(talentIdentityText("freckles.", []string{"front"}, false), "ignore the hair and clothing") {
		t.Fatal("identity text should tell the model to ignore hair")
	}
}

func TestQACheckDemoMode(t *testing.T) {
	e := mockEngine(t)
	req := &StreamRequest{References: []Reference{{ID: "r", Kind: "image", URL: "/storage/r.png"}, {ID: "o", Kind: "image", URL: "/storage/o.png"}}}
	res, err := e.RunHeadless(context.Background(), 1, "", req, "qa_check", map[string]any{"image": "r", "product": "o", "threshold": 7.0}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if res["pass"] != true || res["identity"] != nil || res["product"] != 9.1 {
		t.Fatalf("qa: %+v", res)
	}
	if !strings.Contains(res["summary"].(string), "身份 —") {
		t.Fatalf("identity without references should be n/a: %v", res["summary"])
	}
}

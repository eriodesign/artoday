package handlers

import (
	"testing"

	"creator-backend/internal/storage"
)

func TestTalentDisplayURL(t *testing.T) {
	const cdn = "https://cdn.example.com/storage/generated/sample.png"
	for _, tc := range []struct {
		source, status, kind, view, remote string
		generated, allowed                 bool
	}{
		{"ai", "active", "image", "front", cdn, true, true},
		{"ai", "draft", "image", "3q_left", cdn, true, true},
		{"ai", "active", "image", "front", cdn, false, false},
		{"real", "active", "image", "front", cdn, true, false},
		{"ai", "disabled", "image", "front", cdn, true, false},
		{"ai", "archived", "image", "front", cdn, true, false},
		{"ai", "active", "image", "source_photo", cdn, true, false},
		{"ai", "active", "image", "consent_evidence", cdn, true, false},
		{"ai", "active", "video", "turntable", cdn, true, false},
		{"ai", "active", "image", "front", "https://cdn.example.com.invalid/img.jpg", true, false},
		{"ai", "active", "image", "front", "https://cdn.example.com/storage/private/photo.png", true, false},
		{"ai", "active", "image", "front", cdn + "?sig=test", true, false},
		{"ai", "active", "image", "front", "", true, false},
	} {
		want := ""
		if tc.allowed {
			want = cdn
		}
		if got := talentDisplayURL(&talentRow{Source: tc.source, Status: tc.status}, tc.kind, tc.view, tc.remote, tc.generated); got != want {
			t.Errorf("%+v got %q, want %q", tc, got, want)
		}
	}
}

func TestGeneratedRealTalentCDN(t *testing.T) {
	const cdn = "https://cdn.example.com/storage/generated/portrait.jpg"
	talent := &talentRow{Source: "real", Status: "active", Consent: []byte(`{"third_party_ai_processing":true}`)}
	app := &App{Storage: storage.New(t.TempDir(), 0)}
	app.Storage.SetSignKey("test")
	for _, view := range []string{"front", "3q_left", "smile"} {
		if got := talentDisplayURL(talent, "image", view, cdn, true); got != cdn {
			t.Errorf("missing generated CDN URL for %s", view)
		}
	}
	for _, view := range []string{"source_photo", "consent_evidence", "motion"} {
		if got := talentDisplayURL(talent, "image", view, cdn, true); got != "" {
			t.Errorf("private %s published", view)
		}
	}
	if got := talentDisplayURL(talent, "image", "front", cdn, false); got != "" {
		t.Error("uploaded front published")
	}
	talent.Expires.Valid, talent.Expires.String = true, "2000-01-01 00:00:00"
	if got := app.talentFileURL(talent, "image", "front", cdn, true); got != "" {
		t.Error("CDN-native portrait exposed after consent expiry")
	}
}

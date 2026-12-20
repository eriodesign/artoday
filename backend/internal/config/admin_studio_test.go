package config

import "testing"

func TestAdminStudioIsolation(t *testing.T) {
	for _, tc := range []struct {
		slot, enabled string
		want          bool
	}{
		{"", "", false},
		{"", "true", true},
		{"/srv/example/current", "true", false},
	} {
		t.Setenv("CREATOR_CURRENT", tc.slot)
		t.Setenv("ADMIN_STUDIO", tc.enabled)
		if Load().AdminStudio != tc.want {
			t.Fatalf("unexpected admin workspace access for %+v", tc)
		}
	}
}

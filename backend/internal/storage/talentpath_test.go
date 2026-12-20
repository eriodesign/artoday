package storage

import (
	"strings"
	"testing"

	"creator-backend/internal/pubid"
)

func TestTalentPrivatePaths(t *testing.T) {
	h := pubid.Encode(42)
	if TalentDir(42) != "private/talents/"+h || LegacyTalentDir(42) != "private/talents/42" {
		t.Fatalf("dirs: %s %s", TalentDir(42), LegacyTalentDir(42))
	}
	for p, want := range map[string]int64{
		"/storage/private/talents/" + h + "/2026/12/10/a.png":        42,
		"/storage/private/talents/" + h + "/a.png?sig=abc":           42,
		"/storage/private/talents/42/2026/12/10/a.png":               42,
		"/storage/private/talents/123456789/a.png":                   123456789, // Legacy nine-digit directory.
		"/storage/private/talents/zzzzzzzzz/a.png":                   0,
		"/storage/private/talents/" + h:                              0, // Missing filename.
		"/storage/private/x.png":                                     0,
		"/storage/uploads/talents/42/a.png":                          0,
		"/storage/private/talents/-3/a.png":                          0,
		"/storage/private/talents/" + strings.ToLower(h) + "x/a.png": 0,
	} {
		got, ok := TalentIDFromPrivatePath(p)
		if got != want || ok != (want > 0) {
			t.Fatalf("TalentIDFromPrivatePath(%s) = %d %v, want %d", p, got, ok, want)
		}
	}
	for _, u := range []string{"/storage/private/talents/" + h + "/a.png", "/storage/private/talents/42/a.png?sig=x"} {
		if !IsTalentFile(u, 42) {
			t.Fatalf("IsTalentFile(%s, 42) = false", u)
		}
	}
	for _, u := range []string{"/storage/private/talents/" + pubid.Encode(43) + "/a.png", "/storage/private/talents/420/a.png", "/storage/uploads/a.png"} {
		if IsTalentFile(u, 42) {
			t.Fatalf("IsTalentFile(%s, 42) = true", u)
		}
	}
	s := New(t.TempDir(), 1<<20)
	if dirs := s.TalentDiskDirs(42); len(dirs) != 2 || !strings.HasSuffix(dirs[0], h) || !strings.HasSuffix(dirs[1], "/42") {
		t.Fatalf("disk dirs %v", dirs)
	}
}

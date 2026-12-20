package motiontemplates

import (
	"strings"
	"testing"
)

func TestCatalogSearchAndGet(t *testing.T) {
	all := Search("", "", "", 0, 100)
	if all.Total != 60 {
		t.Fatalf("expected 60 curated motion templates, got %d", all.Total)
	}
	if len(all.Categories) != 7 {
		t.Fatalf("expected 7 categories, got %d", len(all.Categories))
	}

	captions := Search("", "captions", "", 0, 50)
	if captions.Total < 8 {
		t.Errorf("expected >=8 caption templates, got %d", captions.Total)
	}

	karaoke := Search("karaoke", "", "", 0, 20)
	if karaoke.Total == 0 {
		t.Errorf("expected search for 'karaoke' to match templates")
	}

	tpl, ok := Get("lt-clean-bar")
	if !ok {
		t.Fatalf("expected lt-clean-bar template to exist")
	}
	if !strings.Contains(tpl.HTML, "<!doctype html>") || !strings.Contains(tpl.HTML, "gsap") {
		t.Errorf("expected valid GSAP HTML in lt-clean-bar")
	}
	if tpl.License != "Apache-2.0" {
		t.Errorf("expected Apache-2.0 license, got %q", tpl.License)
	}
}

func TestMotionAndSoundRules(t *testing.T) {
	all := Rules("all")
	if len(all.Personalities) != 4 || len(all.Durations) < 4 || len(all.Easings) < 4 || len(all.SFXCues) < 4 || len(all.RemakeWorkflow) < 4 {
		t.Fatalf("expected complete rules bundle, got %+v", all)
	}
	soundOnly := Rules("sound")
	if len(soundOnly.SoundRules) == 0 || len(soundOnly.Personalities) != 0 {
		t.Errorf("expected sound-only filter to work, got %+v", soundOnly)
	}
}

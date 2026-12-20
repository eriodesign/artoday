package rustai

import (
	"slices"
	"testing"
)

func TestReferenceVideoCatalogAndQuote(t *testing.T) {
	m, ok := parseV1Model(map[string]any{
		"id": "seedance-2.6-flash", "code": "sx-seedance-2.6-flash", "modality": "video",
		"capabilities": map[string]any{"max_reference_videos": 5.0, "max_reference_audios": 5.0, "max_reference_video_seconds": 30.0, "bill_reference_video": true},
		"pricing":      map[string]any{"per_second_tiers_usd": map[string]any{"720p": "0.16"}, "reference_per_second_tiers_usd": map[string]any{"720p": "0.095"}},
	})
	if !ok || !slices.Contains(m.Capabilities, "first_last_frame") || m.MaxReferenceVideos != 5 || m.MaxReferenceAudios != 5 {
		t.Fatal(m)
	}
	for _, c := range []struct {
		output    int
		ref, want float64
	}{{4, 5, 0.855}, {5, 0, 0.8}, {10, 5, 1.615}, {10, 7.1, 1.71}} {
		if got := m.QuoteVideo("720p", c.output, c.ref); got != c.want {
			t.Fatal(c, got)
		}
	}
	for _, suffix := range []string{"-motion-control", "-edit", "-extend"} {
		v := m
		v.Code += suffix
		v.ID += suffix
		if !SeedanceSource(v.Code) || slices.Contains(inferCapabilities("video", v.ID, v.Code, 10), "t2v") {
			t.Fatal(v.Code)
		}
		if suffix != "-extend" && v.QuoteVideo("720p", 10, 5) != 0.95 {
			t.Fatal(v.Code)
		}
	}
	muse := ModelInfo{Modality: "video", Code: "sx-muse-video-2-reference", Pricing: Pricing{PerSecond: map[string]float64{"720p": 0.00756}}}
	if !ReferenceGeneration(muse.Code) || MuseVideo(muse.Code) || muse.QuoteVideo("720p", 4, 5) != 0.03024 {
		t.Fatal(muse)
	}
}

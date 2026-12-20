package rustai

import (
	"context"
	"slices"
	"testing"
)

func TestMuseInputsAndBilling(t *testing.T) {
	for _, id := range []string{"muse-video-2-edit", "muse-video-2-extend"} {
		m := ModelInfo{ID: id, Code: "sx-" + id, Modality: "video", BillReferenceVideo: true, MaxReferenceVideoSeconds: 30, Pricing: Pricing{PerSecond: map[string]float64{"720p": 0.09}}}
		if !MuseSourceVideo(m.Code) || slices.Contains(inferCapabilities("video", id, m.Code, 20), "t2v") {
			t.Fatal("must have a source clip")
		}
		want := 1.17
		if id == "muse-video-2-edit" {
			want = 1.44
		}
		if got := m.QuoteVideo("720p", 5, 7.4); got != want {
			t.Fatalf("%s: %f", id, got)
		}
		c := NewClient("http://127.0.0.1:1", "")
		if _, err := c.GenerateVideo(context.Background(), "test", VideoRequest{Model: m.Code}, nil); err == nil || err.Error() != "Muse 视频编辑和续写需要一段 4–30 秒的原视频" {
			t.Fatal(err)
		}
	}
}

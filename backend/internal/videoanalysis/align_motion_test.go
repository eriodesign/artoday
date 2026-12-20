package videoanalysis

import (
	"math"
	"testing"
)

// A patterned card moves against a different textured backdrop. The shot
// can also pan or zoom while the scene remains still.
func movingCard(fps, x, direction int, motion string, beats ...float64) *FrameTrack {
	const w, h = 96, 128
	texture := func(x, y int) byte {
		return byte((x*197+y*137+x*y*43)%191 + 32)
	}
	track := &FrameTrack{FPS: float64(fps), Duration: 4}
	for n := range 4 * fps {
		frame := GrayFrame{W: w, H: h, Pix: make([]byte, w*h)}
		shift := 0
		for _, t := range beats {
			offset := n - int(math.Round(t*track.FPS))
			shift += direction * [...]int{-5, -4, -2, 2, 4, 5}[min(5, max(0, offset+3))]
		}
		for i := range frame.Pix {
			u, v := i%w, i/w
			switch motion {
			case "pan":
				u -= shift
			case "zoom":
				ratio := 1 + float64(shift)/56
				u = int(math.Round(float64(u-w/2)*ratio)) + w/2
				v = int(math.Round(float64(v-h/2)*ratio)) + h/2
			}
			frame.Pix[i] = texture(u+32, v+16)
			if motion == "gesture" && absInt(u-x-shift) <= 11 && absInt(v-h/2) <= 18 {
				frame.Pix[i] = texture(u+80-shift, v)
			}
		}
		track.Thumbs = append(track.Thumbs, frame)
	}
	return track
}

func TestInspectMotionUsesIndependentShotClocks(t *testing.T) {
	for _, motion := range []string{"gesture", "pan", "zoom"} {
		src := movingCard(30, 20, 1, motion, 2)
		dst := movingCard(24, 20, 1, motion, 1.375)
		got := InspectMotion(src, dst, Shot{Start: 1, End: 3}, Shot{Start: .25, End: 2.25})
		if got.Opposite || len(got.Anchors) != 1 || math.Abs(got.Anchors[0].Source-2) > 1./30 ||
			math.Abs(got.Anchors[0].Take-1.375) > 1./24 {
			t.Errorf("motion=%s, wanted same motion at 2s and 1.375s, got %+v", motion, got)
		}
	}
}

func TestInspectMotionRejectsFalseMatches(t *testing.T) {
	window := Shot{Start: 1, End: 3}
	hand := movingCard(30, 20, 1, "gesture", 2)
	pan := movingCard(30, 20, 1, "pan", 2)
	flash := movingCard(30, 20, 1, "gesture")
	for i := range flash.Thumbs[60].Pix {
		flash.Thumbs[60].Pix[i] += 25
	}
	for _, tc := range []struct {
		name     string
		a, b     *FrameTrack
		opposite bool
	}{
		{"already synchronous", hand, hand, false},
		{"camera instead of gesture", hand, movingCard(24, 20, 1, "pan", 2.125), false},
		{"opposite zoom", movingCard(30, 20, 1, "zoom", 2), movingCard(30, 20, -1, "zoom", 2.15), true},
		{"opposite pan", pan, movingCard(24, 20, -1, "pan", 2.125), true},
		{"opposite hand direction", hand, movingCard(24, 20, -1, "gesture", 2.125), true},
		{"wrong screen side", hand, movingCard(24, 76, 1, "gesture", 2.125), true},
		{"excessive speed change", hand, movingCard(30, 20, 1, "gesture", 2.33), false},
		{"action before shot", hand, movingCard(24, 20, 1, "gesture", .5), false},
		{"fixed scene", hand, movingCard(24, 20, 1, "gesture"), false},
		{"lighting only", flash, pan, false},
		{"missing data", nil, pan, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := InspectMotion(tc.a, tc.b, window, window)
			if len(got.Anchors) != 0 || got.Opposite != tc.opposite {
				t.Fatalf("unexpected timing edit or warning: %+v", got)
			}
		})
	}
}

func TestInspectMotionGuardsEveryLocalRate(t *testing.T) {
	window := Shot{Start: 0, End: 4}
	src := movingCard(30, 20, 1, "pan", .75, 1.55, 2.3, 3.25)
	dst := movingCard(30, 20, 1, "pan", .85, 1.4, 2.38, 3.35)
	got := InspectMotion(src, dst, window, window)
	if len(got.Anchors) < 2 || len(got.Anchors) > 3 {
		t.Fatalf("wanted two or three isolated beats, got %+v", got)
	}
	var prev MotionAnchor
	for _, anchor := range append(got.Anchors, MotionAnchor{4, 4}) {
		ds, dt := anchor.Source-prev.Source, anchor.Take-prev.Take
		if ds < .35 || dt < .35 || dt/ds < .8 || dt/ds > 1.25 {
			t.Fatalf("unsafe edit %+v → %+v", prev, anchor)
		}
		prev = anchor
	}
}

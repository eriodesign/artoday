package videoanalysis

import (
	"image"
	"image/color"
	"image/draw"
	"slices"
	"testing"
)

func TestCompareSameCountDifferentTimingAndPartialWear(t *testing.T) {
	makeShots := func(cuts ...float64) (shots []Shot) {
		for i := 1; i < len(cuts); i++ {
			shots = append(shots, Shot{Start: cuts[i-1], End: cuts[i], Duration: cuts[i] - cuts[i-1]})
		}
		return shots
	}
	source := makeShots(0, 1.67, 3.4, 5.1, 8, 9.77, 11.4, 13, 14.57)
	candidate := makeShots(0, 1.6, 2.4, 3.93, 5, 6.33, 7.9, 9.97, 14.57)
	evidence := make([]float64, 437)
	for i := 299; i < len(evidence); i++ {
		evidence[i] = .012
	}
	r := compareShots(source, candidate, evidence, 30, true)
	if r.Status != "attention" || !slices.Equal(r.Issues, []string{"cut_drift", "product_color_partial", "product_color_change"}) || len(r.Shots) != 8 {
		t.Fatal(r)
	}
	if r.ColorChange == nil || r.ColorChange.Before != 298./30 || r.ColorChange.After != 299./30 {
		t.Fatalf("expected neighboring delivery samples, got %+v", r.ColorChange)
	}
	for i, shot := range r.Shots {
		if (i >= 2) != shot.CutDrift || (i < 5) != (shot.Color == "weak") || (i >= 5) != (shot.Color == "visible") ||
			shot.Sample <= shot.Start || shot.Sample >= shot.End {
			t.Fatalf("shot %d: %+v", i, shot)
		}
	}
	if *r.Shots[2].OrderedCut != 2.4 || *r.Shots[2].NearestCut != 3.93 {
		t.Fatal("confused nearby cut with same ordinal cut")
	}
	r = compareShots(source, makeShots(0, 14.57), make([]float64, 437), 30, true)
	if !slices.Equal(r.Issues, []string{"cut_count", "cut_drift", "product_color_missing"}) || r.Shots[1].NearestCut != nil {
		t.Fatal(r)
	}
	for i := range evidence {
		evidence[i] = .012
	}
	r = compareShots(source, source, evidence, 30, true)
	if r.Status != "unverified" || len(r.Issues) != 0 {
		t.Fatal("a hue match cannot approve the outfit", r)
	}
	r = compareShots(source, source, nil, 30, true)
	if r.Status != "unverified" || !slices.Equal(r.Issues, []string{"insufficient_evidence"}) || r.Shots[0].Color != "unknown" {
		t.Fatal(r)
	}
	r = compareShots(source, source, nil, 30, false)
	if r.Shots[0].Color != "" || len(r.Issues) != 0 {
		t.Fatal("should not check apparel for non-clothing", r)
	}
}

func TestColorChangeUsesSampleClockAndSurvivesShotAveraging(t *testing.T) {
	// A single shot in a longer film, sampled at 7.5 fps. The last second
	// loses the hue even though the average for the shot is still visible.
	shots := []Shot{{Start: 0, End: 120, Duration: 120}}
	coverage := make([]float64, 900)
	for i := 0; i < 892; i++ {
		coverage[i] = .025
	}
	r := compareShots(shots, shots, coverage, 7.5, true)
	if r.Status != "attention" || !slices.Equal(r.Issues, []string{"product_color_change"}) ||
		r.ColorChange == nil || r.ColorChange.Before != 891/7.5 || r.ColorChange.After != 892/7.5 {
		t.Fatalf("missed in-shot change on sampled clock: %+v, %+v", r, r.ColorChange)
	}
	if other := compareShots(shots, shots, coverage, 7.5, false); other.ColorChange != nil || len(other.Issues) > 0 {
		t.Fatalf("reported a change without an apparel reference: %+v", other)
	}
}

func TestColorChangeAbstainsOnWeakEvidence(t *testing.T) {
	for name, signal := range map[string]func(int) float64{
		"short flash": func(i int) float64 {
			if i >= 45 && i < 60 {
				return .08
			}
			return 0
		},
		"gradual": func(i int) float64 { return min(.04, max(0., float64(i-45)/500)) },
		"noisy threshold": func(i int) float64 {
			if i < 60 {
				return .004
			}
			return .006
		},
		"insufficient tail": func(i int) float64 {
			if i < 115 {
				return 0
			}
			return .06
		},
		"flicker": func(i int) float64 { return .04 * float64(i%2) },
	} {
		coverage := make([]float64, 120)
		for i := range coverage {
			coverage[i] = signal(i)
		}
		if change := findColorChange(coverage, 30); change != nil {
			t.Errorf("%s misidentified as a jump: %+v", name, change)
		}
	}
}

func TestReviewRequiresDistinctiveProductColor(t *testing.T) {
	blue := color.RGBA{185, 205, 227, 255}
	pink := color.RGBA{240, 185, 200, 255}
	product := func(c color.RGBA) *image.RGBA {
		img := image.NewRGBA(image.Rect(0, 0, 100, 100))
		draw.Draw(img, img.Bounds(), image.White, image.Point{}, draw.Src)
		draw.Draw(img, image.Rect(20, 20, 80, 80), image.NewUniform(c), image.Point{}, draw.Src)
		return img
	}
	for _, c := range []color.RGBA{{0, 0, 0, 255}, {245, 245, 248, 255}, {205, 153, 116, 255}, {0, 0, 0, 0}} {
		if garmentHue(product(c)) >= 0 {
			t.Fatalf("ambiguous %+v", c)
		}
	}
	bg := product(blue)
	draw.Draw(bg, bg.Bounds(), image.NewUniform(blue), image.Point{}, draw.Src)
	if garmentHue(bg) >= 0 {
		t.Fatal("tinted backdrop")
	}
	for _, c := range []color.RGBA{blue, pink, {53, 202, 75, 255}} {
		hue := garmentHue(product(c))
		fr := RGBFrame{W: 96, H: 160, Pix: make([]byte, 96*160*3)}
		if hue < 0 || hueCoverage(fr, hue) >= visibleHue {
			t.Fatal(hue)
		}
		for y := 60; y < 90; y++ {
			for x := 30; x < 70; x++ {
				copy(fr.Pix[(y*fr.W+x)*3:], []byte{c.R, c.G, c.B})
			}
		}
		if hueCoverage(fr, hue) < visibleHue || hueCoverage(fr, (hue+18)%36) >= visibleHue {
			t.Fatal(hue)
		}
	}
}

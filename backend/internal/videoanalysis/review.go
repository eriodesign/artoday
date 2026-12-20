package videoanalysis

import (
	"context"
	"image"
	"math"
	"slices"
)

// This is evidence for a human reviewer. A matching hue cannot establish that
// the right item is being worn, or that a gesture has the right meaning.
type EditReview struct {
	Metrics     map[string]int     `json:"metrics,omitempty"`
	WorstShot   int                `json:"worst_shot,omitempty"`
	Seams       []ReviewSeam       `json:"seams,omitempty"`
	Status      string             `json:"status"`
	Issues      []string           `json:"issues"`
	Shots       []ReviewShot       `json:"shots"`
	ColorChange *ReviewColorChange `json:"color_change,omitempty"`
}

// Neighboring samples on the delivered video's clock. Long videos may be
// subsampled, so these need not be adjacent frames of the original file.
type ReviewColorChange struct {
	Before float64 `json:"before_sec"`
	After  float64 `json:"after_sec"`
}

type ReviewShot struct {
	*ReviewMotion
	Start      float64  `json:"start_sec"`
	End        float64  `json:"end_sec"`
	Sample     float64  `json:"sample_sec"`
	NearestCut *float64 `json:"nearest_cut_sec,omitempty"`
	OrderedCut *float64 `json:"ordered_cut_sec,omitempty"`
	CutDrift   bool     `json:"cut_drift,omitempty"`
	BlankAt    *float64 `json:"blank_at_sec,omitempty"`
	Color      string   `json:"color,omitempty"`
}

func IncompleteReview() EditReview {
	return EditReview{Status: "unverified", Issues: []string{"insufficient_evidence"}, Shots: []ReviewShot{}}
}

// ReviewEdit inspects only the actual delivery file, including uncorrected
// takes when automatic alignment declined to edit them. Never trust planner
// cut counts, provider posters, or the number of concat inputs for this.
func ReviewEdit(ctx context.Context, original, final string, product image.Image, joins ...float64) EditReview {
	return reviewEdit(ctx, original, final, product, false, joins)
}

// ReviewDirectorEdit also looks for unexpected blank intervals before an
// automatic take selection. Keep the existing manual review contract intact.
func ReviewDirectorEdit(ctx context.Context, original, final string, product image.Image, joins ...float64) EditReview {
	return reviewEdit(ctx, original, final, product, true, joins)
}

func reviewEdit(ctx context.Context, original, final string, product image.Image, director bool, joins []float64) EditReview {
	a, ok := reviewInfo(ctx, original)
	if !ok {
		return IncompleteReview()
	}
	b, ok := reviewInfo(ctx, final)
	if !ok || math.Abs(a.Duration-b.Duration) > .25 {
		return IncompleteReview()
	}
	// A common sample clock is essential for movement and seam comparisons.
	// Bound memory for two-minute compilations, without upsampling either file.
	fps := min(30., a.FPS, b.FPS, 900/max(a.Duration, b.Duration))
	source := reviewShots(ctx, original, a, fps, -1)
	if len(source.shots) == 0 {
		return IncompleteReview()
	}
	output := reviewShots(ctx, final, b, fps, garmentHue(product))
	if len(output.shots) == 0 || math.Abs(source.shots[len(source.shots)-1].End-output.shots[len(output.shots)-1].End) > .25 {
		return IncompleteReview()
	}
	report := compareShots(source.shots, output.shots, output.colors, fps, product != nil)
	report.measure(ctx, source, output, joins)
	if director {
		report.checkBlanks(source, output)
	}
	return report
}

func reviewInfo(ctx context.Context, path string) (VideoInfo, bool) {
	info, err := Probe(ctx, path)
	return info, err == nil && info.Duration > 0 && info.Duration <= 121 && info.FPS > 0 &&
		info.Width >= 16 && info.Height >= 16 && info.Height <= 4*info.Width && info.Width <= 4*info.Height
}

type reviewTrack struct {
	*FrameTrack
	shots    []Shot
	colors   []float64
	palettes [][]float64
}

func reviewShots(ctx context.Context, path string, info VideoInfo, fps float64, hue int) reviewTrack {
	frames, _, _, fps, err := DecodeRGBFrames(ctx, path, info, DecodeOptions{
		TargetWidth: thumbWidth, TargetFPS: fps, MaxFrames: 902,
	})
	if err != nil || ctx.Err() != nil || len(frames) == 0 || math.Abs(float64(len(frames))/fps-info.Duration) > max(.15, 1.5/fps) {
		return reviewTrack{}
	}
	t := reviewTrack{FrameTrack: frameTrack(frames, fps, info.Duration)}
	t.shots = DetectShots(t.FrameTrack, DetectOptions{Dissolve: true})
	t.palettes = make([][]float64, len(frames))
	for i := 0; i < len(frames); i += max(1, int(math.Round(fps/3))) {
		t.palettes[i] = rgbToHSVHist(frames[i])
	}
	if hue >= 0 {
		t.colors = make([]float64, len(frames))
		for i, frame := range frames {
			t.colors[i] = hueCoverage(frame, hue)
		}
	}
	return t
}

const visibleHue = .005

func compareShots(source, shots []Shot, colors []float64, fps float64, garment bool) EditReview {
	r := EditReview{Status: "unverified", Issues: []string{}, Shots: make([]ReviewShot, 0, len(source))}
	if len(source) != len(shots) {
		r.Issues = append(r.Issues, "cut_count")
	}
	// Use the start of each *original* shot as the playhead reference.
	// Never count one detected boundary as covering two original cuts.
	weak, visible := 0, 0
	for i, src := range source {
		row := ReviewShot{Start: src.Start, End: src.End, Sample: (src.Start + src.End) / 2}
		if i > 0 {
			nearest := -1
			for j := 1; j < len(shots); j++ {
				if nearest < 0 || math.Abs(src.Start-shots[j].Start) < math.Abs(src.Start-shots[nearest].Start) {
					nearest = j
				}
			}
			if nearest > 0 {
				row.NearestCut = &shots[nearest].Start
			}
			tolerance := min(.25, .45*min(src.Duration, source[i-1].Duration))
			row.CutDrift = nearest < 0 || math.Abs(*row.NearestCut-src.Start) > tolerance
			// An early extra cut can mask a missing late one. Even when the
			// counts match, compare by ordinal as well as local proximity.
			if len(source) == len(shots) {
				row.OrderedCut = &shots[i].Start
				row.CutDrift = math.Abs(shots[i].Start-src.Start) > tolerance
			}
			if row.CutDrift && !slices.Contains(r.Issues, "cut_drift") {
				r.Issues = append(r.Issues, "cut_drift")
			}
		}
		if garment {
			row.Color = "unknown"
			from, to := int(math.Round(src.Start*fps)), min(len(colors), int(math.Round(src.End*fps)))
			if to-from >= 3 {
				hits := 0
				for _, coverage := range colors[from:to] {
					if coverage >= visibleHue {
						hits++
					}
				}
				switch {
				case hits*2 >= to-from:
					visible++
					row.Color = "visible"
				case hits*5 <= to-from:
					weak++
					row.Color = "weak"
				}
			}
		}
		r.Shots = append(r.Shots, row)
	}
	if garment {
		r.ColorChange = findColorChange(colors, fps)
	}
	if weak > 0 && visible > 0 {
		r.Issues = append(r.Issues, "product_color_partial")
	} else if weak == len(source) && r.ColorChange == nil {
		r.Issues = append(r.Issues, "product_color_missing")
	}
	if r.ColorChange != nil {
		r.Issues = append(r.Issues, "product_color_change")
	}
	if len(r.Issues) > 0 {
		r.Status = "attention"
	}
	if garment && weak+visible < len(source) {
		r.Issues = append(r.Issues, "insufficient_evidence")
	}
	return r
}

// Locate a sustained, abrupt change even within one shot. Crossing the
// visibility threshold gradually is not a jump. Require a clear gap and
// at least 0.8 s of supporting samples on either side, ignoring short flashes.
func findColorChange(coverage []float64, fps float64) *ReviewColorChange {
	if fps < 4 || fps > 30 || math.IsNaN(fps) {
		return nil
	}
	const weak, strong = visibleHue / 2, visibleHue * 2
	window := int(math.Ceil(fps))
	best, contrast := 0, 0.
	for i := window; i+window <= len(coverage); i++ {
		from, to := coverage[i-1], coverage[i]
		if min(from, to) > weak || max(from, to) < strong {
			continue
		}
		// Compare matched distances from the edge in both directions.
		support, gap := 0, 0.
		for j := 0; j < window; j++ {
			low, high := coverage[i-1-j], coverage[i+j]
			if from > to {
				low, high = high, low
			}
			if low <= weak && high >= strong {
				support++
				gap += high - low
			}
		}
		// The edge itself must account for most of the local contrast.
		if support*5 >= window*4 && math.Abs(to-from)*float64(support) >= .6*gap && gap > contrast {
			best, contrast = i, gap
		}
	}
	if best == 0 {
		return nil
	}
	return &ReviewColorChange{Before: float64(best-1) / fps, After: float64(best) / fps}
}

// Prefer abstaining to treating a model's skin, a coloured backdrop, a
// monochrome item or a multicoloured print as a distinctive garment hue.
func garmentHue(img image.Image) int {
	if img == nil {
		return -1
	}
	b := img.Bounds()
	var bins [36]int
	samples, colored, border, tinted := 0, 0, 0, 0
	stride := max(1, max(b.Dx(), b.Dy())/192)
	for y := b.Min.Y; y < b.Max.Y; y += stride {
		for x := b.Min.X; x < b.Max.X; x += stride {
			edge := !image.Pt(x, y).In(b.Inset(max(1, min(b.Dx(), b.Dy())/24)))
			samples++
			if edge {
				border++
			}
			r, g, bl, a := img.At(x, y).RGBA()
			if a < 0xe000 {
				continue
			}
			h := hueBin(int(r>>8), int(g>>8), int(bl>>8), 14)
			if h >= 0 {
				colored++
				bins[h]++
				if edge {
					tinted++
				}
			}
		}
	}
	best, peak := -1, 0
	for i, n := range bins {
		v := bins[(i+35)%36] + n + bins[(i+1)%36]
		if v > peak || v == peak && best >= 0 && n > bins[best] {
			best, peak = i, v
		}
	}
	if peak == 0 || peak*20 < samples || peak*2 < colored || tinted*5 > border || best >= 1 && best <= 4 {
		return -1
	}
	return best
}

func hueBin(r, g, b, minimum int) int {
	m := max(r, g, b)
	c := m - min(r, g, b)
	if c < minimum || m < 48 || c*32 < m {
		return -1
	}
	switch m {
	case r:
		return (36*c + 6*(g-b)) / c % 36
	case g:
		return (12*c + 6*(b-r)) / c
	default:
		return (24*c + 6*(r-g)) / c
	}
}

// Use a lower chroma floor on compressed footage. Ignore the frame edges
// where letterboxes, walls and overlaid artwork can dominate.
func hueCoverage(frame RGBFrame, hue int) float64 {
	hits, area := 0, 0
	for y := frame.H / 8; y < frame.H-frame.H/8; y++ {
		for x := frame.W / 6; x < frame.W-frame.W/6; x++ {
			i := (y*frame.W + x) * 3
			area++
			h := hueBin(int(frame.Pix[i]), int(frame.Pix[i+1]), int(frame.Pix[i+2]), 7)
			if h >= 0 && (h-hue+38)%36 <= 4 {
				hits++
			}
		}
	}
	if area == 0 {
		return 0
	}
	return float64(hits) / float64(area)
}

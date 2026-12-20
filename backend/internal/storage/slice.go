package storage

import (
	"bytes"
	"errors"
	"fmt"
	"image"
	"image/draw"
	"image/jpeg"
	"image/png"
	"math"
	"sort"
)

// Slice a long image, product page or poster in order using local pixel operations at no credit cost.
// Split evenly, by fixed height or at whitespace. Read 2 × 2 and 3 × 3 grids from left to right, row by row.

// SliceOptions controls SliceImage.
type SliceOptions struct {
	// Horizontal cuts the image into vertical strips left → right (the cut runs
	// along the width); the default cuts it into horizontal bands top → bottom.
	Horizontal bool
	Mode       string // count (default) | height | auto | grid2 | grid3
	Count      int    // count mode (and the auto fallback): 2–14, default 4
	Size       int    // height mode: piece length along the cut direction, 200–4000
	MinGap     int    // auto mode: minimum flat-band length in px, default 12
	MaxPieces  int    // at most 14
}

// SliceInfo reports what SliceImage actually did.
type SliceInfo struct {
	Transparent bool   // grid pieces are always PNG, including opaque images
	Mode        string // the mode that produced the pieces (auto falls back to count)
	Fallback    bool   // auto found no separator band and cut into equal pieces
	Size        int    // height mode: the piece length used (enlarged when capped by MaxPieces)
	Enlarged    bool   // height mode: pieces were made longer to stay within MaxPieces
	Bands       int    // auto mode: separator bands found (before merging short pieces)
}

const (
	sliceMaxPieces = 14
	sliceMinCount  = 2
	sliceMinSize   = 200
	sliceMaxSize   = 4000
	sliceMaxPixels = 40_000_000 // Use the same limit as image stitching.
)

// normalize clamps the options to their documented ranges.
func (o SliceOptions) normalize() SliceOptions {
	if o.Mode != "height" && o.Mode != "auto" && o.Mode != "grid2" && o.Mode != "grid3" {
		o.Mode = "count"
	}
	if o.MaxPieces <= 0 || o.MaxPieces > sliceMaxPieces {
		o.MaxPieces = sliceMaxPieces
	}
	o.MaxPieces = max(sliceMinCount, o.MaxPieces)
	if o.Count == 0 {
		o.Count = 4
	}
	o.Count = min(o.MaxPieces, max(sliceMinCount, o.Count))
	if o.Size <= 0 {
		o.Size = 1000
	}
	o.Size = min(sliceMaxSize, max(sliceMinSize, o.Size))
	if o.MinGap <= 0 {
		o.MinGap = 12
	}
	o.MinGap = min(400, max(2, o.MinGap))
	return o
}

// equalCuts returns the inner cut positions that split length into n equal pieces.
func equalCuts(length, n int) []int {
	n = min(n, length)
	cuts := make([]int, 0, max(0, n-1))
	for i := 1; i < n; i++ {
		cuts = append(cuts, int(math.Round(float64(i)*float64(length)/float64(n))))
	}
	return cuts
}

// heightCuts cuts every size px; a leftover shorter than 10% of size joins the
// last piece. More than maxPieces pieces → the size is enlarged to fit.
func heightCuts(length, size, maxPieces int) (cuts []int, used int, enlarged bool) {
	used = size
	if n := (length + size - 1) / size; n > maxPieces {
		used = (length + maxPieces - 1) / maxPieces
		enlarged = true
	}
	for p := used; p < length; p += used {
		if length-p < max(1, used/10) {
			break
		}
		cuts = append(cuts, p)
	}
	return cuts, used, enlarged
}

// flatLines reports, for every line along the cut direction (rows for a
// vertical slice, columns for a horizontal one), whether it is a flat band:
// its pixels (composited over white) sit very close to the line's own mean.
// lineStats measures every line across the cut direction: whether it is flat
// (near-uniform), its mean colour, and the colour of its two outer margins
// (first / last 3% of the line) — the margin is the section background for
// content lines, which tells a background gap from a real separator.
type lineStats struct {
	flat   []bool
	mean   [][3]float64
	margin [][3]float64
}

func flatLines(img *image.NRGBA, horizontal bool) []bool { return measureLines(img, horizontal).flat }

func measureLines(img *image.NRGBA, horizontal bool) lineStats {
	W, H := img.Rect.Dx(), img.Rect.Dy()
	length, across := H, W
	if horizontal {
		length, across = W, H
	}
	out := make([]bool, length)
	st := lineStats{flat: out, mean: make([][3]float64, length), margin: make([][3]float64, length)}
	edge := max(1, across*3/100)
	vals := make([][3]float64, across)
	for l := 0; l < length; l++ {
		var sum [3]float64
		for a := 0; a < across; a++ {
			x, y := a, l
			if horizontal {
				x, y = l, a
			}
			i := img.PixOffset(img.Rect.Min.X+x, img.Rect.Min.Y+y)
			p := img.Pix[i : i+4 : i+4]
			al := float64(p[3]) / 255
			for c := 0; c < 3; c++ {
				v := float64(p[c])*al + 255*(1-al) // Composite transparent pixels against white for analysis.
				vals[a][c] = v
				sum[c] += v
			}
		}
		n := float64(across)
		mean := [3]float64{sum[0] / n, sum[1] / n, sum[2] / n}
		st.mean[l] = mean
		var mg [3]float64
		for a := 0; a < edge; a++ {
			for c := 0; c < 3; c++ {
				mg[c] += vals[a][c] + vals[across-1-a][c]
			}
		}
		for c := 0; c < 3; c++ {
			mg[c] /= float64(2 * edge)
		}
		st.margin[l] = mg
		var sq float64
		outliers := 0
		for _, v := range vals {
			d := math.Max(math.Abs(v[0]-mean[0]), math.Max(math.Abs(v[1]-mean[1]), math.Abs(v[2]-mean[2])))
			sq += d * d
			if d > 18 {
				outliers++
			}
		}
		// Allow low JPEG noise and up to 0.5% outliers.
		out[l] = math.Sqrt(sq/n) <= 4 && float64(outliers) <= 0.005*n
	}
	return st
}

func colorDist(a, b [3]float64) float64 {
	return math.Sqrt((a[0]-b[0])*(a[0]-b[0]) + (a[1]-b[1])*(a[1]-b[1]) + (a[2]-b[2])*(a[2]-b[2]))
}

// separatorBands keeps the flat runs that really separate sections and picks
// where to cut in each. A run that has the same colour as the background
// (margins) of the content right above AND below is just empty space inside one
// section (between a heading and a photo on a plain backdrop) — cutting there
// would split a section and double the downstream work. A run that differs from
// the background on at least one side is a separator; when it mixes colours
// (section-1 backdrop → white gutter → section-2 backdrop) the cut goes in the
// sub-band that differs from both sides.
func separatorBands(st lineStats, minGap int) []sliceBand {
	const diff = 40.0
	length := len(st.flat)
	marginNear := func(from, step int) ([3]float64, bool) {
		for i, n := from, 0; i >= 0 && i < length && n < 240; i, n = i+step, n+1 {
			if !st.flat[i] {
				return st.margin[i], true
			}
		}
		return [3]float64{}, false
	}
	var out []sliceBand
	for i := 0; i < length; {
		if !st.flat[i] {
			i++
			continue
		}
		j := i
		for j < length && st.flat[j] {
			j++
		}
		if j-i >= minGap && i > 0 && j < length { // Whitespace touching the top or bottom counts as a page margin.
			above, okA := marginNear(i-1, -1)
			below, okB := marginNear(j, 1)
			// Group this whitespace into bands by color.
			type sub struct {
				start, end int
				col        [3]float64
			}
			var subs []sub
			for k := i; k < j; {
				e := k + 1
				for e < j && colorDist(st.mean[e], st.mean[k]) <= 24 {
					e++
				}
				subs = append(subs, sub{k, e, st.mean[(k+e)/2]})
				k = e
			}
			best, bestScore, separator := -1, -1.0, false
			for si, sb := range subs {
				dA, dB := diff+1, diff+1
				if okA {
					dA = colorDist(sb.col, above)
				}
				if okB {
					dB = colorDist(sb.col, below)
				}
				if dA > diff || dB > diff {
					separator = true
				}
				// Prefer a band that contrasts with both sides. Break ties by width.
				score := math.Min(dA, dB) + float64(sb.end-sb.start)/1000
				if score > bestScore {
					best, bestScore = si, score
				}
			}
			if separator {
				b := subs[best]
				if b.end-b.start < 4 { // For narrow transition bands, cut at the center of the entire gap.
					out = append(out, sliceBand{i, j})
				} else {
					out = append(out, sliceBand{b.start, b.end})
				}
			}
		}
		i = j
	}
	return out
}

type sliceBand struct{ start, end int } // [start, end)

// autoCuts cuts in the middle of every flat band at least minGap long that does
// not touch the image edge, then merges pieces shorter than max(150px, 8%) into
// a neighbour (dropping the cut on the shorter band) and caps the piece count.
func autoCuts(st lineStats, minGap, maxPieces int) (cuts []int, bands int) {
	length := len(st.flat)
	found := separatorBands(st, minGap)
	bands = len(found)
	if bands == 0 {
		return nil, 0
	}
	type cut struct{ pos, strength int }
	cs := make([]cut, len(found))
	for i, b := range found {
		cs[i] = cut{(b.start + b.end) / 2, b.end - b.start}
	}
	minLen := max(150, int(math.Round(0.08*float64(length))))
	pieceLen := func(i int) int { // piece i lies between cut i-1 and cut i
		lo, hi := 0, length
		if i > 0 {
			lo = cs[i-1].pos
		}
		if i < len(cs) {
			hi = cs[i].pos
		}
		return hi - lo
	}
	for len(cs) > 0 {
		// Merge an undersized section with a neighbor by dropping the weaker cut at the narrower gap.
		short, sl := -1, length+1
		for i := 0; i <= len(cs); i++ {
			if l := pieceLen(i); l < sl {
				short, sl = i, l
			}
		}
		if sl >= minLen && len(cs)+1 <= maxPieces {
			break
		}
		drop := -1
		if sl < minLen {
			switch {
			case short == 0:
				drop = 0
			case short == len(cs):
				drop = len(cs) - 1
			case cs[short-1].strength <= cs[short].strength:
				drop = short - 1
			default:
				drop = short
			}
		} else {
			// Remove the weakest cut when there are too many sections.
			drop = 0
			for i := range cs {
				if cs[i].strength < cs[drop].strength {
					drop = i
				}
			}
		}
		cs = append(cs[:drop], cs[drop+1:]...)
	}
	for _, c := range cs {
		cuts = append(cuts, c.pos)
	}
	sort.Ints(cuts)
	return cuts, bands
}

// SliceRanges plans the cuts for img: the returned rectangles are in order
// (top → bottom, or left → right) and cover the whole image.
func SliceRanges(img *image.NRGBA, opt SliceOptions) ([]image.Rectangle, SliceInfo, error) {
	opt = opt.normalize()
	W, H := img.Rect.Dx(), img.Rect.Dy()
	if W <= 0 || H <= 0 {
		return nil, SliceInfo{}, errors.New("图片无法读取")
	}
	length := H
	if opt.Horizontal {
		length = W
	}
	info := SliceInfo{Mode: opt.Mode}
	var cuts []int
	switch opt.Mode {
	case "grid2", "grid3":
		n := 2
		if opt.Mode == "grid3" {
			n = 3
		}
		if min(W, H) < n || n*n > opt.MaxPieces {
			return nil, info, fmt.Errorf("拆分 %d×%d 宫格需要宽高至少 %d 像素，输出上限至少 %d 张", n, n, n, n*n)
		}
		// Adjacent cells share a boundary even when a side has an odd pixel count.
		rects := make([]image.Rectangle, 0, n*n)
		for y := 0; y < n; y++ {
			for x := 0; x < n; x++ {
				r := image.Rect(x*W/n, y*H/n, (x+1)*W/n, (y+1)*H/n)
				rects = append(rects, r.Add(img.Rect.Min))
			}
		}
		return rects, info, nil
	case "height":
		cuts, info.Size, info.Enlarged = heightCuts(length, opt.Size, opt.MaxPieces)
	case "auto":
		cuts, info.Bands = autoCuts(measureLines(img, opt.Horizontal), opt.MinGap, opt.MaxPieces)
		if len(cuts) == 0 {
			info.Mode, info.Fallback = "count", true
			cuts = equalCuts(length, opt.Count)
		}
	default:
		if length < sliceMinCount {
			return nil, info, fmt.Errorf("图片太小（%d px），不能再切", length)
		}
		cuts = equalCuts(length, opt.Count)
	}
	var rects []image.Rectangle
	prev := 0
	for _, c := range append(cuts, length) {
		if c <= prev {
			continue
		}
		r := image.Rect(0, prev, W, c)
		if opt.Horizontal {
			r = image.Rect(prev, 0, c, H)
		}
		rects = append(rects, r.Add(img.Rect.Min))
		prev = c
	}
	return rects, info, nil
}

// Grid tiles preserve the decoded pixels. Existing strip modes use JPEG q92
// for opaque images and PNG for images with transparency.
func (s *Service) SliceImage(ref string, opt SliceOptions, subdir string) ([]*StoredFile, SliceInfo, error) {
	// Read CDN originals once, and check dimensions on the same bytes we decode.
	raw, _, err := s.ReadBytes(ref)
	if err != nil {
		return nil, SliceInfo{}, err
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(raw))
	w, h := cfg.Width, cfg.Height
	if err != nil || w <= 0 || h <= 0 {
		return nil, SliceInfo{}, errors.New("图片无法读取（演示占位图或不支持的格式不能做像素处理）")
	}
	if w > sliceMaxPixels/h {
		return nil, SliceInfo{}, fmt.Errorf("图片太大（%d×%d），切图最多支持 4000 万像素", w, h)
	}
	src, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return nil, SliceInfo{}, fmt.Errorf("图片无法读取：%w", err)
	}
	grid := opt.Mode == "grid2" || opt.Mode == "grid3"
	img, _ := src.(*image.NRGBA)
	if !grid {
		img = toNRGBA(src, 0, 0)
	} else if img == nil {
		// Avoid the 4096px resizing applied to ordinary image adjustments.
		img = image.NewNRGBA(src.Bounds())
		draw.Draw(img, img.Rect, src, src.Bounds().Min, draw.Src)
	}
	rects, info, err := SliceRanges(img, opt)
	if err != nil {
		return nil, info, err
	}
	info.Transparent = hasAlpha(img)
	files := make([]*StoredFile, 0, len(rects))
	for i, r := range rects {
		piece := img.SubImage(r)
		var buf bytes.Buffer
		name := fmt.Sprintf("slice_%02d", i+1)
		var sf *StoredFile
		if grid || info.Transparent {
			if err := png.Encode(&buf, piece); err != nil {
				return nil, info, err
			}
			sf, err = s.SaveBytes(buf.Bytes(), "png", "image/png", name+".png", subdir)
		} else {
			if err := jpeg.Encode(&buf, piece, &jpeg.Options{Quality: 92}); err != nil {
				return nil, info, err
			}
			sf, err = s.SaveBytes(buf.Bytes(), "jpg", "image/jpeg", name+".jpg", subdir)
		}
		if err != nil {
			for _, f := range files {
				s.DeleteByURL(f.URL)
			}
			return nil, info, err
		}
		files = append(files, sf)
	}
	return files, info, nil
}

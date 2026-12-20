package storage

import (
	"bytes"
	"errors"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"math"
	"sort"

	xdraw "golang.org/x/image/draw"
)

// For models without alpha output, request a subject on a solid green or blue screen.
// Sample the screen color along the border and remove it to produce a transparent PNG.

// CutoutResult is a keyed (transparent) image plus where its opaque content
// sits relative to the frame it was fitted to (0..1).
type CutoutResult struct {
	File *StoredFile
	Box  [4]float64
}

// ScreenColorFor picks the chroma-key colour to ask the model for: green,
// unless the source itself is fairly green (plants, green clothes), then blue.
func (s *Service) ScreenColorFor(ref string) string {
	defer holdBuffer(inputBuffers)()
	raw, _, err := s.ReadBytes(ref)
	if err != nil {
		return "green"
	}
	src, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return "green"
	}
	b := src.Bounds()
	step := max(1, max(b.Dx(), b.Dy())/160)
	total, green := 0, 0
	for y := b.Min.Y; y < b.Max.Y; y += step {
		for x := b.Min.X; x < b.Max.X; x += step {
			r, g, bl, _ := src.At(x, y).RGBA()
			r8, g8, b8 := int(r>>8), int(g>>8), int(bl>>8)
			total++
			if g8 > r8+35 && g8 > b8+35 {
				green++
			}
		}
	}
	if total > 0 && float64(green)/float64(total) > 0.06 {
		return "blue"
	}
	return "green"
}

// KeyToCutout removes a flat backdrop from ref and saves a transparent PNG.
// When fitW/fitH are set the image is first scaled to exactly that size (so a
// layer lines up with the original photo). When crop is true the result is
// trimmed to its opaque content and Box tells where it was.
func (s *Service) KeyToCutout(ref string, fitW, fitH int, crop bool, subdir string) (*CutoutResult, error) {
	raw, _, err := s.ReadBytes(ref)
	if err != nil {
		return nil, err
	}
	src, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	img := toNRGBA(src, fitW, fitH)
	if !hasTransparentBorder(img) {
		keyBackdrop(img)
	}
	box := [4]float64{0, 0, 1, 1}
	out := img
	// Full-frame cutouts must contain both a visible subject and cleared background.
	if !crop {
		if img.Opaque() {
			return nil, errors.New("未识别到可移除的背景")
		}
		visible := false
		for i := 3; i < len(img.Pix); i += 4 {
			if img.Pix[i] > 10 {
				visible = true
				break
			}
		}
		if !visible {
			return nil, errors.New("抠图结果为空")
		}
	}
	if crop {
		if img.Opaque() {
			return nil, errors.New("未识别到可移除的背景")
		}
		r, ok := opaqueBounds(img, 10)
		if !ok {
			return nil, errors.New("抠图结果为空")
		}
		pad := 2
		r = image.Rect(max(0, r.Min.X-pad), max(0, r.Min.Y-pad), min(img.Rect.Dx(), r.Max.X+pad), min(img.Rect.Dy(), r.Max.Y+pad))
		W, H := float64(img.Rect.Dx()), float64(img.Rect.Dy())
		box = [4]float64{float64(r.Min.X) / W, float64(r.Min.Y) / H, float64(r.Max.X) / W, float64(r.Max.Y) / H}
		out = image.NewNRGBA(image.Rect(0, 0, r.Dx(), r.Dy()))
		xdraw.Draw(out, out.Rect, img, r.Min, xdraw.Src)
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, out); err != nil {
		return nil, err
	}
	sf, err := s.SaveBytes(buf.Bytes(), "png", "image/png", "cutout.png", subdir)
	if err != nil {
		return nil, err
	}
	return &CutoutResult{File: sf, Box: box}, nil
}

// FitToFile scales ref to exactly w×h (stretching slightly if the aspect
// differs) and saves it as PNG. Used to align generated layers with the source.
func (s *Service) FitToFile(ref string, w, h int, subdir string) (*StoredFile, error) {
	raw, _, err := s.ReadBytes(ref)
	if err != nil {
		return nil, err
	}
	src, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	img := toNRGBA(src, w, h)
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		return nil, err
	}
	return s.SaveBytes(buf.Bytes(), "png", "image/png", "layer.png", subdir)
}

func toNRGBA(src image.Image, w, h int) *image.NRGBA {
	if yc, ok := src.(*image.YCbCr); ok {
		if n := ycbcrToNRGBA(yc); n != nil {
			src = n
		}
	}
	b := src.Bounds()
	if w <= 0 || h <= 0 {
		w, h = b.Dx(), b.Dy()
	}
	// Limit the long edge to 4096 px to keep per-pixel work bounded.
	if w > 4096 || h > 4096 {
		scale := 4096 / math.Max(float64(w), float64(h))
		w, h = max(1, int(float64(w)*scale)), max(1, int(float64(h)*scale))
	}
	dst := image.NewNRGBA(image.Rect(0, 0, w, h))
	if w == b.Dx() && h == b.Dy() {
		xdraw.Draw(dst, dst.Rect, src, b.Min, xdraw.Src)
	} else {
		xdraw.CatmullRom.Scale(dst, dst.Rect, src, b, xdraw.Src, nil)
	}
	return dst
}

func hasTransparentBorder(img *image.NRGBA) bool {
	W, H := img.Rect.Dx(), img.Rect.Dy()
	clear := 0
	n := 0
	for x := 0; x < W; x += max(1, W/64) {
		for _, y := range []int{0, H - 1} {
			n++
			if img.NRGBAAt(x, y).A < 200 {
				clear++
			}
		}
	}
	return n > 0 && float64(clear)/float64(n) > 0.5
}

// keyBackdrop estimates the backdrop colour from the border, flood-fills the
// connected background, gives it a soft alpha by colour distance and removes
// the backdrop colour spill from the semi-transparent edge pixels.
func keyBackdrop(img *image.NRGBA) {
	W, H := img.Rect.Dx(), img.Rect.Dy()
	if W < 4 || H < 4 {
		return
	}
	key := borderMedian(img)
	const t0, t1 = 38.0, 118.0
	dist := func(c color.NRGBA) float64 {
		dr, dg, db := float64(c.R)-key[0], float64(c.G)-key[1], float64(c.B)-key[2]
		return math.Sqrt(dr*dr + dg*dg + db*db)
	}
	// Generated green or blue screens can vary in brightness inside gaps. A color like (40,200,30) may be far from the median edge color.
	// Use the screen channel's lead over the other two for seeding, region growth and soft alpha.
	greenKey := key[1] > key[0]+30 && key[1] > key[2]+30
	blueKey := key[2] > key[0]+30 && key[2] > key[1]+30
	screenness := func(c color.NRGBA) float64 {
		r, g, b := float64(c.R), float64(c.G), float64(c.B)
		switch {
		case greenKey:
			return g - math.Max(r, b)
		case blueKey:
			return b - math.Max(r, g)
		}
		return 0
	}
	chroma := greenKey || blueKey
	alphaOf := func(c color.NRGBA) float64 {
		a := smooth((dist(c) - t0) / (t1 - t0))
		if chroma {
			a = math.Min(a, 1-smooth((screenness(c)-25)/(105-25)))
		}
		return a
	}
	visited := make([]bool, W*H)
	alpha := make([]float64, W*H)
	for i := range alpha {
		alpha[i] = 1
	}
	stack := make([]int, 0, W*2+H*2)
	push := func(x, y int) {
		i := y*W + x
		if visited[i] {
			return
		}
		if c := img.NRGBAAt(x, y); dist(c) >= t1 && (!chroma || screenness(c) < 45) {
			return
		}
		visited[i] = true
		stack = append(stack, i)
	}
	for x := 0; x < W; x++ {
		push(x, 0)
		push(x, H-1)
	}
	for y := 0; y < H; y++ {
		push(0, y)
		push(W-1, y)
	}
	for len(stack) > 0 {
		i := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		x, y := i%W, i/W
		alpha[i] = alphaOf(img.NRGBAAt(x, y))
		if x > 0 {
			push(x-1, y)
		}
		if x < W-1 {
			push(x+1, y)
		}
		if y > 0 {
			push(x, y-1)
		}
		if y < H-1 {
			push(x, y+1)
		}
	}
	// Enclosed gaps between an arm and the body or between curls and braids have no path to the border. Use nearly pure screen pixels
	// as interior seeds and apply the same soft growth threshold as at the edges to remove the gap and suppress spill around fine hair.
	// Similar colors on a subject, such as a green sweater, lack pure screen seeds and remain intact.
	for y := 0; y < H; y++ {
		for x := 0; x < W; x++ {
			i := y*W + x
			c := img.NRGBAAt(x, y)
			if !visited[i] && (dist(c) < t0*0.8 || (chroma && screenness(c) > 105)) {
				visited[i] = true
				stack = append(stack, i)
			}
		}
	}
	for len(stack) > 0 {
		i := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		x, y := i%W, i/W
		alpha[i] = alphaOf(img.NRGBAAt(x, y))
		if x > 0 {
			push(x-1, y)
		}
		if x < W-1 {
			push(x+1, y)
		}
		if y > 0 {
			push(x, y-1)
		}
		if y < H-1 {
			push(x, y+1)
		}
	}
	// Suppress reflections in the band of subject pixels next to the background too.
	// Scale the reflection band with image size. High-resolution curls may show spill across several pixels. ScreenColorFor chooses a contrasting color,
	// so suppressing that channel within the band preserves the product's own colors.
	band := dilateSet(visited, W, H, min(10, max(2, max(W, H)/250)))
	for y := 0; y < H; y++ {
		for x := 0; x < W; x++ {
			i := y*W + x
			a := alpha[i]
			c := img.NRGBAAt(x, y)
			if a <= 0.02 {
				img.SetNRGBA(x, y, color.NRGBA{})
				continue
			}
			edge := a < 1 || band[i]
			if !edge {
				continue
			}
			r, g, b := float64(c.R), float64(c.G), float64(c.B)
			if a < 1 {
				// Unmix the screen's contribution.
				r = (r - (1-a)*key[0]) / a
				g = (g - (1-a)*key[1]) / a
				b = (b - (1-a)*key[2]) / a
			}
			// Clamp the screen channel between the other two to prevent magenta or orange fringes from excessive subtraction.
			if greenKey {
				g = math.Max(math.Min(g, math.Max(r, b)), math.Min(r, b))
			} else if blueKey {
				b = math.Max(math.Min(b, math.Max(r, g)), math.Min(r, g))
			}
			img.SetNRGBA(x, y, color.NRGBA{R: clamp8(r), G: clamp8(g), B: clamp8(b), A: clamp8(a * 255)})
		}
	}
}

// dilateSet marks every pixel within r (square neighbourhood) of a set pixel, via a summed-area table.
func dilateSet(set []bool, W, H, r int) []bool {
	sum := make([]int32, (W+1)*(H+1))
	for y := 0; y < H; y++ {
		var row int32
		for x := 0; x < W; x++ {
			if set[y*W+x] {
				row++
			}
			sum[(y+1)*(W+1)+x+1] = sum[y*(W+1)+x+1] + row
		}
	}
	out := make([]bool, W*H)
	for y := 0; y < H; y++ {
		y0, y1 := max(0, y-r), min(H, y+r+1)
		for x := 0; x < W; x++ {
			x0, x1 := max(0, x-r), min(W, x+r+1)
			if sum[y1*(W+1)+x1]-sum[y0*(W+1)+x1]-sum[y1*(W+1)+x0]+sum[y0*(W+1)+x0] > 0 {
				out[y*W+x] = true
			}
		}
	}
	return out
}

func nearVisited(visited []bool, W, H, x, y int) bool {
	for dy := -2; dy <= 2; dy++ {
		for dx := -2; dx <= 2; dx++ {
			nx, ny := x+dx, y+dy
			if nx >= 0 && ny >= 0 && nx < W && ny < H && visited[ny*W+nx] {
				return true
			}
		}
	}
	return false
}

func borderMedian(img *image.NRGBA) [3]float64 {
	W, H := img.Rect.Dx(), img.Rect.Dy()
	var rs, gs, bs []int
	add := func(x, y int) {
		c := img.NRGBAAt(x, y)
		rs, gs, bs = append(rs, int(c.R)), append(gs, int(c.G)), append(bs, int(c.B))
	}
	for x := 0; x < W; x += max(1, W/200) {
		add(x, 1)
		add(x, H-2)
	}
	for y := 0; y < H; y += max(1, H/200) {
		add(1, y)
		add(W-2, y)
	}
	med := func(v []int) float64 {
		sort.Ints(v)
		return float64(v[len(v)/2])
	}
	return [3]float64{med(rs), med(gs), med(bs)}
}

func opaqueBounds(img *image.NRGBA, minAlpha uint8) (image.Rectangle, bool) {
	W, H := img.Rect.Dx(), img.Rect.Dy()
	x0, y0, x1, y1 := W, H, -1, -1
	for y := 0; y < H; y++ {
		for x := 0; x < W; x++ {
			if img.NRGBAAt(x, y).A > minAlpha {
				x0, y0 = min(x0, x), min(y0, y)
				x1, y1 = max(x1, x), max(y1, y)
			}
		}
	}
	if x1 < x0 || y1 < y0 {
		return image.Rectangle{}, false
	}
	return image.Rect(x0, y0, x1+1, y1+1), true
}

func smooth(t float64) float64 {
	t = math.Max(0, math.Min(1, t))
	return t * t * (3 - 2*t)
}

func clamp8(v float64) uint8 {
	return uint8(math.Max(0, math.Min(255, math.Round(v))))
}

// CompositeLocked pastes the locked region of the original photo back over a
// generated result: result and original are scaled to w×h, the lock mask's
// alpha is eroded (the generated image keeps the boundary zone — hairline,
// wisps over the face — where it already blends with the new content) and
// feathered, then original pixels replace the result inside it. Used by talent replacement
// so the product (wig / outfit) keeps its exact texture and colour.
func (s *Service) CompositeLocked(resultRef, origRef, maskRef string, w, h int, subdir string) (*StoredFile, error) {
	load := func(ref string) (*image.NRGBA, error) {
		raw, _, err := s.ReadBytes(ref)
		if err != nil {
			return nil, err
		}
		img, _, err := image.Decode(bytes.NewReader(raw))
		if err != nil {
			return nil, err
		}
		return toNRGBA(img, w, h), nil
	}
	res, err := load(resultRef)
	if err != nil {
		return nil, err
	}
	orig, err := load(origRef)
	if err != nil {
		return nil, err
	}
	mask, err := load(maskRef)
	if err != nil {
		return nil, err
	}
	W, H := res.Rect.Dx(), res.Rect.Dy()
	if orig.Rect.Dx() != W || mask.Rect.Dx() != W {
		return nil, errors.New("锁定图层尺寸不一致")
	}
	alpha := maskOf(mask)
	covered := 0
	for i := range alpha {
		if alpha[i] > 0.5 {
			covered++
		}
	}
	if covered < W*H/200 {
		return nil, errors.New("锁定区域为空")
	}
	// Erode further to retain the product core and leave hairlines and hair over clothing to the generated image. This avoids carrying over source skin and clothing colors.
	r := max(3, min(W, H)/55)
	alpha = erode(alpha, W, H, r)
	feather := max(2, r*3/4)
	alpha = boxBlur(boxBlur(alpha, W, H, feather), W, H, feather)
	out := image.NewNRGBA(image.Rect(0, 0, W, H))
	for i, a := range alpha {
		for c := 0; c < 3; c++ {
			o := float64(orig.Pix[i*4+c])
			g := float64(res.Pix[i*4+c])
			out.Pix[i*4+c] = clamp8(o*a + g*(1-a))
		}
		out.Pix[i*4+3] = 255
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, out, &jpeg.Options{Quality: 95}); err != nil {
		return nil, err
	}
	return s.SaveBytes(buf.Bytes(), "jpg", "image/jpeg", "locked.jpg", subdir)
}

// erode shrinks the mask: each value becomes the minimum in a (2r+1) square.
func erode(a []float64, W, H, r int) []float64 {
	tmp := make([]float64, len(a))
	for y := 0; y < H; y++ {
		row := a[y*W : (y+1)*W]
		for x := 0; x < W; x++ {
			m := 1.0
			for k := max(0, x-r); k <= min(W-1, x+r); k++ {
				m = math.Min(m, row[k])
			}
			tmp[y*W+x] = m
		}
	}
	out := make([]float64, len(a))
	for x := 0; x < W; x++ {
		for y := 0; y < H; y++ {
			m := 1.0
			for k := max(0, y-r); k <= min(H-1, y+r); k++ {
				m = math.Min(m, tmp[k*W+x])
			}
			out[y*W+x] = m
		}
	}
	return out
}

// boxBlur is a separable running-sum blur with radius r.
func boxBlur(a []float64, W, H, r int) []float64 {
	tmp := make([]float64, len(a))
	for y := 0; y < H; y++ {
		sum := 0.0
		for k := -r; k <= r; k++ {
			sum += a[y*W+min(W-1, max(0, k))]
		}
		for x := 0; x < W; x++ {
			tmp[y*W+x] = sum / float64(2*r+1)
			sum += a[y*W+min(W-1, x+r+1)] - a[y*W+max(0, x-r)]
		}
	}
	out := make([]float64, len(a))
	for x := 0; x < W; x++ {
		sum := 0.0
		for k := -r; k <= r; k++ {
			sum += tmp[min(H-1, max(0, k))*W+x]
		}
		for y := 0; y < H; y++ {
			out[y*W+x] = sum / float64(2*r+1)
			sum += tmp[min(H-1, y+r+1)*W+x] - tmp[max(0, y-r)*W+x]
		}
	}
	return out
}

// Alignment measures how well two images line up (normalised cross-correlation
// of small grayscale versions, -1..1), optionally only inside a mask's opaque
// area. A generated "edit" that kept the composition scores high; one that
// re-drew the scene with a new pose or framing scores low. Used before
// pasting locked pixels back, which only works on an aligned result.
func (s *Service) Alignment(aRef, bRef, maskRef string) (float64, error) {
	return s.alignment(aRef, bRef, maskRef, nil)
}

// AlignmentWithOutput reuses the bytes read for provenance and dimensions.
func (s *Service) AlignmentWithOutput(src string, output []byte) (float64, error) {
	return s.alignment(src, "", "", output)
}

func (s *Service) alignment(aRef, bRef, maskRef string, output []byte) (float64, error) {
	const side = 96
	load := func(ref string, w, h int) (*image.NRGBA, error) {
		raw := output
		if ref != "" || raw == nil {
			var err error
			raw, _, err = s.ReadBytes(ref)
			if err != nil {
				return nil, err
			}
		}
		img, _, err := image.Decode(bytes.NewReader(raw))
		if err != nil {
			return nil, err
		}
		return toNRGBA(img, w, h), nil
	}
	first, err := load(aRef, 0, 0)
	if err != nil {
		return 0, err
	}
	W := side
	H := max(1, side*first.Rect.Dy()/max(1, first.Rect.Dx()))
	a := toNRGBA(first, W, H)
	b, err := load(bRef, W, H)
	if err != nil {
		return 0, err
	}
	var m []float64
	if maskRef != "" {
		mi, err := load(maskRef, W, H)
		if err != nil {
			return 0, err
		}
		m = maskOf(mi)
	}
	gray := func(p []uint8, i int) float64 {
		return 0.299*float64(p[i]) + 0.587*float64(p[i+1]) + 0.114*float64(p[i+2])
	}
	var sw, sa, sb float64
	for i := 0; i < W*H; i++ {
		w := 1.0
		if m != nil {
			w = m[i]
		}
		sw += w
		sa += w * gray(a.Pix, i*4)
		sb += w * gray(b.Pix, i*4)
	}
	if sw < 1 {
		return 0, errors.New("对齐区域为空")
	}
	ma, mb := sa/sw, sb/sw
	var cov, va, vb float64
	for i := 0; i < W*H; i++ {
		w := 1.0
		if m != nil {
			w = m[i]
		}
		da := gray(a.Pix, i*4) - ma
		db := gray(b.Pix, i*4) - mb
		cov += w * da * db
		va += w * da * da
		vb += w * db * db
	}
	if va < 1e-6 || vb < 1e-6 {
		return 0, nil
	}
	return cov / math.Sqrt(va*vb), nil
}

// OnScreen keeps the original pixels inside the mask and paints everything else
// flat screen colour (green / blue). The result is perfectly aligned with the
// original, so an image model asked to "fill the green areas" repaints only the
// unlocked parts (new model's face, skin, background) around the product.
func (s *Service) OnScreen(origRef, maskRef string, w, h int, screen, subdir string) (*StoredFile, error) {
	load := func(ref string) (*image.NRGBA, error) {
		raw, _, err := s.ReadBytes(ref)
		if err != nil {
			return nil, err
		}
		img, _, err := image.Decode(bytes.NewReader(raw))
		if err != nil {
			return nil, err
		}
		return toNRGBA(img, w, h), nil
	}
	orig, err := load(origRef)
	if err != nil {
		return nil, err
	}
	mask, err := load(maskRef)
	if err != nil {
		return nil, err
	}
	key := [3]float64{0, 255, 0}
	if screen == "blue" {
		key = [3]float64{0, 0, 255}
	}
	W, H := orig.Rect.Dx(), orig.Rect.Dy()
	m := maskOf(mask)
	out := image.NewNRGBA(image.Rect(0, 0, W, H))
	for i := 0; i < W*H; i++ {
		a := m[i]
		for c := 0; c < 3; c++ {
			out.Pix[i*4+c] = clamp8(float64(orig.Pix[i*4+c])*a + key[c]*(1-a))
		}
		out.Pix[i*4+3] = 255
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, out); err != nil {
		return nil, err
	}
	return s.SaveBytes(buf.Bytes(), "png", "image/png", "onscreen.png", subdir)
}

// InputIgnored reports whether a generated image's C2PA provenance proves the
// model never received an input image. Google image models sign every output
// with a C2PA manifest; when references were used, the "Created by Google
// Generative AI" claim lists them as ingredients with relationship "inputTo".
// A manifest without any inputTo ingredient means the request reached the
// model as plain text-to-image (the reference was dropped upstream).
// Returns false when the image carries no Google provenance (unknown).
func (s *Service) InputIgnored(ref string) bool {
	raw, _, err := s.ReadBytes(ref)
	return err == nil && inputIgnored(raw)
}

func (s *Service) InspectEdit(ref string) (raw []byte, width, height int, dropped bool) {
	raw, _, err := s.ReadBytes(ref)
	if err != nil {
		return nil, 0, 0, false
	}
	width, height = probeImageSize(raw)
	return raw, width, height, inputIgnored(raw)
}

func inputIgnored(raw []byte) bool {
	if !bytes.Contains(raw, []byte("c2pa")) || !bytes.Contains(raw, []byte("Created by Google Generative AI")) {
		return false
	}
	return !bytes.Contains(raw, []byte("inputTo"))
}

package storage

import (
	"bytes"
	"encoding/binary"
	"hash/crc32"
	"image"
	"image/color"
	"image/png"
	"strings"
	"testing"
)

// sectionsImage is a synthetic detail page: textured coloured sections (rows are
// not flat) separated by solid white bands of bandH px.
func sectionsImage(w int, sections []int, bandH int, cols []color.NRGBA) *image.NRGBA {
	h := bandH * (len(sections) - 1)
	for _, s := range sections {
		h += s
	}
	img := solid(w, h, color.NRGBA{255, 255, 255, 255})
	y := 0
	for i, sh := range sections {
		c := cols[i%len(cols)]
		for yy := y; yy < y+sh; yy++ {
			for x := 0; x < w; x++ {
				d := uint8((x*7 + yy*3) % 60) // Every row contains texture.
				img.SetNRGBA(x, yy, color.NRGBA{c.R - min(c.R, d), c.G - min(c.G, d/2), c.B - min(c.B, d/3), 255})
			}
		}
		y += sh + bandH
	}
	return img
}

var sectionCols = []color.NRGBA{{220, 60, 40, 255}, {40, 170, 90, 255}, {240, 160, 30, 255}, {30, 120, 200, 255}}

func lengths(rects []image.Rectangle, horizontal bool) []int {
	out := make([]int, len(rects))
	for i, r := range rects {
		if horizontal {
			out[i] = r.Dx()
		} else {
			out[i] = r.Dy()
		}
	}
	return out
}

func TestSliceCountAndHeight(t *testing.T) {
	img := solid(300, 1000, color.NRGBA{200, 200, 200, 255})
	rects, info, err := SliceRanges(img, SliceOptions{})
	if err != nil {
		t.Fatal(err)
	}
	// Default to four equal sections with continuous coverage.
	if info.Mode != "count" || len(rects) != 4 || rects[0].Min.Y != 0 || rects[3].Max.Y != 1000 || rects[1].Min.Y != rects[0].Max.Y || rects[2].Dx() != 300 {
		t.Fatalf("count default: %v %+v", rects, info)
	}
	if rects, _, _ := SliceRanges(img, SliceOptions{Count: 3}); len(rects) != 3 || rects[0].Dy() != 333 || rects[1].Dy() != 334 {
		t.Fatalf("count 3: %v", rects)
	}
	// Clamp count to 2–14.
	if rects, _, _ := SliceRanges(img, SliceOptions{Count: 1}); len(rects) != 2 {
		t.Fatalf("count clamps to 2: %d", len(rects))
	}
	if rects, _, _ := SliceRanges(img, SliceOptions{Count: 50}); len(rects) != 14 {
		t.Fatalf("count clamps to 14: %d", len(rects))
	}
	// A 1000 px image at height 300 splits into 300, 300, 300 and 100.
	rects, info, _ = SliceRanges(img, SliceOptions{Mode: "height", Size: 300})
	if got := lengths(rects, false); len(got) != 4 || got[0] != 300 || got[3] != 100 || info.Mode != "height" || info.Size != 300 || info.Enlarged {
		t.Fatalf("height 300: %v %+v", got, info)
	}
	// Merge a remainder under 10% into the last section (1000 = 4 × 245 + 20).
	if got := lengths(must(SliceRanges(img, SliceOptions{Mode: "height", Size: 245})), false); len(got) != 4 || got[3] != 265 {
		t.Fatalf("short remainder should join the last piece: %v", got)
	}
	// Enforce a minimum height of 200 and increase it as needed to respect the section count limit.
	tall := solid(100, 6000, color.NRGBA{0, 0, 0, 255})
	rects, info, _ = SliceRanges(tall, SliceOptions{Mode: "height", Size: 50, MaxPieces: 10})
	if len(rects) != 10 || !info.Enlarged || info.Size != 600 {
		t.Fatalf("height capped by max pieces: %d %+v", len(rects), info)
	}
	// Slice horizontally into vertical strips from left to right.
	wide := solid(1200, 200, color.NRGBA{10, 10, 10, 255})
	rects, _, _ = SliceRanges(wide, SliceOptions{Horizontal: true, Count: 3})
	if len(rects) != 3 || rects[0] != image.Rect(0, 0, 400, 200) || rects[2] != image.Rect(800, 0, 1200, 200) {
		t.Fatalf("horizontal: %v", rects)
	}
}

func must(r []image.Rectangle, _ SliceInfo, err error) []image.Rectangle {
	if err != nil {
		panic(err)
	}
	return r
}

func TestSliceAutoFindsWhiteBands(t *testing.T) {
	// Separate three 400 px sections at the centers of their 40 px white gaps.
	img := sectionsImage(300, []int{400, 400, 400}, 40, sectionCols)
	rects, info, err := SliceRanges(img, SliceOptions{Mode: "auto"})
	if err != nil {
		t.Fatal(err)
	}
	got := lengths(rects, false)
	if info.Mode != "auto" || info.Fallback || info.Bands != 2 || len(got) != 3 {
		t.Fatalf("auto: %v %+v", got, info)
	}
	// Place the cut in the middle of the gap at 400 + 20.
	if rects[0].Max.Y != 420 || rects[1].Max.Y != 860 || rects[2].Max.Y != 1280 {
		t.Fatalf("cuts should sit in the middle of the bands: %v", rects)
	}
	// Ignore gaps below min_gap and fall back to equal sections if none qualify.
	thin := sectionsImage(300, []int{400, 400, 400}, 8, sectionCols)
	rects, info, _ = SliceRanges(thin, SliceOptions{Mode: "auto", Count: 3})
	if !info.Fallback || info.Mode != "count" || len(rects) != 3 {
		t.Fatalf("thin bands should fall back to equal pieces: %d %+v", len(rects), info)
	}
	// Merge small fragments under the 150 px or 8% threshold. Keep the 60 px block within section two.
	img = sectionsImage(300, []int{500, 60, 440, 500}, 30, sectionCols)
	rects, info, _ = SliceRanges(img, SliceOptions{Mode: "auto"})
	if got := lengths(rects, false); len(got) != 3 || info.Bands != 3 {
		t.Fatalf("short piece should merge into a neighbour: %v %+v", got, info)
	}
	// Enforce the section limit by discarding cuts at the narrowest gaps.
	many := sectionsImage(200, []int{300, 300, 300, 300, 300, 300}, 30, sectionCols)
	if rects, _, _ := SliceRanges(many, SliceOptions{Mode: "auto", MaxPieces: 4}); len(rects) != 4 {
		t.Fatalf("auto capped at max pieces: %d", len(rects))
	}
	// Detect vertical gaps when slicing horizontally.
	side := image.NewNRGBA(image.Rect(0, 0, img.Rect.Dy(), 300))
	for y := 0; y < img.Rect.Dy(); y++ {
		for x := 0; x < 300; x++ {
			side.SetNRGBA(y, x, img.NRGBAAt(x, y))
		}
	}
	if rects, _, _ := SliceRanges(side, SliceOptions{Mode: "auto", Horizontal: true}); len(rects) != 3 || rects[0].Dy() != 300 {
		t.Fatalf("horizontal auto: %v", rects)
	}
}

func TestGridSlicePreservesPixelOrder(t *testing.T) {
	// Odd dimensions and a non-zero origin exercise boundaries between cells.
	img := image.NewNRGBA(image.Rect(11, 13, 22, 20))
	for _, tc := range []struct {
		mode string
		n    int
	}{{"grid2", 2}, {"grid3", 3}} {
		n := tc.n
		rects, info, err := SliceRanges(img, SliceOptions{Mode: tc.mode, Count: 7, Horizontal: true})
		if err != nil || len(rects) != n*n || info.Mode != tc.mode {
			t.Fatalf("%s: %v, %+v, %v", tc.mode, rects, info, err)
		}
		for i, r := range rects {
			x, y := i%n, i/n
			want := image.Rect(11+x*11/n, 13+y*7/n, 11+(x+1)*11/n, 13+(y+1)*7/n)
			if r != want {
				t.Fatalf("%s cell %d: %v, want %v", tc.mode, i, r, want)
			}
		}
		if _, _, err = SliceRanges(img, SliceOptions{Mode: tc.mode, MaxPieces: n*n - 1}); err == nil {
			t.Fatal("output limit ignored")
		}
	}
	if _, _, err := SliceRanges(solid(2, 9, color.NRGBA{}), SliceOptions{Mode: "grid3"}); err == nil {
		t.Fatal("accepted an empty column")
	}
}

func TestSliceImageStoresPieces(t *testing.T) {
	s := New(t.TempDir(), 20<<20)
	save := func(img image.Image) string {
		var buf bytes.Buffer
		if err := png.Encode(&buf, img); err != nil {
			t.Fatal(err)
		}
		sf, err := s.SaveBytes(buf.Bytes(), "png", "image/png", "long.png", "uploads")
		if err != nil {
			t.Fatal(err)
		}
		return sf.URL
	}
	// Grid tiles are PNG even for opaque input. Avoid scaling long edges to 4096px.
	grid := solid(4101, 9, color.NRGBA{22, 88, 200, 255})
	grid.SetNRGBA(4100, 8, color.NRGBA{77, 121, 171, 255})
	tiles, gridInfo, err := s.SliceImage(save(grid), SliceOptions{Mode: "grid2"}, "generated")
	if err != nil || len(tiles) != 4 || gridInfo.Transparent || tiles[3].Width != 2051 || tiles[3].Height != 5 {
		t.Fatalf("grid tiles: %v, %+v, %v", tiles, gridInfo, err)
	}
	last, err := s.LoadImage(tiles[3].URL)
	if err != nil || !strings.HasSuffix(tiles[3].URL, ".png") || last.NRGBAAt(2050, 4) != grid.NRGBAAt(4100, 8) {
		t.Fatalf("last pixel changed: %v", err)
	}
	// Use JPEG for opaque output.
	files, info, err := s.SliceImage(save(sectionsImage(300, []int{400, 400, 400}, 40, sectionCols)), SliceOptions{Mode: "auto"}, "generated")
	if err != nil {
		t.Fatal(err)
	}
	if len(files) != 3 || info.Mode != "auto" {
		t.Fatalf("pieces: %d %+v", len(files), info)
	}
	for i, f := range files {
		if !strings.HasSuffix(f.URL, ".jpg") || f.Width != 300 {
			t.Fatalf("piece %d: %s %d×%d", i, f.URL, f.Width, f.Height)
		}
	}
	if files[0].Height != 420 || files[1].Height != 440 || files[2].Height != 420 {
		t.Fatalf("piece heights: %d %d %d", files[0].Height, files[1].Height, files[2].Height)
	}
	out, err := s.LoadImage(files[1].URL)
	if err != nil {
		t.Fatal(err)
	}
	if c := out.NRGBAAt(150, 220); c.G < 100 || c.R > 80 { // The second section is green.
		t.Fatalf("second piece should be the green section: %v", c)
	}
	// Use PNG for transparent output.
	clear := solid(200, 600, color.NRGBA{20, 120, 200, 128})
	files, _, err = s.SliceImage(save(clear), SliceOptions{Count: 2}, "generated")
	if err != nil {
		t.Fatal(err)
	}
	if len(files) != 2 || !strings.HasSuffix(files[0].URL, ".png") || files[1].Height != 300 {
		t.Fatalf("alpha pieces: %+v", files)
	}
	// Reject images over 40 megapixels by reading the header before decoding.
	if _, _, err := s.SliceImage(s.saveHeaderOnlyPNG(t, 8000, 6000), SliceOptions{}, "generated"); err == nil || !strings.Contains(err.Error(), "4000 万像素") {
		t.Fatalf("huge image must be refused: %v", err)
	}
}

// saveHeaderOnlyPNG stores a PNG that only has a valid IHDR (enough for DecodeConfig).
func (s *Service) saveHeaderOnlyPNG(t *testing.T, w, h int) string {
	t.Helper()
	var buf bytes.Buffer
	buf.WriteString("\x89PNG\r\n\x1a\n")
	ihdr := make([]byte, 13)
	binary.BigEndian.PutUint32(ihdr[0:], uint32(w))
	binary.BigEndian.PutUint32(ihdr[4:], uint32(h))
	ihdr[8], ihdr[9] = 8, 2 // Eight-bit RGB.
	_ = binary.Write(&buf, binary.BigEndian, uint32(len(ihdr)))
	chunk := append([]byte("IHDR"), ihdr...)
	buf.Write(chunk)
	_ = binary.Write(&buf, binary.BigEndian, crc32.ChecksumIEEE(chunk))
	sf, err := s.SaveBytes(buf.Bytes(), "png", "image/png", "huge.png", "uploads")
	if err != nil {
		t.Fatal(err)
	}
	return sf.URL
}

// Large spaces inside a section share its background color. Cut only at the white bars between sections.
func TestSliceAutoIgnoresGapsInsideSections(t *testing.T) {
	img := image.NewNRGBA(image.Rect(0, 0, 750, 2700))
	fill := func(x0, y0, x1, y1 int, c color.NRGBA) {
		for y := y0; y < y1; y++ {
			for x := x0; x < x1; x++ {
				img.SetNRGBA(x, y, c)
			}
		}
	}
	fill(0, 0, 750, 2700, color.NRGBA{255, 255, 255, 255})
	cols := []color.NRGBA{{214, 120, 60, 255}, {60, 140, 120, 255}, {70, 110, 170, 255}}
	y := 0
	for _, c := range cols {
		fill(0, y, 750, y+860, c)
		fill(80, y+120, 670, y+420, color.NRGBA{245, 235, 215, 255})  // Text block.
		fill(260, y+480, 490, y+760, color.NRGBA{250, 250, 250, 255}) // Product image.
		y += 920
	}
	rects, info, err := SliceRanges(img, SliceOptions{Mode: "auto"})
	if err != nil {
		t.Fatal(err)
	}
	if len(rects) != 3 || info.Fallback {
		t.Fatalf("want 3 sections, got %d (%+v)", len(rects), info)
	}
	for i, r := range rects[:2] {
		if cut := r.Max.Y; cut < 860+920*i || cut > 920+920*i {
			t.Fatalf("cut %d at %d, want inside the white gutter %d–%d", i, cut, 860+920*i, 920+920*i)
		}
	}
}

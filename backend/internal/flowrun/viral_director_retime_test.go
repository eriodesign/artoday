package flowrun

import (
	"bytes"
	"math"
	"os/exec"
	"path/filepath"
	"slices"
	"testing"
)

// A dark foreground region travels horizontally through the centre of the
// shot. Shifting the event changes neither endpoint nor mean brightness.
func poseFixture(center int, reverse bool) []byte {
	g := bytes.Repeat([]byte{200}, 96*poseCells)
	for i := range 96 {
		t := min(1., max(0., float64(i-center+8)/16))
		if reverse {
			t = 1 - t
		}
		for row := 1; row <= 4; row++ {
			c := i*poseCells + 4*row
			g[c+1] = byte(40 + 160*t)
			g[c+2] = byte(200 - 160*t)
		}
	}
	return g
}

func TestDirectorPoseMatch(t *testing.T) {
	a, cut := poseChanges(poseFixture(44, false), 24)
	if len(cut) != 0 {
		t.Fatal("continuous movement was mistaken for a cut")
	}
	for _, test := range []struct {
		center  int
		reverse bool
		lag     int
	}{{44, false, 0}, {51, false, 7}, {37, false, -7}, {49, true, 0}} {
		b, _ := poseChanges(poseFixture(test.center, test.reverse), 24)
		_, offset := poseAnchor(a, b, timedCut{keep: 4, frames: 96}, 24)
		if offset != test.lag {
			t.Errorf("%+v: lag = %d", test, offset)
		}
	}
	still, _ := poseChanges(bytes.Repeat([]byte{90}, 96*poseCells), 24)
	if i, _ := poseAnchor(a, still, timedCut{keep: 4, frames: 96}, 24); i != 0 {
		t.Fatal("static output must not be retimed")
	}
}

func TestDirectorPoseExcludesCutsAndInvalidClocks(t *testing.T) {
	grid := bytes.Repeat([]byte{90}, 96*poseCells)
	for i := 48; i < 96; i++ {
		clear(grid[i*poseCells : i*poseCells+poseCells/2])
	}
	e, cut := poseChanges(grid, 24)
	if !slices.Equal(cut, []int{48}) || slices.ContainsFunc(e, func(v poseChange) bool { return v.power > 0 }) {
		t.Fatal("hard cuts should not become action anchors")
	}
	if safePoseSplit(timedCut{keep: 4.8, frames: 96}, 24, 32, 7) {
		t.Fatal("cumulative speed-up exceeded the allowed rate")
	}
	for _, lengths := range [][]float64{nil, {0}, {-1}, {1, .001, 2}, {math.NaN()}, {50, 72}} {
		if poseBoundaries(lengths, 24) != nil {
			t.Errorf("accepted %v", lengths)
		}
	}
	if !slices.Equal(poseBoundaries([]float64{2.02, 2.02, 2.02}, 24), []int{0, 48, 97, 145}) {
		t.Fatal("rounding each take introduces accumulated frame drift")
	}
}

func TestDirectorRetimeRenderedMovie(t *testing.T) {
	if !CanJoinVideo() {
		t.Skip("ffmpeg unavailable")
	}
	dir := t.TempDir()
	write := func(name string, center int) string {
		path := filepath.Join(dir, name+".mp4")
		cmd := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-f", "rawvideo", "-pixel_format", "gray", "-s", "4x7", "-framerate", "24", "-i", "pipe:0",
			"-f", "lavfi", "-i", "sine=duration=4:frequency=250", "-vf", "scale=96:168:flags=neighbor,format=yuv420p", "-c:v", "libx264", "-c:a", "aac", path)
		cmd.Stdin = bytes.NewReader(poseFixture(center, false))
		if b, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("%v %s", err, b)
		}
		return path
	}
	src, take := write("source", 44), write("take", 51)
	ctx := t.Context()
	c, err := probeClip(ctx, take)
	if err != nil {
		t.Fatal(err)
	}
	lengths := []float64{4}
	original := timedCut{frames: 96, keep: 4}
	clips, cuts, changed := directorRetime(ctx, src, []clipInfo{c}, []timedCut{original}, lengths, 24)
	if !changed || len(cuts) != 2 || cuts[0].frames+cuts[1].frames != 96 || cuts[0].start != 0 || cuts[0].keep != cuts[1].start || cuts[1].start+cuts[1].keep != 4 {
		t.Fatalf("expected a continuous speed change without dropping the tail: %+v", cuts)
	}
	out := filepath.Join(dir, "out.mp4")
	args, _, _ := timedJoinArgs(clips, out, cuts, 24)
	if err := encodeJoin(ctx, args, cuts, nil); err != nil {
		t.Fatal(err)
	}
	film, err := probeClip(ctx, out)
	if err != nil || !film.audio || math.Abs(film.seconds-4) > 1./24 {
		t.Fatalf("rendered %+v: %v", film, err)
	}
	before, ok := directorPoseScore(ctx, src, take, lengths, 24)
	after, verified := directorPoseScore(ctx, src, out, lengths, 24)
	if !ok || !verified || after <= before {
		t.Fatalf("before %d after %d", before, after)
	}
	if _, ok := directorPoseScore(ctx, src, out, []float64{6}, 24); ok {
		t.Fatal("missing frames cannot be verified")
	}
	if _, _, ok := directorRetime(ctx, take, []clipInfo{c}, []timedCut{original}, lengths, 24); ok {
		t.Fatal("identical footage must not be retimed")
	}
}

func TestDirectorRetimePackedShots(t *testing.T) {
	if !CanJoinVideo() {
		t.Skip("ffmpeg unavailable")
	}
	// A late movement, a hard cut, then a long unchanged shot.
	flat := bytes.Repeat([]byte{50}, 72*poseCells)
	source := append(poseFixture(44, false), flat...)
	late := append(poseFixture(51, false), flat...)
	path := filepath.Join(t.TempDir(), "packed.mp4")
	cmd := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-f", "rawvideo", "-pixel_format", "gray", "-s", "4x7", "-framerate", "24", "-i", "pipe:0",
		"-vf", "scale=96:168:flags=neighbor,format=yuv420p", "-c:v", "libx264", path)
	cmd.Stdin = bytes.NewReader(late)
	if b, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%v %s", err, b)
	}
	ctx := t.Context()
	c := clipInfo{path: path, seconds: 7}
	cut := timedCut{keep: 7, frames: 168}
	plan := retimePose(ctx, source, c, cut, 24, 3)
	if len(plan) != 3 || plan[0].frames+plan[1].frames != 96 || plan[2] != (timedCut{frames: 72, start: 4, keep: 3}) {
		t.Fatalf("internal edit moved the true shot boundary: %+v", plan)
	}
	if plan := retimePose(ctx, source, c, cut, 24, 2); len(plan) != 0 {
		t.Fatal("exceeded render input cap")
	}
	// The reference cut is missing. Re-timing here could create a false
	// agreement by stretching movement on one side of a real cut.
	for i := 96; i < 168; i++ {
		copy(source[i*poseCells:], source[95*poseCells:96*poseCells])
	}
	if plan := retimePose(ctx, source, c, cut, 24, 3); len(plan) != 0 {
		t.Fatal("retimed across unmatched cut")
	}
}

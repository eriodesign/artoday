package flowrun

import (
	"context"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"creator-backend/internal/videoanalysis"
)

// Match on the delivery clock, with one small chroma sample for each
// four luma samples. A similar silhouette alone cannot excuse a colour jump.
const hybridBytes = matchArea * 3 / 2

type hybridFrame struct {
	y, uv []byte
	flat  bool
}

func hybridFrames(ctx context.Context, path string, first, count, fps int) []hybridFrame {
	args := append([]string{"-nostdin", "-v", "error", "-xerror", "-threads", "2", "-filter_threads", "1"}, localMedia(path)...)
	if first > 0 {
		// Seek just before the requested presentation timestamp.
		args = append(args, "-ss", fmt.Sprintf("%.8f", (float64(first)-.05)/float64(fps)))
	}
	args = append(args, "-i", path, "-an", "-map", "0:v:0", "-frames:v", strconv.Itoa(count), "-vf",
		fmt.Sprintf("setpts=PTS-STARTPTS,fps=%d:start_time=0,scale=%d:%d:flags=area,format=yuv420p", fps, matchW, matchH),
		"-f", "rawvideo", "-")
	raw, err := exec.CommandContext(ctx, "ffmpeg", args...).Output()
	if err != nil || len(raw) != count*hybridBytes {
		return nil
	}
	frames := make([]hybridFrame, count)
	for i := range frames {
		v := raw[i*hybridBytes : (i+1)*hybridBytes]
		var sum, squares int64
		for _, p := range v[:matchArea] {
			sum += int64(p)
			squares += int64(p) * int64(p)
		}
		mean := float64(sum) / matchArea
		frames[i] = hybridFrame{v[:matchArea], v[matchArea:], float64(squares)/matchArea-mean*mean < 9}
	}
	return frames
}

func hybridMAD(a, b []byte) float64 {
	var total int
	for i, v := range a {
		total += int(math.Abs(float64(v) - float64(b[i])))
	}
	return float64(total) / float64(len(a))
}

type hybridJoin struct {
	from, take int
	crop       openingCrop
}

// Match both the central foreground and the complete composition. Penalize
// large displaced regions separately: a small matching patch in an otherwise
// different room, or a matched background with a turned head, is unsafe.
func hybridResidual(a, b hybridFrame, crop openingCrop) float64 {
	if a.flat || b.flat {
		return math.Inf(1)
	}
	var total, center, changed int
	for y := 0; y < matchH; y++ {
		row := y
		if crop.zoom > 1 {
			row = int((float64(y)+.5)/crop.zoom + crop.top*matchH*(1-1/crop.zoom))
		}
		for x := 0; x < matchW; x++ {
			col := x
			if crop.zoom > 1 {
				col = int((float64(x)+.5)/crop.zoom + crop.left*matchW*(1-1/crop.zoom))
			}
			d := int(math.Abs(float64(a.y[y*matchW+x]) - float64(b.y[row*matchW+col])))
			total += d
			if d > 35 {
				changed++
			}
			if x >= 15 && x < 33 && y >= 15 && y < 39 {
				center += d
			}
		}
	}
	field := float64(total) / matchArea
	subject := float64(center) / (18 * 24)
	color := hybridMAD(a.uv, b.uv)
	if field > 20 || subject > 28 || changed*100 > matchArea*16 || color > 10 {
		return math.Inf(1)
	}
	return field*.55 + subject*.35 + color*.25 + float64(changed)*12/matchArea
}

// Keep at least half the incumbent performance, looking first in the last
// third. Compare a short sequence, not a single lucky pair. Restrict the
// timing correction to a fraction of a second and pin the end of the take.
func findHybridJoin(current, other []hybridFrame, fps, radius int) (hybridJoin, bool) {
	n, m := len(current), len(other)
	for _, begin := range []int{2 * n / 3, n / 2} {
		best := math.Inf(1)
		var join hybridJoin
		for i := max(begin, radius); i <= n-fps; i++ {
			for j := max(radius, i-fps/4); j <= min(m-radius-1, i+fps/4); j++ {
				rate := float64(m-j) / float64(n-i)
				if rate < .87 || rate > 1.15 {
					continue
				}
				cost := 0.
				for k := -radius; k <= radius; k++ {
					cost += hybridResidual(current[i+k], other[j+k], openingCrop{})
					if math.IsInf(cost, 1) {
						break
					}
				}
				cost = cost/float64(2*radius+1) + 2*math.Abs(float64(i-j))/float64(fps)
				if cost < best {
					best, join = cost, hybridJoin{from: i, take: j}
				}
			}
		}
		if math.IsInf(best, 1) {
			continue
		}
		// Correct small framing differences only if the same crop works
		// throughout the overlap. Ease back to the original framing.
		for z := 1; z <= 6; z++ {
			for x := 0; x <= 4; x++ {
				for y := 0; y <= 4; y++ {
					p := openingCrop{1 + float64(z)/100, float64(x) / 4, float64(y) / 4}
					cost := 0.
					for k := -radius; k <= radius; k++ {
						cost += hybridResidual(current[join.from+k], other[join.take+k], p)
					}
					cost = cost/float64(2*radius+1) + .1*float64(z)
					if cost < best {
						best, join.crop = cost, p
					}
				}
			}
		}
		if best <= 16 {
			return join, true
		}
	}
	return hybridJoin{}, false
}

func stableHybrid(frames []hybridFrame, radius int) bool {
	if len(frames) < 2*radius+1 {
		return false
	}
	for i, f := range frames {
		if f.flat {
			return false
		}
		if i > 0 {
			delta := hybridMAD(f.y, frames[i-1].y)
			if delta > 24 || i <= 2*radius+1 && delta > 13 || hybridMAD(f.uv, frames[i-1].uv) > 12 {
				return false
			}
			if delta > 13 && i > 1 && i+1 < len(frames) {
				// An isolated spike surrounded by quiet frames is a cut,
				// even when its absolute magnitude resembles fast movement.
				before := hybridMAD(frames[i-2].y, frames[i-1].y)
				after := hybridMAD(f.y, frames[i+1].y)
				if delta > 2*(before+after)+4 {
					return false
				}
			}
		}
	}
	return true
}

// Copy closed groups of pictures before the edit. Even a visually lossless
// second encode can move an earlier landmark detector across its threshold.
// Only accept a keyframe whose presentation time agrees with the number of
// preceding packets. Other codecs and short movies use a single encode.
func hybridPrefix(ctx context.Context, current string, before, fps int) int {
	args := append([]string{"-v", "error"}, localMedia(current)...)
	args = append(args, "-select_streams", "v:0", "-read_intervals", "%+#"+strconv.Itoa(before),
		"-show_entries", "packet=pts_time,flags", "-of", "csv=p=0", current)
	out, err := exec.CommandContext(ctx, "ffprobe", args...).Output()
	if err != nil {
		return 0
	}
	key := 0
	for i, line := range strings.Split(string(out), "\n") {
		pts, flags, ok := strings.Cut(line, ",")
		if !ok || i < fps || i >= before || !strings.HasPrefix(flags, "K") {
			continue
		}
		if t, err := strconv.ParseFloat(pts, 64); err == nil && math.Abs(t*float64(fps)-float64(i)) < .001 {
			key = i
		}
	}
	return key
}

func joinHybridPrefix(ctx context.Context, current, dir, out string, frames int) bool {
	args := append([]string{"-nostdin", "-v", "error", "-xerror"}, localMedia(current)...)
	args = append(args, "-i", current, "-map", "0:v:0", "-c:v", "copy", "-frames:v", strconv.Itoa(frames), filepath.Join(dir, "head.mp4"))
	if exec.CommandContext(ctx, "ffmpeg", args...).Run() != nil {
		return false
	}
	list := filepath.Join(dir, "parts.txt")
	if os.WriteFile(list, []byte("file head.mp4\nfile edit.mp4\n"), 0600) != nil {
		return false
	}
	// The playlist contains only the two fixed local names above.
	args = append([]string{"-nostdin", "-v", "error", "-xerror", "-protocol_whitelist", "file",
		"-f", "concat", "-safe", "1", "-i", list}, localMedia(current)...)
	args = append(args, "-i", current, "-map", "0:v:0", "-map", "1:a?", "-c", "copy", "-movflags", "+faststart", out)
	return exec.CommandContext(ctx, "ffmpeg", args...).Run() == nil
}

// Replace only a matched suffix. The original soundtrack is packet-copied.
// The caller still compares the rendered candidate with the reference and
// rejects action regressions. Failed trials must not publish a partial file.
func directorHybrid(parent context.Context, current string, other clipInfo, fromFrame, toFrame, fps int, out string) bool {
	if fps < 10 || fps > 60 || fromFrame < 0 || toFrame > fps*121 || toFrame-fromFrame < 3*fps ||
		toFrame-fromFrame > 20*fps || current == other.path || out == "" || parent.Err() != nil {
		return false
	}
	if _, err := os.Lstat(out); !os.IsNotExist(err) {
		return false
	}
	ctx, cancel := context.WithTimeout(parent, 90*time.Second)
	defer cancel()
	base, err := videoanalysis.Probe(ctx, current)
	if err != nil || math.Abs(base.FPS-float64(fps)) > .001 || base.Duration > 121 {
		return false
	}
	total := int(math.Round(base.Duration * float64(fps)))
	n := toFrame - fromFrame
	alt, err := probeClip(ctx, other.path)
	if err != nil || toFrame > total || alt.seconds > 20 ||
		math.Abs(float64(alt.w*base.Height)/float64(alt.h*base.Width)-1) > .04 {
		return false
	}
	m := min(n, int(math.Floor(alt.seconds*float64(fps)+1e-6)))
	if m < n-fps/4 {
		return false
	}
	a := hybridFrames(ctx, current, fromFrame, n, fps)
	b := hybridFrames(ctx, alt.path, 0, m, fps)
	radius := max(2, int(math.Round(.07*float64(fps))))
	join, ok := findHybridJoin(a, b, fps, radius)
	if !ok || !stableHybrid(b[join.take-radius:], radius) {
		return false
	}
	start, incoming := fromFrame+join.from-radius, join.take-radius
	count := toFrame - start
	// An odd ramp avoids a frame containing two equally visible faces.
	ramp := 2*radius - 1
	exit := ""
	if toFrame < total {
		// Return to the original picture before a subsequent take. Never
		// move its boundary or dissolve two unrelated compositions.
		for k := 1; k <= 2*radius+1; k++ {
			if hybridResidual(a[n-k], b[m-k], openingCrop{}) > 16 {
				return false
			}
		}
		exit = fmt.Sprintf(",fade=t=out:s=%d:n=%d:alpha=1", count-ramp-1, ramp)
	}
	prefix := 0
	if base.Codec == "h264" {
		prefix = hybridPrefix(ctx, current, start, fps)
	}
	filter := fmt.Sprintf("[1:v]setpts=PTS-STARTPTS,fps=%d:start_time=0,trim=start_frame=%d:end_frame=%d,settb=AVTB,setpts=(PTS-STARTPTS)*%d/%d,fps=%d:start_time=0,scale=%d:%d,setsar=1,format=yuv420p%s,tpad=stop_mode=clone:stop=1,trim=end_frame=%d,format=yuva420p,fade=t=in:s=0:n=%d:alpha=1%s,setpts=(N+%d)/(%d*TB)[patch];[0:v]trim=start_frame=%d,setpts=PTS-STARTPTS[old];[old][patch]overlay=eof_action=pass:repeatlast=0:enable='between(n,%d,%d)'[v]",
		fps, incoming, m, count, m-incoming, fps, base.Width, base.Height, join.crop.filter(base.Width, base.Height, fps),
		count, ramp, exit, start-prefix, fps, prefix, start-prefix, toFrame-prefix-1)
	dir, err := os.MkdirTemp(filepath.Dir(out), ".hybrid-*")
	if err != nil {
		return false
	}
	defer os.RemoveAll(dir)
	temp := filepath.Join(dir, "movie.mp4")
	args := append([]string{"-nostdin", "-v", "error", "-xerror", "-y", "-filter_complex_threads", "2", "-threads", "2"}, localMedia(current)...)
	args = append(args, "-i", current, "-threads", "1")
	args = append(args, localMedia(alt.path)...)
	args = append(args, "-i", alt.path, "-filter_complex", filter, "-map", "[v]")
	encoded := temp
	if prefix > 0 {
		encoded = filepath.Join(dir, "edit.mp4")
	} else {
		args = append(args, "-map", "0:a?", "-c:a", "copy")
	}
	args = append(args, "-c:v", "libx264", "-threads", "2", "-crf", "17", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-fs", "100000000", encoded)
	if exec.CommandContext(ctx, "ffmpeg", args...).Run() != nil || prefix > 0 && !joinHybridPrefix(ctx, current, dir, temp, prefix) {
		return false
	}
	if st, err := os.Stat(temp); err != nil || st.Size() == 0 || st.Size() >= 100000000 {
		return false
	}
	result, err := videoanalysis.Probe(ctx, temp)
	if err != nil || result.Width != base.Width || result.Height != base.Height || result.HasAudio != base.HasAudio ||
		math.Abs(result.Duration-base.Duration) > .001 || math.Abs(result.FPS-base.FPS) > .001 {
		return false
	}
	if prefix > 0 {
		left, right := hybridFrames(ctx, current, prefix, 2, fps), hybridFrames(ctx, temp, prefix, 2, fps)
		if len(left) != 2 || len(right) != 2 || hybridMAD(left[0].y, right[0].y) > 4 || hybridMAD(left[1].y, right[1].y) > 4 {
			return false
		}
	}
	rendered := hybridFrames(ctx, temp, start, count, fps)
	last := b[m-1]
	if toFrame < total {
		last = a[n-1]
	}
	if !stableHybrid(rendered, radius) || hybridMAD(rendered[0].y, a[join.from-radius].y) > 4 ||
		hybridMAD(rendered[count-1].y, last.y) > 4 {
		return false
	}
	return ctx.Err() == nil && os.Chmod(temp, 0600) == nil && os.Link(temp, out) == nil
}

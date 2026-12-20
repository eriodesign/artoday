// Package videoanalysis provides pure-Go deterministic video breakdown and motion
// measurement backed by FFmpeg/FFprobe.
//
// Shot boundary detection, transition classification, and intra-shot motion
// events are adapted from JuneYaooo/rea-video (Apache-2.0, commit db44e3a1).
// Single-element motion curve tracking and GSAP easing fitting are adapted from
// heygen-com/hyperframes (Apache-2.0, commit 3b13ee8c).
// See third_party/rea-video/ and third_party/hyperframes/.
package videoanalysis

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	MaxAnalyzeDurationSec = 600.0
	MaxDimension          = 4096
	MaxThumbFrames        = 12000
	MaxMotionFrames       = 1800
	MaxCurveFrames        = 900
)

// VideoInfo describes probed video stream properties.
type VideoInfo struct {
	Width    int     `json:"width"`
	Height   int     `json:"height"`
	FPS      float64 `json:"fps"`
	Duration float64 `json:"duration"`
	HasAudio bool    `json:"has_audio"`
	// End of the first mapped audio track on the playback clock. Zero if unknown.
	AudioEnd float64 `json:"-"`
	Codec    string  `json:"codec,omitempty"`
}

// RGBFrame holds an interleaved 8-bit RGB24 frame.
type RGBFrame struct {
	W, H int
	Pix  []byte // length W * H * 3
}

// GrayFrame holds an 8-bit single-channel luminance frame.
type GrayFrame struct {
	W, H int
	Pix  []byte // length W * H
}

// Available reports whether both ffmpeg and ffprobe exist on PATH.
var Available = sync.OnceValue(func() bool {
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		return false
	}
	if _, err := exec.LookPath("ffprobe"); err != nil {
		return false
	}
	return true
})

// localInputArgs restricts FFmpeg demuxing to local files only.
func localInputArgs(path string) []string {
	ext := strings.ToLower(filepath.Ext(path))
	args := []string{"-protocol_whitelist", "file"}
	switch ext {
	case ".mp4", ".mov", ".m4v":
		args = append(args, "-f", "mov")
	case ".webm", ".mkv":
		args = append(args, "-f", "matroska")
	}
	return args
}

// Probe reads video metadata via ffprobe.
func Probe(ctx context.Context, path string) (VideoInfo, error) {
	if !Available() {
		return VideoInfo{}, errors.New("ffmpeg/ffprobe 不可用，无法执行视频分析")
	}
	pctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()

	args := append([]string{"-v", "error"}, localInputArgs(path)...)
	args = append(args, "-show_entries", "stream=codec_type,codec_name,width,height,r_frame_rate,avg_frame_rate,duration,start_time:format=duration,start_time", "-of", "json", path)
	out, err := exec.CommandContext(pctx, "ffprobe", args...).Output()
	if err != nil {
		return VideoInfo{}, fmt.Errorf("无法读取视频元数据: %w", err)
	}
	var raw struct {
		Streams []struct {
			CodecType    string `json:"codec_type"`
			CodecName    string `json:"codec_name"`
			Width        int    `json:"width"`
			Height       int    `json:"height"`
			RFrameRate   string `json:"r_frame_rate"`
			AvgFrameRate string `json:"avg_frame_rate"`
			Duration     string `json:"duration"`
			Start        string `json:"start_time"`
		} `json:"streams"`
		Format struct {
			Duration string `json:"duration"`
			Start    string `json:"start_time"`
		} `json:"format"`
	}
	if err := json.Unmarshal(out, &raw); err != nil {
		return VideoInfo{}, fmt.Errorf("解析视频元数据失败: %w", err)
	}
	var info VideoInfo
	for _, st := range raw.Streams {
		if st.CodecType == "video" && info.Width == 0 {
			info.Width = st.Width
			info.Height = st.Height
			info.Codec = st.CodecName
			info.FPS = parseRate(st.AvgFrameRate)
			if info.FPS <= 0 || info.FPS > 240 {
				info.FPS = parseRate(st.RFrameRate)
			}
			info.Duration, _ = strconv.ParseFloat(st.Duration, 64)
			// FFmpeg subtracts the container origin from all tracks. An audio
			// lead-in therefore precedes the first picture on the playback clock.
			videoStart, vErr := strconv.ParseFloat(st.Start, 64)
			origin, fErr := strconv.ParseFloat(raw.Format.Start, 64)
			if info.Duration > 0 && vErr == nil && fErr == nil {
				info.Duration += max(0, videoStart-origin)
			}
		} else if st.CodecType == "audio" && !info.HasAudio {
			info.HasAudio = true
			start, startErr := strconv.ParseFloat(st.Start, 64)
			dur, durErr := strconv.ParseFloat(st.Duration, 64)
			origin, originErr := strconv.ParseFloat(raw.Format.Start, 64)
			if startErr == nil && durErr == nil && originErr == nil && dur > 0 {
				info.AudioEnd = max(0, start-origin+dur)
			}
		}
	}
	if info.Duration <= 0 {
		info.Duration, _ = strconv.ParseFloat(raw.Format.Duration, 64)
	}
	if info.FPS <= 0 || info.FPS > 240 {
		info.FPS = 30.0
	}
	if info.Width < 2 || info.Height < 2 || info.Width > MaxDimension || info.Height > MaxDimension {
		return VideoInfo{}, errors.New("视频尺寸无效或超出 4096 像素上限")
	}
	if info.Duration <= 0 || info.Duration > MaxAnalyzeDurationSec {
		return VideoInfo{}, fmt.Errorf("仅支持时长 0–%.0f 秒内的视频分析", MaxAnalyzeDurationSec)
	}
	return info, nil
}

func parseRate(s string) float64 {
	s = strings.TrimSpace(s)
	if s == "" || s == "0/0" {
		return 0
	}
	if num, den, ok := strings.Cut(s, "/"); ok {
		a, errA := strconv.ParseFloat(num, 64)
		b, errB := strconv.ParseFloat(den, 64)
		if errA == nil && errB == nil && b > 0 {
			return a / b
		}
		return 0
	}
	v, _ := strconv.ParseFloat(s, 64)
	return v
}

// DecodeOptions controls FFmpeg raw RGB24 frame extraction.
type DecodeOptions struct {
	progress    AnalysisProgress
	StartSec    float64
	DurationSec float64
	TargetWidth int
	TargetFPS   float64
	Crop        *[4]int // optional [x, y, w, h] in source pixels
	MaxFrames   int
}

// DecodeRGBFrames extracts RGB24 frames using FFmpeg stdout streaming.
func DecodeRGBFrames(ctx context.Context, path string, info VideoInfo, opts DecodeOptions) ([]RGBFrame, int, int, float64, error) {
	srcW, srcH := info.Width, info.Height
	var filters []string
	if opts.Crop != nil {
		cx, cy, cw, ch := opts.Crop[0], opts.Crop[1], opts.Crop[2], opts.Crop[3]
		if cx < 0 {
			cx = 0
		}
		if cy < 0 {
			cy = 0
		}
		if cx+cw > info.Width {
			cw = info.Width - cx
		}
		if cy+ch > info.Height {
			ch = info.Height - cy
		}
		if cw < 4 || ch < 4 {
			return nil, 0, 0, 0, errors.New("裁剪区域过小")
		}
		filters = append(filters, fmt.Sprintf("crop=%d:%d:%d:%d", cw, ch, cx, cy))
		srcW, srcH = cw, ch
	}

	outW := opts.TargetWidth
	if outW <= 0 || outW > srcW {
		outW = srcW
	}
	if outW < 2 {
		outW = 2
	}
	outH := int(math.Round(float64(srcH) * float64(outW) / float64(srcW)))
	if outH < 2 {
		outH = 2
	}
	filters = append(filters, fmt.Sprintf("scale=%d:%d:flags=area", outW, outH))

	effFPS := info.FPS
	if opts.TargetFPS > 0 && opts.TargetFPS < info.FPS {
		effFPS = opts.TargetFPS
	}
	// Raw frames carry no PTS. Explicitly sample the playback clock even
	// when the requested rate equals the stream average. Otherwise VFR can
	// be emitted at r_frame_rate and interpreted at a different rate.
	filters = append(filters, fmt.Sprintf("fps=%.9f:start_time=0", effFPS))

	maxFrames := opts.MaxFrames
	if maxFrames <= 0 {
		maxFrames = MaxThumbFrames
	}

	args := []string{"-nostdin", "-v", "error", "-threads", "2"}
	if opts.StartSec > 0 {
		args = append(args, "-ss", fmt.Sprintf("%.4f", opts.StartSec))
	}
	args = append(args, localInputArgs(path)...)
	args = append(args, "-i", path)
	if opts.DurationSec > 0 {
		args = append(args, "-t", fmt.Sprintf("%.4f", opts.DurationSec))
	}
	args = append(args, "-map", "0:v:0", "-an", "-sn", "-dn", "-vf", strings.Join(filters, ","), "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1")

	cmd := exec.CommandContext(ctx, "ffmpeg", args...)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, 0, 0, 0, err
	}
	var stderrBuf strings.Builder
	cmd.Stderr = &stderrBuf
	if err := cmd.Start(); err != nil {
		return nil, 0, 0, 0, err
	}

	frameBytes := outW * outH * 3
	reader := bufio.NewReaderSize(stdout, max(65536, frameBytes*2))
	frames := make([]RGBFrame, 0, 128)
	expected := min(maxFrames, int(math.Ceil(opts.DurationSec*effFPS)))
	if opts.progress != nil {
		opts.progress("decode", 0, expected)
	}
	for len(frames) < maxFrames {
		buf := make([]byte, frameBytes)
		_, rerr := io.ReadFull(reader, buf)
		if rerr == io.EOF {
			break
		}
		if rerr != nil {
			if rerr == io.ErrUnexpectedEOF {
				break
			}
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
			return nil, 0, 0, 0, fmt.Errorf("解码视频帧失败: %w", rerr)
		}
		frames = append(frames, RGBFrame{W: outW, H: outH, Pix: buf})
		if opts.progress != nil && len(frames) < expected {
			opts.progress("decode", len(frames), expected)
		}
	}
	// Drain/stop ffmpeg cleanly if capped.
	if len(frames) >= maxFrames {
		_ = stdout.Close()
	}
	if err := cmd.Wait(); err != nil && len(frames) == 0 {
		msg := strings.TrimSpace(stderrBuf.String())
		if msg != "" {
			return nil, 0, 0, 0, fmt.Errorf("ffmpeg 解码失败: %s", msg)
		}
		return nil, 0, 0, 0, fmt.Errorf("ffmpeg 解码失败: %w", err)
	}
	if opts.progress != nil {
		opts.progress("decode", len(frames), len(frames))
	}
	return frames, outW, outH, effFPS, nil
}

// rgbToGray converts RGB24 to ITU-R BT.601 luminance (matching cv2 COLOR_BGR2GRAY).
func rgbToGray(fr RGBFrame) GrayFrame {
	n := fr.W * fr.H
	pix := make([]byte, n)
	src := fr.Pix
	for i := 0; i < n; i++ {
		off := i * 3
		r := float64(src[off])
		g := float64(src[off+1])
		b := float64(src[off+2])
		y := 0.299*r + 0.587*g + 0.114*b
		if y < 0 {
			y = 0
		} else if y > 255 {
			y = 255
		}
		pix[i] = byte(math.Round(y))
	}
	return GrayFrame{W: fr.W, H: fr.H, Pix: pix}
}

// rgbToHSVHist computes a 16x4x4 L1-normalized HSV histogram (matching rea-video shots.py).
func rgbToHSVHist(fr RGBFrame) []float64 {
	const hBins, sBins, vBins = 16, 4, 4
	hist := make([]float64, hBins*sBins*vBins)
	n := fr.W * fr.H
	if n == 0 {
		return hist
	}
	src := fr.Pix
	for i := 0; i < n; i++ {
		off := i * 3
		r := float64(src[off]) / 255.0
		g := float64(src[off+1]) / 255.0
		b := float64(src[off+2]) / 255.0
		maxC := math.Max(r, math.Max(g, b))
		minC := math.Min(r, math.Min(g, b))
		delta := maxC - minC

		var hDeg float64
		if delta > 1e-6 {
			switch maxC {
			case r:
				hDeg = 60.0 * math.Mod((g-b)/delta, 6.0)
			case g:
				hDeg = 60.0 * ((b-r)/delta + 2.0)
			default:
				hDeg = 60.0 * ((r-g)/delta + 4.0)
			}
			if hDeg < 0 {
				hDeg += 360.0
			}
		}
		var s float64
		if maxC > 1e-6 {
			s = delta / maxC
		}
		v := maxC

		hb := int(hDeg / 360.0 * float64(hBins))
		if hb >= hBins {
			hb = hBins - 1
		}
		sb := int(s * float64(sBins))
		if sb >= sBins {
			sb = sBins - 1
		}
		vb := int(v * float64(vBins))
		if vb >= vBins {
			vb = vBins - 1
		}
		hist[(hb*sBins+sb)*vBins+vb]++
	}
	inv := 1.0 / float64(n)
	for i := range hist {
		hist[i] *= inv
	}
	return hist
}

// bhattacharyya returns the OpenCV-equivalent Bhattacharyya distance in [0, 1].
func bhattacharyya(a, b []float64) float64 {
	var bc float64
	for i := range a {
		bc += math.Sqrt(a[i] * b[i])
	}
	if bc >= 1.0 {
		return 0.0
	}
	if bc <= 0.0 {
		return 1.0
	}
	return math.Sqrt(1.0 - bc)
}

func grayMeanStd(g GrayFrame) (float64, float64) {
	n := len(g.Pix)
	if n == 0 {
		return 0, 0
	}
	var sum, sumSq float64
	for _, v := range g.Pix {
		f := float64(v)
		sum += f
		sumSq += f * f
	}
	mean := sum / float64(n)
	variance := sumSq/float64(n) - mean*mean
	if variance < 0 {
		variance = 0
	}
	return mean, math.Sqrt(variance)
}

func grayMAD(a, b GrayFrame) float64 {
	n := len(a.Pix)
	if n == 0 || len(b.Pix) != n {
		return 0
	}
	var sum float64
	for i := 0; i < n; i++ {
		d := float64(a.Pix[i]) - float64(b.Pix[i])
		if d < 0 {
			d = -d
		}
		sum += d
	}
	return sum / float64(n)
}

func cropGray(g GrayFrame, y0, y1, x0, x1 int) GrayFrame {
	nw, nh := x1-x0, y1-y0
	if nw <= 0 || nh <= 0 {
		return g
	}
	if x0 == 0 && y0 == 0 && nw == g.W && nh == g.H {
		return g
	}
	pix := make([]byte, nw*nh)
	for y := 0; y < nh; y++ {
		srcRow := (y0 + y) * g.W
		dstRow := y * nw
		copy(pix[dstRow:dstRow+nw], g.Pix[srcRow+x0:srcRow+x1])
	}
	return GrayFrame{W: nw, H: nh, Pix: pix}
}

// resizeAreaFloat downsamples a float64 2D plane (w x h) to (dw x dh) using box averaging.
func resizeAreaFloat(src []float64, w, h, dw, dh int) []float64 {
	out := make([]float64, dw*dh)
	if w <= 0 || h <= 0 || dw <= 0 || dh <= 0 {
		return out
	}
	scaleX := float64(w) / float64(dw)
	scaleY := float64(h) / float64(dh)
	for dy := 0; dy < dh; dy++ {
		sy0 := int(math.Floor(float64(dy) * scaleY))
		sy1 := int(math.Ceil(float64(dy+1) * scaleY))
		if sy1 > h {
			sy1 = h
		}
		if sy1 <= sy0 {
			sy1 = sy0 + 1
		}
		for dx := 0; dx < dw; dx++ {
			sx0 := int(math.Floor(float64(dx) * scaleX))
			sx1 := int(math.Ceil(float64(dx+1) * scaleX))
			if sx1 > w {
				sx1 = w
			}
			if sx1 <= sx0 {
				sx1 = sx0 + 1
			}
			var sum float64
			cnt := 0
			for y := sy0; y < sy1; y++ {
				row := y * w
				for x := sx0; x < sx1; x++ {
					sum += src[row+x]
					cnt++
				}
			}
			if cnt > 0 {
				out[dy*dw+dx] = sum / float64(cnt)
			}
		}
	}
	return out
}

func grayToFloat(g GrayFrame) []float64 {
	out := make([]float64, len(g.Pix))
	for i, v := range g.Pix {
		out[i] = float64(v)
	}
	return out
}

func medianFloat(xs []float64) float64 {
	if len(xs) == 0 {
		return 0
	}
	cp := make([]float64, len(xs))
	copy(cp, xs)
	sort.Float64s(cp)
	mid := len(cp) / 2
	if len(cp)%2 == 1 {
		return cp[mid]
	}
	return 0.5 * (cp[mid-1] + cp[mid])
}

func percentileFloat(xs []float64, p float64) float64 {
	if len(xs) == 0 {
		return 0
	}
	cp := make([]float64, len(xs))
	copy(cp, xs)
	sort.Float64s(cp)
	if p <= 0 {
		return cp[0]
	}
	if p >= 100 {
		return cp[len(cp)-1]
	}
	pos := (p / 100.0) * float64(len(cp)-1)
	lo := int(math.Floor(pos))
	hi := int(math.Ceil(pos))
	if lo == hi {
		return cp[lo]
	}
	frac := pos - float64(lo)
	return cp[lo]*(1-frac) + cp[hi]*frac
}

func corrcoef(a, b []float64) float64 {
	n := len(a)
	if n < 2 || len(b) != n {
		return 0
	}
	var ma, mb float64
	for i := 0; i < n; i++ {
		ma += a[i]
		mb += b[i]
	}
	ma /= float64(n)
	mb /= float64(n)
	var num, da, db float64
	for i := 0; i < n; i++ {
		xa := a[i] - ma
		xb := b[i] - mb
		num += xa * xb
		da += xa * xa
		db += xb * xb
	}
	if da <= 1e-12 || db <= 1e-12 {
		return 0
	}
	return num / math.Sqrt(da*db)
}

func roundN(v float64, decimals int) float64 {
	p := math.Pow(10, float64(decimals))
	return math.Round(v*p) / p
}

func linspaceInts(a, b, count int) []int {
	if count <= 0 {
		return nil
	}
	if count == 1 || a == b {
		return []int{a}
	}
	seen := make(map[int]bool, count)
	out := make([]int, 0, count)
	for i := 0; i < count; i++ {
		v := int(math.Floor(float64(a) + float64(i)*float64(b-a)/float64(count-1)))
		if !seen[v] {
			seen[v] = true
			out = append(out, v)
		}
	}
	return out
}

func clampInt(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func clampFloat(v, lo, hi float64) float64 {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func hexColor(r, g, b byte) string {
	return fmt.Sprintf("#%02x%02x%02x", r, g, b)
}

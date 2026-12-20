package agent

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"time"

	"creator-backend/internal/videoanalysis"
)

var (
	errVideoInterval    = errors.New("参考视频区间无效，请检查起止时间和模型时长上限")
	errVideoIntervalCut = errors.New("无法截取原速参考片段，请检查视频文件后重试")
)

// A nil interval denotes a legacy whole-video operation. A zero start is
// meaningful, so detect the pair by presence rather than by truthiness.
type videoInterval struct {
	start, end float64
}

// VideoReferenceWindow returns the requested source edit points for a
// segmented workflow. Missing intervals are invalid when assembling parts.
func VideoReferenceWindow(args map[string]any) (start, end float64, err error) {
	r, err := parseVideoInterval(args)
	if err != nil || r == nil {
		return 0, 0, errVideoInterval
	}
	return r.start, r.end, nil
}

func parseVideoInterval(args map[string]any) (*videoInterval, error) {
	_, hasStart := args["reference_start"]
	_, hasEnd := args["reference_end"]
	if !hasStart && !hasEnd {
		return nil, nil
	}
	number := func(key string) float64 {
		if s := strArg(args, key); s != "" {
			if n, err := strconv.ParseFloat(s, 64); err == nil {
				return n
			}
		}
		return floatArg(args, key, math.NaN())
	}
	start, end := number("reference_start"), number("reference_end")
	if !(start >= 0 && end-start >= 1.999999 && end-start <= 15.150001) {
		return nil, errVideoInterval
	}
	return &videoInterval{start: start, end: end}, nil
}

func (r *videoInterval) seconds() float64 {
	return min(15, math.Round((r.end-r.start)*1e6)/1e6)
}

const recordingRule = "Never reuse the recording or imitate the source speaker's voice."
const realTimePerformance = "Real-time performance at 1x. Explicit shot directions and dialogue take priority. Follow the order of actions, gaze shifts, finger movements, reactions, pauses and cuts. If speech is audible, listen to the clip. Follow each turn’s pronunciation style, linked syllables, pitch turns, emphasis and breaths in a distinct original voice. Speak through gestures, with natural word reductions. No extra gaps at commas or ad-read cadence. " + recordingRule + " Deliver each assigned line once. Keep quiet beats silent."
const realTimeVisualPerformance = "Real-time performance at 1x. Explicit shot directions take priority. Follow the exact order of poses, gestures, pauses and cuts. Nonverbal visual performance; no spoken dialogue or voiceover."

// Only the planner's explicit silent performance contract permits ignoring
// sustained music at the cut. A missing transcript alone is ambiguous.
func IsVisualPerformance(prompt string) bool {
	return strings.Contains(prompt, realTimeVisualPerformance) && !strings.Contains(prompt, "Spoken words (verbatim):")
}

// A segment retry can keep the historical analysis. Narrow only our exact
// old guide to the voice, without editing dialogue supplied by the director.
var legacyPerformance = strings.Replace(realTimePerformance, recordingRule, "Never reuse the recording or imitate a person's identity.", 1)

func (r *videoInterval) scenePerformance(prompt string, target int, hasSpeech, directed bool) string {
	if strings.Contains(prompt, "Real-time performance at 1x.") {
		return prompt
	}
	guide := realTimePerformance
	if !hasSpeech {
		guide = realTimeVisualPerformance
	}
	if r.start > 0 {
		if directed {
			guide += " Continue the performance already in progress. Preserve each actor's source entry and exit times, including later reappearances. Never restart a gesture."
		} else if hasSpeech {
			guide += " Continue the performance in progress without another introduction. Opening-only appearances belong to the first segment. Any further replies from those speakers are off camera unless explicitly directed otherwise."
		} else {
			guide += " Continue the performance in progress without another introduction. Opening-only appearances belong to the first segment."
		}
	}
	if extra := float64(target) - r.seconds(); extra > 0.05 {
		if hasSpeech {
			guide += fmt.Sprintf(" Hold the last pose naturally for the remaining %.2fs without repeating any action or speech.", extra)
		} else {
			guide += fmt.Sprintf(" Hold the last pose naturally for the remaining %.2fs without repeating any action.", extra)
		}
	}
	return prependPreservingGarment(guide, prompt)
}

// Keep the measured clock for native-rate segments, including sub-second
// cuts. Already authored timelines are the final authority.
func originalShotDirection(direction string, shots []videoanalysis.ShotReport) string {
	if strings.Contains("\n"+direction, "\nShot 1 [") || !strings.Contains(direction, "cut timing and rhythm") || len(shots) < 2 {
		return direction
	}
	var b strings.Builder
	b.WriteString(direction)
	for i, sh := range shots {
		fmt.Fprintf(&b, "\nShot %d [%.3f-%.3fs]", i+1, sh.Start, sh.End)
	}
	return b.String()
}

// Pass only authenticated ownership from dispatch. Workflow nodes can have
// different request objects; a caller-supplied reference ID is not an owner.
type videoCutScope struct{ user, project int64 }
type videoCutContextKey struct{}

func withVideoCutScope(ctx context.Context, req *StreamRequest, user int64) context.Context {
	var scope videoCutScope
	if user > 0 && req != nil {
		scope = videoCutScope{user, req.ProjectID.Int64()}
	}
	return context.WithValue(ctx, videoCutContextKey{}, scope)
}

type videoCutKey struct {
	videoCutScope
	source   [sha256.Size]byte
	interval videoInterval
}

type videoCutEntry struct {
	key     videoCutKey
	info    videoanalysis.VideoInfo
	raw     []byte
	expires time.Time
}

// Short-lived handoff between the planner and renderer. Only the encoded
// segment is retained, never the source video or a public/signed URL.
type videoCutCache struct {
	sync.Mutex
	entries []videoCutEntry
	bytes   int
}

var preparedCuts videoCutCache

const maxCutBytes = 64 << 20

func (c *videoCutCache) dropFirst() {
	c.bytes -= len(c.entries[0].raw)
	c.entries[0] = videoCutEntry{}
	c.entries = c.entries[1:]
}

func (c *videoCutCache) expire() {
	c.Lock()
	defer c.Unlock()
	for len(c.entries) > 0 {
		if delay := time.Until(c.entries[0].expires); delay > 0 {
			time.AfterFunc(delay, c.expire)
			return
		}
		c.dropFirst()
	}
}

func (c *videoCutCache) put(key videoCutKey, info videoanalysis.VideoInfo, raw []byte) {
	if key.user <= 0 || len(raw) == 0 || len(raw) > maxCutBytes {
		return
	}
	c.Lock()
	defer c.Unlock()
	if len(c.entries) == 0 {
		time.AfterFunc(10*time.Minute, c.expire)
	}
	for len(c.entries) >= 16 || c.bytes+len(raw) > maxCutBytes {
		c.dropFirst()
	}
	c.entries = append(c.entries, videoCutEntry{key, info, raw, time.Now().Add(10 * time.Minute)})
	c.bytes += len(raw)
}

func (c *videoCutCache) get(key videoCutKey) (videoCutEntry, bool) {
	c.Lock()
	defer c.Unlock()
	for i := len(c.entries) - 1; i >= 0; i-- {
		if v := c.entries[i]; v.key == key && time.Now().Before(v.expires) {
			return v, true
		}
	}
	return videoCutEntry{}, false
}

// Re-resolve the local source every time. Even an in-place replacement of
// the same URL with the same file size must invalidate a prepared segment.
func cutKey(ctx context.Context, path, ref string, r *videoInterval) videoCutKey {
	owner, _ := ctx.Value(videoCutContextKey{}).(videoCutScope)
	if owner.user <= 0 {
		return videoCutKey{}
	}
	f, err := os.Open(path)
	if err != nil {
		return videoCutKey{}
	}
	defer f.Close()
	h := sha256.New()
	fmt.Fprintf(h, "%s\x00%s\x00", path, ref)
	if _, err := io.Copy(h, f); err != nil {
		return videoCutKey{}
	}
	return videoCutKey{owner, [sha256.Size]byte(h.Sum(nil)), *r}
}

// Both visual analysis and submission use the same normal-speed reference.
// The 15 s cap applies to the encoded video and audio, including AAC padding.
func (e *Engine) cutVideoInterval(ctx context.Context, ref resolvedRef, r *videoInterval) (string, videoanalysis.VideoInfo, error) {
	var empty videoanalysis.VideoInfo
	if e.Storage == nil || !videoanalysis.Available() {
		return "", empty, errVideoIntervalCut
	}
	url := firstNonEmpty(ref.URL, ref.Remote)
	src, _, err := e.Storage.EnsureLocalMedia(ctx, url)
	if err != nil {
		return "", empty, errVideoIntervalCut
	}
	key := cutKey(ctx, src, url, r)
	if err := ctx.Err(); err != nil {
		return "", empty, err
	}
	f, err := os.CreateTemp("", "artoday-normal-speed-*.mp4")
	if err != nil {
		return "", empty, errVideoIntervalCut
	}
	path := f.Name()
	_ = f.Close()
	if key.user > 0 {
		if hit, ok := preparedCuts.get(key); ok {
			if err := os.WriteFile(path, hit.raw, 0600); err != nil {
				os.Remove(path)
				return "", empty, errVideoIntervalCut
			}
			return path, hit.info, nil
		}
	}
	info, err := encodeVideoInterval(ctx, src, path, r)
	if err != nil {
		os.Remove(path)
		return "", empty, err
	}
	if key.user > 0 {
		if stat, err := os.Stat(path); err == nil && stat.Size() <= maxCutBytes {
			if raw, err := os.ReadFile(path); err == nil {
				preparedCuts.put(key, info, raw)
			}
		}
	}
	return path, info, nil
}

func encodeVideoInterval(ctx context.Context, src, path string, r *videoInterval) (videoanalysis.VideoInfo, error) {
	var empty videoanalysis.VideoInfo
	info, err := videoanalysis.Probe(ctx, src)
	if err != nil {
		return empty, errVideoIntervalCut
	}
	if r.start < 0 || r.start >= info.Duration || r.end > info.Duration+0.150001 || r.seconds() < 1.999999 {
		return empty, errVideoInterval
	}
	const fps, audioRate, aacFrame = 30, 48000, 1024
	frames := int(math.Round(r.seconds() * fps))
	seconds := float64(frames) / fps
	// Retain the audio and picture offsets relative to the seek point.
	// Pad a short track with silence even when the seek leaves no packets.
	// Some providers sum AAC packets including the encoder's priming packet.
	// Counting that packet makes a nominal 15s file look like 15.02s. Keep
	// every video frame and fit encoded audio in the same billed second.
	packetBudget := int(math.Ceil(seconds)) * audioRate / aacFrame
	samples := min(frames*(audioRate/fps), (packetBudget-1)*aacFrame)
	encodeCtx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	args := []string{"-nostdin", "-v", "error", "-xerror", "-y", "-protocol_whitelist", "file",
		"-ss", fmt.Sprintf("%.6f", r.start), "-i", src}
	if info.HasAudio {
		// Decode the short audio window separately. Some FFmpeg versions stall
		// when apad and a video filter must drain at different timestamps.
		// Signed 16-bit stereo PCM is bounded at 2.88 MB for a 15-second cut.
		pcm, err := os.CreateTemp("", "artoday-interval-*.pcm")
		if err != nil {
			return empty, errVideoIntervalCut
		}
		defer os.Remove(pcm.Name())
		_ = pcm.Close()
		rate := strconv.Itoa(audioRate)
		decode := append(args, "-map", "0:a:0", "-t", fmt.Sprintf("%.6f", seconds),
			"-af", fmt.Sprintf("aresample=%d:async=1:first_pts=0,atrim=end_sample=%d", audioRate, samples),
			"-ar", rate, "-ac", "2", "-f", "s16le", pcm.Name())
		if err := exec.CommandContext(encodeCtx, "ffmpeg", decode...).Run(); err != nil {
			if encodeCtx.Err() != nil {
				return empty, encodeCtx.Err()
			}
			return empty, errVideoIntervalCut
		}
		if err := os.Truncate(pcm.Name(), int64(samples)*4); err != nil {
			return empty, errVideoIntervalCut
		}
		args = append(args, "-f", "s16le", "-ar", rate, "-ac", "2", "-i", pcm.Name())
	}
	args = append(args, "-t", fmt.Sprintf("%.6f", seconds),
		"-map", "0:v:0", "-map_metadata", "-1", "-map_chapters", "-1",
		"-vf", "fps=30:start_time=0:round=down,tpad=stop_mode=clone:stop_duration=0.2,scale='min(iw,1920)':'min(ih,1920)':force_original_aspect_ratio=decrease:force_divisible_by=2",
		"-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p")
	if info.HasAudio {
		args = append(args, "-map", "1:a:0", "-c:a", "aac", "-b:a", "128k")
	}
	args = append(args, "-movflags", "+faststart", path)
	if err := exec.CommandContext(encodeCtx, "ffmpeg", args...).Run(); err != nil {
		if encodeCtx.Err() != nil {
			return empty, encodeCtx.Err()
		}
		return empty, errVideoIntervalCut
	}
	cut, err := videoanalysis.Probe(ctx, path)
	if err != nil || cut.HasAudio != info.HasAudio || math.Abs(cut.Duration-seconds) > 0.001 || cut.Duration > 15 || !isStandardFaststartMP4(path) {
		return empty, errVideoIntervalCut
	}
	return cut, nil
}

func (e *Engine) prepareVideoInterval(ctx context.Context, ref resolvedRef, r *videoInterval, model string, guide motionGuide) (string, float64, error) {
	if r.seconds() > float64(e.videoRefClipLimitSeconds(ctx, model)) {
		return "", 0, errVideoInterval
	}
	path, cut, err := e.cutVideoInterval(ctx, ref, r)
	if err != nil {
		return "", 0, err
	}
	defer os.Remove(path)
	motion, err := guide.prepare(ctx, path, cut)
	if err != nil {
		return "", 0, errVideoIntervalCut
	}
	if motion != path {
		defer os.Remove(motion)
	}
	b, err := os.ReadFile(motion)
	if err != nil {
		return "", 0, errVideoIntervalCut
	}
	sf, err := e.Storage.SaveBytes(b, "mp4", "video/mp4", "reference-part.mp4", "imports")
	if err != nil {
		return "", 0, errVideoIntervalCut
	}
	u := e.resolvePublicMediaURL(ctx, resolvedRef{URL: sf.URL})
	if u == "" {
		return "", 0, errVideoIntervalCut
	}
	return u, cut.Duration, nil
}

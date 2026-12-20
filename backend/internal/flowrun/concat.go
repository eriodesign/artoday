package flowrun

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"creator-backend/internal/agent"
	"creator-backend/internal/storage"
)

var CanJoinVideo = sync.OnceValue(func() bool {
	if _, err := exec.LookPath("ffprobe"); err != nil {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	b, err := exec.CommandContext(ctx, "ffmpeg", "-hide_banner", "-encoders").Output()
	return err == nil && bytes.Contains(b, []byte(" libx264 ")) && bytes.Contains(b, []byte(" aac "))
})

type clipInfo struct {
	path    string
	w, h    int
	seconds float64
	audio   bool
}

// Force local container demuxers so uploaded playlists cannot open other sources.
func localMedia(path string) []string {
	format := "mov"
	if strings.EqualFold(filepath.Ext(path), ".webm") {
		format = "matroska"
	}
	return []string{"-protocol_whitelist", "file", "-f", format}
}

func probeClip(ctx context.Context, path string) (clipInfo, error) {
	return probeVideo(ctx, path, 60)
}

func probeVideo(ctx context.Context, path string, limit float64) (clipInfo, error) {
	c := clipInfo{path: path}
	args := append([]string{"-v", "error"}, localMedia(path)...)
	args = append(args, "-show_entries", "stream=codec_type,width,height,duration:format=duration", "-of", "json", path)
	b, err := exec.CommandContext(ctx, "ffprobe", args...).Output()
	var info struct {
		Streams []struct {
			Kind          string `json:"codec_type"`
			Width, Height int
			Duration      string
		}
		Format struct{ Duration string }
	}
	invalid := errors.New("请使用时长不超过 60 秒的 MP4 或 WebM 片段")
	if err != nil || json.Unmarshal(b, &info) != nil {
		return c, invalid
	}
	for _, st := range info.Streams {
		if st.Kind == "video" && c.w == 0 {
			c.w, c.h = st.Width, st.Height
			c.seconds, _ = strconv.ParseFloat(st.Duration, 64)
		}
		if st.Kind == "audio" {
			c.audio = true
		}
	}
	if c.seconds == 0 {
		c.seconds, _ = strconv.ParseFloat(info.Format.Duration, 64)
	}
	if c.w < 1 || c.h < 1 || c.w > 4096 || c.h > 4096 || !(c.seconds > 0 && c.seconds <= limit) {
		return c, invalid
	}
	return c, nil
}

func joinArgs(clips []clipInfo, out string) ([]string, int, int) {
	return timedJoinArgs(clips, out, nil, 30)
}

type exactCutKey struct{}

// Optional continuous audio override for multi-clip viral remakes.
// "source" preserves one unbroken audio track from the reference video;
// "mute" produces a clean silent stereo AAC track; ""/"generated" keeps per-clip audio.
type joinAudioSpec struct {
	mode   string
	source *agent.Reference
}

type joinAudioKey struct{}
type joinTransitionsKey struct{}

type timedCut struct {
	opening      openingCrop
	cropTop      int     // optional review reframe, in source pixels
	start        float64 // seek into the raw take when removing an unwanted phrase
	frames       int
	keep         float64 // seconds to keep, measured from start
	rawTrack     bool    // continuous external soundtrack without loudnorm/tempo warping
	sharedGain   bool    // one continuous take with an isolated quiet interval
	fadeInColor  string  // optional "white" | "black" seam entry flash/fade
	fadeInSec    float64
	fadeOutColor string // optional "white" | "black" seam exit flash/fade
	fadeOutSec   float64
}

// Energy is not a voice detector. Music or room noise may occupy the whole
// tail, so keep this conservative limit unless the whole take has a clear envelope.
const maxSpokenRate = 1.12

// Detect sustained sound in the exact tail that a hard cut would discard.
// A silent AAC stream (or a single click) should not change the actor's pacing.
func fitSpokenTail(ctx context.Context, c clipInfo, target float64) (float64, error) {
	if !c.audio || c.seconds <= target {
		return target, nil
	}
	limit := min(c.seconds, target*maxSpokenRate)
	args := append([]string{"-nostdin", "-v", "error"}, localMedia(c.path)...)
	args = append(args, "-ss", fmt.Sprintf("%.6f", target), "-i", c.path,
		"-t", fmt.Sprintf("%.6f", limit-target), "-map", "0:a:0", "-ac", "1", "-ar", "8000", "-f", "s16le", "-")
	pcm, err := exec.CommandContext(ctx, "ffmpeg", args...).Output()
	if err != nil {
		return 0, errors.New("后台拼接失败，请检查片段或改用本地拼接")
	}
	return keptTail(pcm, target, limit), nil
}

func timedJoinArgs(clips []clipInfo, out string, cuts []timedCut, fps int) ([]string, int, int) {
	return renderJoinArgs(clips, out, cuts, fps, nil, nil)
}

// For an automatic picture edit, keep the entire original audio timeline.
// A gesture or a cut can move without dropping a syllable or restarting the music.
func renderJoinArgs(clips []clipInfo, out string, cuts []timedCut, fps int, sound []clipInfo, mix []timedCut) ([]string, int, int) {
	first := clips[0]
	ratio := 1280 / float64(max(first.w, first.h))
	if cuts != nil {
		ratio = min(1, 1920/float64(max(first.w, first.h)))
	}
	even := func(n int) int { return max(2, 2*int(math.Round(float64(n)*ratio/2))) }
	w, h := even(first.w), even(first.h)
	args := []string{"-nostdin", "-v", "error", "-xerror", "-filter_complex_threads", "2"}
	var filters, streams strings.Builder
	for i, c := range clips {
		args = append(args, localMedia(c.path)...)
		if cuts != nil && cuts[i].start > 0 {
			args = append(args, "-ss", fmt.Sprintf("%.6f", cuts[i].start))
		}
		length := c.seconds
		if cuts != nil {
			length = min(length, cuts[i].keep)
		}
		args = append(args, "-threads", "1", "-t", fmt.Sprintf("%.6f", length), "-i", c.path)
		fmt.Fprintf(&filters, "[%d:v:0]setpts=PTS-STARTPTS", i)
		rate := 1.0
		if cuts != nil {
			if top := cuts[i].cropTop; top > 0 {
				height := c.h - top
				width := 2 * int(math.Round(float64(c.w*height)/float64(c.h*2)))
				fmt.Fprintf(&filters, ",crop=%d:%d:(iw-ow)/2:%d", width, height, top)
			}
			rate = cuts[i].keep * float64(fps) / float64(cuts[i].frames)
			if math.Abs(rate-1) > .000001 {
				fmt.Fprintf(&filters, ",settb=AVTB,setpts=PTS/%.9f", rate)
			}
		}
		fmt.Fprintf(&filters, ",scale=%d:%d:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=%d:%d:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=%d,format=yuv420p", w, h, w, h, fps)
		if cuts != nil {
			frames := cuts[i].frames
			filters.WriteString(cuts[i].opening.filter(w, h, fps))
			fmt.Fprintf(&filters, ",tpad=stop_mode=clone:stop_duration=0.5,trim=end_frame=%d,setpts=N/(%d*TB)", frames, fps)
			if cuts[i].fadeInColor != "" && cuts[i].fadeInSec > 0 {
				fmt.Fprintf(&filters, ",fade=t=in:st=0:d=%.3f:color=%s", cuts[i].fadeInSec, cuts[i].fadeInColor)
			}
			if cuts[i].fadeOutColor != "" && cuts[i].fadeOutSec > 0 {
				st := max(0.0, float64(frames)/float64(fps)-cuts[i].fadeOutSec)
				fmt.Fprintf(&filters, ",fade=t=out:st=%.3f:d=%.3f:color=%s", st, cuts[i].fadeOutSec, cuts[i].fadeOutColor)
			}
			fmt.Fprintf(&filters, "[v%d];", i)
			if sound != nil {
				fmt.Fprintf(&streams, "[v%d]", i)
				continue
			}
			timedAudio(&filters, i, i, c, cuts[i], fps, adjacentEdit(clips, cuts, i), adjacentEdit(clips, cuts, i+1))
			fmt.Fprintf(&streams, "[v%d][a%d]", i, i)
			continue
		}
		fmt.Fprintf(&filters, "[v%d];", i)
		if c.audio {
			fmt.Fprintf(&filters, "[%d:a:0]aresample=48000,aformat=channel_layouts=stereo,apad,", i)
		} else {
			filters.WriteString("anullsrc=r=48000:cl=stereo,")
		}
		fmt.Fprintf(&filters, "atrim=duration=%.6f,asetpts=N/SR/TB[a%d];", c.seconds, i)
		fmt.Fprintf(&streams, "[v%d][a%d]", i, i)
	}
	if sound == nil {
		if len(cuts) > 0 && cuts[0].sharedGain {
			// The quiet interval is a speed change, not a separate recording.
			// Normalizing it in isolation would amplify room tone to voice level.
			var frames int
			for _, cut := range cuts {
				frames += cut.frames
			}
			fmt.Fprintf(&filters, "%sconcat=n=%d:v=1:a=1[v][take];[take]loudnorm=I=-16:LRA=11:TP=-1.5,aresample=48000:osf=s16,aformat=channel_layouts=stereo,apad,atrim=end_sample=%d,asetpts=N/SR/TB[a]", streams.String(), len(clips), frames*(48000/fps))
		} else {
			fmt.Fprintf(&filters, "%sconcat=n=%d:v=1:a=1[v][a]", streams.String(), len(clips))
		}
	} else {
		fmt.Fprintf(&filters, "%sconcat=n=%d:v=1:a=0[v];", streams.String(), len(clips))
		streams.Reset()
		if len(sound) == 1 && !sound[0].audio && sound[0].path == "" {
			samples := mix[0].frames * (48000 / fps)
			fmt.Fprintf(&filters, "anullsrc=r=48000:cl=stereo,atrim=end_sample=%d,asetpts=N/SR/TB[a]", samples)
		} else if len(sound) == 1 && mix[0].rawTrack {
			c := sound[0]
			args = append(args, localMedia(c.path)...)
			args = append(args, "-threads", "1", "-t", fmt.Sprintf("%.6f", min(c.seconds, mix[0].keep)), "-i", c.path)
			continuousAudio(&filters, len(clips), c, mix[0], fps)
		} else {
			for i, c := range sound {
				args = append(args, localMedia(c.path)...)
				if mix[i].start > 0 {
					args = append(args, "-ss", fmt.Sprintf("%.6f", mix[i].start))
				}
				args = append(args, "-threads", "1", "-t", fmt.Sprintf("%.6f", min(c.seconds, mix[i].keep)), "-i", c.path)
				timedAudio(&filters, len(clips)+i, i, c, mix[i], fps, false, false)
				fmt.Fprintf(&streams, "[a%d]", i)
			}
			fmt.Fprintf(&filters, "%sconcat=n=%d:v=0:a=1[a]", streams.String(), len(sound))
		}
	}
	return append(args, "-filter_complex", filters.String(), "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-threads", "2", "-preset", "veryfast", "-crf", "21", "-maxrate", "4M", "-bufsize", "8M", "-c:a", "aac", "-movflags", "+faststart", "-fs", "100000000", out), w, h
}

// Preserve one continuous unbroken audio track (e.g., original BGM) trimmed to the
// exact frame-aligned video length with gentle 8 ms fade-in and 30 ms fade-out.
func continuousAudio(filters *strings.Builder, input int, c clipInfo, cut timedCut, fps int) {
	samples := cut.frames * (48000 / fps)
	if c.audio {
		fmt.Fprintf(filters, "[%d:a:0]atrim=duration=%.6f,aresample=48000:osf=s16,aformat=channel_layouts=stereo,apad,", input, cut.keep)
	} else {
		filters.WriteString("anullsrc=r=48000:cl=stereo,")
	}
	fadeIn := min(384, samples/4)
	fadeOut := min(1440, samples/4) // 30 ms tail fade
	fmt.Fprintf(filters, "atrim=end_sample=%d,asetpts=N/SR/TB,afade=t=in:ns=%d,afade=t=out:ss=%d:ns=%d[a]", samples, fadeIn, samples-fadeOut, fadeOut)
}

func adjacentEdit(clips []clipInfo, cuts []timedCut, i int) bool {
	return i > 0 && i < len(clips) && clips[i-1].path == clips[i].path && math.Abs(cuts[i-1].start+cuts[i-1].keep-cuts[i].start) < .00001
}

func timedAudio(filters *strings.Builder, input, index int, c clipInfo, cut timedCut, fps int, connectedIn, connectedOut bool) {
	samples := cut.frames * (48000 / fps)
	rate := cut.keep * float64(fps) / float64(cut.frames)
	if c.audio {
		fmt.Fprintf(filters, "[%d:a:0]atrim=duration=%.6f,", input, cut.keep)
		// Keep pitch, and avoid atempo skipping samples above 2x.
		for rate > 2 {
			filters.WriteString("atempo=2,")
			rate /= 2
		}
		if math.Abs(rate-1) > .000001 {
			fmt.Fprintf(filters, "atempo=%.9f,", rate)
		}
		if !cut.sharedGain {
			filters.WriteString("loudnorm=I=-16:LRA=11:TP=-1.5,")
		}
		filters.WriteString("aresample=48000:osf=s16,aformat=channel_layouts=stereo,apad,")
	} else {
		filters.WriteString("anullsrc=r=48000:cl=stereo,")
	}
	fade := 384 // 8 ms normally, 50 ms when the speed cap cuts into a sustained soundtrack.
	if c.audio && cut.start+cut.keep < c.seconds-.001 && rate >= maxSpokenRate-.000001 {
		fade = 2400
	}
	// At an internal speed point, keep a 1 ms ramp to avoid a click
	// without fading out a syllable as at a terminal clip boundary.
	attack := 384
	if connectedIn {
		attack = 48
	}
	if connectedOut {
		fade = 48
	}
	fmt.Fprintf(filters, "atrim=end_sample=%d,asetpts=N/SR/TB,afade=t=in:ns=%d,afade=t=out:ss=%d:ns=%d[a%d];", samples, attack, samples-fade, fade, index)
}

// Encoding occupies the 45–85% phase. Count frames actually emitted by
// FFmpeg against this edit's frame-accurate timeline, not elapsed time.
func encodeJoin(ctx context.Context, args []string, cuts []timedCut, progress func(string, int)) error {
	total := 0
	for _, cut := range cuts {
		total += cut.frames
	}
	if total <= 0 || progress == nil {
		return exec.CommandContext(ctx, "ffmpeg", args...).Run()
	}
	cmd := exec.CommandContext(ctx, "ffmpeg", append([]string{"-progress", "pipe:1", "-nostats"}, args...)...)
	pipe, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	last := 0
	lines := bufio.NewScanner(pipe)
	for lines.Scan() {
		raw, ok := strings.CutPrefix(lines.Text(), "frame=")
		if !ok {
			continue
		}
		frame, err := strconv.Atoi(strings.TrimSpace(raw))
		if err == nil && frame > last && frame <= total {
			progress(fmt.Sprintf("正在合成视频与音轨 · 已编码 %d/%d 帧", frame, total), 45+40*frame/total)
			last = frame
		}
	}
	if lines.Err() != nil {
		_ = pipe.Close()
	}
	return cmd.Wait()
}

func (s *Service) joinVideo(parent context.Context, uid int64, refs []agent.Reference, lengths []float64, omit []*takeOmission, fps int, progress func(string, int)) (map[string]any, error) {
	pid := projectFromCtx(parent)
	if uid <= 0 || (lengths == nil && (pid <= 0 || len(refs) < 2 || len(refs) > 12)) {
		return nil, errors.New("请在项目内选择 2 至 12 个片段")
	}
	if lengths != nil && (len(lengths) != len(refs) || len(refs) == 0) {
		return nil, errViralLengths
	}
	if !CanJoinVideo() {
		return nil, errors.New("后台编码器不可用，请选择本地拼接")
	}
	ctx, cancel := context.WithTimeout(parent, 5*time.Minute)
	defer cancel()
	edit, auto := ctx.Value(alignmentKey{}).(viralEdit)
	var clips []clipInfo
	var cuts []timedCut
	var timings []takeTiming
	spec, _ := parent.Value(joinAudioKey{}).(joinAudioSpec)
	var seconds float64
	var size int64
	for i, ref := range refs {
		if lengths != nil && progress != nil {
			progress(fmt.Sprintf("正在校对第 %d/%d 段时长与音轨", i+1, len(refs)), 5+20*i/len(refs))
		}
		path, bytes, err := s.videoPath(ctx, uid, ref, lengths != nil)
		if err != nil {
			return nil, err
		}
		size += bytes
		if size > 512<<20 {
			return nil, errors.New("片段总大小不能超过 512 MB")
		}
		c, err := probeClip(ctx, path)
		if err != nil {
			return nil, err
		}
		if lengths != nil {
			if c.seconds+0.25 < lengths[i] {
				return nil, fmt.Errorf("片段 %d：生成片段过短，请重试对应片段", i+1)
			}
			// Round cumulative boundaries once. Both tracks end on the same frame.
			start := int(math.Round(seconds * float64(fps)))
			seconds += lengths[i]
			frames := int(math.Round(seconds*float64(fps))) - start
			if len(omit) > 0 && omit[i] != nil {
				parts, err := omit[i].split(c.seconds, frames, fps)
				if err != nil {
					return nil, err
				}
				for _, part := range parts {
					input := c
					input.seconds = part.keep
					clips = append(clips, input)
					cuts = append(cuts, part)
				}
				continue
			}
			target := float64(frames) / float64(fps)
			cut := timedCut{frames: frames, keep: target}
			// Music can fill every sample of the model's padded ending.
			// Never interpret it as a final word and accelerate the whole take.
			visualOnly := edit.director && len(edit.reels) == len(refs) && edit.reels[i].visualOnly && !edit.reels[i].locked
			if exact, _ := parent.Value(exactCutKey{}).(bool); !exact && spec.mode != "source" && spec.mode != "mute" {
				if visualOnly {
					if edit.native && edit.duet && len(refs) == 1 && !edit.manual && c.seconds > target+.19 {
						cut.start = s.duetTrim(ctx, uid, edit.source, c, target)
						if cut.start > 0 {
							timings = append(timings, takeTiming{Take: 1, SourceIn: cut.start, SourceOut: cut.start + target, Rate: 1})
						}
					}
				} else {
					var check bool
					cut, check, err = fitGeneratedCut(ctx, c, frames, fps)
					if err != nil {
						return nil, err
					}
					if cut.keep > target+.001 || check {
						timings = append(timings, takeTiming{Take: i + 1, SourceIn: cut.start, SourceOut: cut.start + cut.keep, Rate: cut.keep / target, CheckTail: check})
					}
				}
			}
			cuts = append(cuts, cut)
		} else {
			seconds += c.seconds
		}
		if seconds > 180 {
			return nil, errors.New("成片不能超过 3 分钟")
		}
		clips = append(clips, c)
	}
	if transitions, _ := parent.Value(joinTransitionsKey{}).([]string); len(transitions) > 0 && len(transitions) == len(cuts)-1 {
		for i, tr := range transitions {
			color := ""
			switch tr {
			case "flash", "fade_white":
				color = "white"
			case "fade_black":
				color = "black"
			}
			if color == "" {
				continue
			}
			outDur := min(0.18, float64(cuts[i].frames)/float64(fps)*0.22)
			inDur := min(0.22, float64(cuts[i+1].frames)/float64(fps)*0.22)
			if outDur > 0.03 {
				cuts[i].fadeOutColor, cuts[i].fadeOutSec = color, outDur
			}
			if inDur > 0.03 {
				cuts[i+1].fadeInColor, cuts[i+1].fadeInSec = color, inDur
			}
		}
	}
	originalClips, originalCuts := clips, cuts
	var report *alignmentReport
	if auto && lengths != nil {
		edit.joins = takeJoins(lengths, fps)
		for _, omission := range omit {
			edit.manual = edit.manual || omission != nil
			edit.review = edit.review && omission == nil
		}
		report = &alignmentReport{}
		if progress != nil && !edit.manual {
			progress("正在对照原片校准动作与切点", 28)
		}
		if edit.director && !edit.manual && edit.review {
			// Render a real baseline first. Every optional repair must beat it.
			report.Status = "matched"
		} else {
			clips, cuts, *report = s.autoAlign(ctx, uid, edit, clips, cuts, lengths, fps)
		}
		if edit.single && report.Cuts+report.Beats == 0 {
			report.checkWind(ctx, clips[0].path)
			result := map[string]any{"auto_alignment": *report}
			if edit.review && progress != nil {
				progress("正在逐镜检查成片", 95)
			}
			s.reviewViralEdit(ctx, uid, edit, clips[0].path, result)
			return result, nil
		}
	}
	var overrideSound []clipInfo
	var overrideMix []timedCut
	if lengths != nil {
		if spec.mode == "source" || spec.mode == "mute" {
			totalFrames := 0
			for _, cut := range cuts {
				totalFrames += cut.frames
			}
			totalSec := float64(totalFrames) / float64(fps)
			if spec.mode == "mute" {
				overrideSound = []clipInfo{{audio: false}}
				overrideMix = []timedCut{{frames: totalFrames, keep: totalSec, rawTrack: true}}
			} else {
				if spec.source == nil {
					return nil, errors.New("缺少参考音频来源视频")
				}
				audioPath, _, err := s.videoPath(ctx, uid, *spec.source, false)
				if err != nil {
					return nil, err
				}
				audioClip, err := probeVideo(ctx, audioPath, 180)
				if err != nil {
					return nil, err
				}
				overrideSound = []clipInfo{audioClip}
				overrideMix = []timedCut{{frames: totalFrames, keep: totalSec, rawTrack: true}}
			}
		}
	}
	dir, err := os.MkdirTemp("", "creator-join-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	out := filepath.Join(dir, "film.mp4")
	if lengths != nil && progress != nil {
		progress("正在按原速合成视频和音轨", 45)
	}
	var w, h int
	render := func() error {
		var args []string
		renderCtx := ctx
		if len(overrideSound) > 0 {
			args, w, h = renderJoinArgs(clips, out, cuts, fps, overrideSound, overrideMix)
		} else if report != nil && report.Cuts+report.Beats > 0 {
			var stop context.CancelFunc
			renderCtx, stop = context.WithTimeout(ctx, 120*time.Second)
			defer stop()
			args, w, h = renderJoinArgs(clips, out, cuts, fps, originalClips, originalCuts)
		} else {
			args, w, h = timedJoinArgs(clips, out, cuts, fps)
		}
		if encodeJoin(renderCtx, args, cuts, progress) != nil {
			return errors.New("后台拼接失败，请检查片段或改用本地拼接")
		}
		if lengths != nil {
			if progress != nil {
				progress("正在核对成片时长和音轨", 86)
			}
			result, err := probeVideo(ctx, out, 180)
			if err != nil || !result.audio || math.Abs(result.seconds-seconds) > 1./float64(fps) {
				return errors.New("原速成片时长异常，请重试合成")
			}
			seconds = result.seconds
		}
		return nil
	}
	// The original locally generated clips are still available. An optional
	// timing correction must never require a new provider request.
	if err = render(); err != nil && report != nil && report.Cuts+report.Beats > 0 && ctx.Err() == nil {
		if edit.single {
			return nil, err
		}
		_ = os.Remove(out)
		clips, cuts = originalClips, originalCuts
		report = &alignmentReport{Status: "fallback"}
		if progress != nil {
			progress("校准合成未成功，正在用原片段重新拼接", 45)
		}
		err = render()
	}
	if err != nil {
		return nil, err
	}
	var selection *directorSelection
	if edit.director && !edit.manual && edit.review && report != nil {
		selection = s.directMovie(ctx, uid, edit, out, originalClips, originalCuts, lengths, fps, overrideSound, overrideMix, progress)
		out, *report = selection.path, selection.alignment
	} else if report != nil {
		report.checkWind(ctx, out)
	}
	b, err := os.ReadFile(out)
	if err != nil || len(b) == 0 || len(b) >= 100000000 {
		return nil, errors.New("成片不可用或超过 100 MB")
	}
	if lengths != nil && progress != nil {
		progress("正在保存成片并提取封面", 90)
	}
	sf, err := s.Storage.SaveBytes(b, "mp4", "video/mp4", "film.mp4", "generated")
	if err != nil {
		return nil, err
	}
	poster := agent.SaveVideoPoster(ctx, s.Storage, out)
	var metadata any
	if poster != "" {
		b, _ := json.Marshal(map[string]string{"poster_url": poster})
		metadata = string(b)
	}
	_, err = s.DB.ExecContext(ctx, `INSERT INTO ai_assets (user_id,project_id,type,source,filename,mime_type,file_size,width,height,duration,metadata_json,url) VALUES (?,NULLIF(?,0),'video','ai_generated',?,'video/mp4',?,?,?,?,?,?)`, uid, pid, sf.Filename, sf.FileSize, w, h, math.Round(seconds), metadata, sf.URL)
	if err != nil {
		s.Storage.DeleteByURL(sf.URL)
		if poster != "" {
			s.Storage.DeleteByURL(poster)
		}
		return nil, errors.New("成片保存失败")
	}
	result := map[string]any{"kind": "video", "url": sf.URL, "poster_url": poster, "width": w, "height": h, "duration": seconds}
	if len(timings) > 0 {
		result["take_timing"] = timings
	}
	if selection != nil {
		if rows := selectedTimings(timings, originalCuts, selection.plan, fps); len(rows) > 0 {
			result["take_timing"] = rows
		}
		result["viral_director"] = selection.report
		result["viral_review"] = selection.review
		result["auto_alignment"] = *report
	} else if report != nil {
		result["auto_alignment"] = *report
		if edit.review && progress != nil {
			progress("正在逐镜检查成片", 95)
		}
		s.reviewViralEdit(ctx, uid, edit, out, result)
	}
	return result, nil
}

func (s *Service) ownedVideo(ctx context.Context, uid int64, ref agent.Reference) (string, int64, error) {
	return s.videoPath(ctx, uid, ref, false)
}

func (s *Service) videoPath(ctx context.Context, uid int64, ref agent.Reference, generated bool) (string, int64, error) {
	var one int
	u := ref.URL
	allowed := strings.HasPrefix(u, "/storage/") && !strings.HasPrefix(u, "/storage/private/") && !strings.Contains(u, "..")
	if !allowed {
		allowed = storage.IsImageCDN(u)
	}
	if ref.Kind != "video" || !allowed {
		return "", 0, errors.New("只能拼接本人已保存的视频")
	}
	if generated {
		if s.DB.QueryRowContext(ctx, "SELECT 1 FROM ai_assets WHERE user_id=? AND BINARY url=? AND type='video' AND source='ai_generated' AND COALESCE(project_id,0)=? LIMIT 1", uid, u, projectFromCtx(ctx)).Scan(&one) != nil {
			return "", 0, errors.New("仅可合成本次项目下本人生成的视频")
		}
	} else if s.DB.QueryRowContext(ctx, "SELECT 1 FROM ai_assets WHERE user_id=? AND BINARY url=? AND type='video' LIMIT 1", uid, u).Scan(&one) != nil {
		return "", 0, errors.New("只能拼接本人已保存的视频")
	}
	return s.Storage.EnsureLocalMedia(ctx, u)
}

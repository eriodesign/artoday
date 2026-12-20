package flowrun

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"

	"creator-backend/internal/storage"
)

const (
	maxMusicCues    = 32
	maxAmbienceCues = 32
	maxSfxCues      = 64
	maxLoopRepeats  = 24
)

// Each legacy bed starts at program time zero. Only the server populates its local path.
type episodeBed struct {
	URL    string `json:"url"`
	Level  int    `json:"level"`
	Loop   bool   `json:"loop,omitempty"`
	path   string
	format string
	dur    float64
}

// episodeCue positions one audio clip on the absolute program timeline so music,
// scene room tone and transition SFX glide across shot and scene cuts without
// stopping or clicking.
type episodeCue struct {
	URL          string  `json:"url"`
	Name         string  `json:"name,omitempty"`
	Start        float64 `json:"start"`
	End          float64 `json:"end,omitempty"` // 0 means through the end of the episode
	SourceOffset float64 `json:"source_offset,omitempty"`
	Level        int     `json:"level"`
	Loop         bool    `json:"loop,omitempty"`
	FadeIn       float64 `json:"fade_in,omitempty"`
	FadeOut      float64 `json:"fade_out,omitempty"`
	path         string
	format       string
	dur          float64
}

type episodeMix struct {
	Clean        bool         `json:"clean"`
	Loudnorm     bool         `json:"loudnorm,omitempty"`
	SmoothDuck   bool         `json:"smooth_duck,omitempty"`
	Music        *episodeBed  `json:"music,omitempty"`
	Effects      *episodeBed  `json:"effects,omitempty"`
	MusicCues    []episodeCue `json:"music_cues,omitempty"`
	AmbienceCues []episodeCue `json:"ambience_cues,omitempty"`
	SfxCues      []episodeCue `json:"sfx_cues,omitempty"`
}

var errMix = errors.New("请使用自己上传的 MP3 或 WAV 音轨，并检查混音音量")

func (m *episodeMix) beds() []*episodeBed {
	if m == nil {
		return nil
	}
	return []*episodeBed{m.Music, m.Effects}
}

func (m *episodeMix) hasAudio() bool {
	if m == nil {
		return false
	}
	return m.Music != nil || m.Effects != nil || len(m.MusicCues) > 0 || len(m.AmbienceCues) > 0 || len(m.SfxCues) > 0
}

func validateAudioRef(u string, level int) (string, error) {
	if level < 0 || level > 100 || len(u) > 2048 || strings.Contains(u, "..") || strings.ContainsAny(u, "?#") ||
		(!strings.HasPrefix(u, "/storage/") && !storage.IsImageCDN(u)) || strings.HasPrefix(u, "/storage/private/") {
		return "", errMix
	}
	switch strings.ToLower(filepath.Ext(u)) {
	case ".mp3":
		return "mp3", nil
	case ".wav":
		return "wav", nil
	default:
		return "", errMix
	}
}

func finiteNonNeg(v float64, maxVal float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0) && v >= 0 && v <= maxVal
}

func validateCues(cues []episodeCue, limit int) error {
	if len(cues) > limit {
		return errMix
	}
	for i := range cues {
		c := &cues[i]
		format, err := validateAudioRef(c.URL, c.Level)
		if err != nil {
			return err
		}
		if !finiteNonNeg(c.Start, 3600) || !finiteNonNeg(c.End, 3600) || !finiteNonNeg(c.SourceOffset, 3600) ||
			!finiteNonNeg(c.FadeIn, 30) || !finiteNonNeg(c.FadeOut, 30) {
			return errMix
		}
		if c.End > 0 && c.End <= c.Start {
			return errMix
		}
		c.format = format
	}
	return nil
}

func (m *episodeMix) validate() error {
	if m == nil {
		return nil
	}
	for _, track := range m.beds() {
		if track == nil {
			continue
		}
		format, err := validateAudioRef(track.URL, track.Level)
		if err != nil {
			return err
		}
		track.format = format
	}
	if err := validateCues(m.MusicCues, maxMusicCues); err != nil {
		return err
	}
	if err := validateCues(m.AmbienceCues, maxAmbienceCues); err != nil {
		return err
	}
	return validateCues(m.SfxCues, maxSfxCues)
}

func probeAudioDuration(ctx context.Context, path, format string) float64 {
	b, err := exec.CommandContext(ctx, "ffprobe", "-v", "error", "-protocol_whitelist", "file", "-f", format,
		"-show_entries", "stream=duration:format=duration", "-of", "json", path).Output()
	if err != nil {
		return 0
	}
	var info struct {
		Streams []struct{ Duration string }
		Format  struct{ Duration string }
	}
	if json.Unmarshal(b, &info) != nil {
		return 0
	}
	if d, err := strconv.ParseFloat(info.Format.Duration, 64); err == nil && d > 0 {
		return d
	}
	for _, s := range info.Streams {
		if d, err := strconv.ParseFloat(s.Duration, 64); err == nil && d > 0 {
			return d
		}
	}
	return 0
}

func (s *Service) resolveOwnedAudio(ctx context.Context, uid int64, url, format string) (string, float64, error) {
	var one int
	if s.DB.QueryRowContext(ctx, "SELECT 1 FROM ai_assets WHERE user_id=? AND BINARY url=? AND type='audio' LIMIT 1", uid, url).Scan(&one) != nil {
		return "", 0, errMix
	}
	path, size, err := s.Storage.EnsureLocalMedia(ctx, url)
	if err != nil || size > 512<<20 {
		return "", 0, errMix
	}
	return path, probeAudioDuration(ctx, path, format), nil
}

func (s *Service) resolveBeds(ctx context.Context, uid int64, m *episodeMix) error {
	if m == nil {
		return nil
	}
	for _, t := range m.beds() {
		if t == nil {
			continue
		}
		path, dur, err := s.resolveOwnedAudio(ctx, uid, t.URL, t.format)
		if err != nil {
			return err
		}
		t.path, t.dur = path, dur
	}
	for _, list := range [][]episodeCue{m.MusicCues, m.AmbienceCues, m.SfxCues} {
		for i := range list {
			path, dur, err := s.resolveOwnedAudio(ctx, uid, list[i].URL, list[i].format)
			if err != nil {
				return err
			}
			list[i].path, list[i].dur = path, dur
		}
	}
	return nil
}

// buildCueChain renders one positioned cue with optional seamless crossfaded
// looping (so BGM / ambience never hits abrupt silence mid-scene) and equal-power
// qsin fade-in / fade-out curves for click-free J-Cut / L-Cut transitions.
func buildCueChain(inIdx int, tag string, c episodeCue, programSeconds int, defaultFadeIn, defaultFadeOut float64) (string, string, bool) {
	total := float64(programSeconds)
	if c.Level == 0 || c.Start >= total-0.02 {
		return "", "", false
	}
	end := c.End
	if end <= 0 || end > total {
		end = total
	}
	span := end - c.Start
	if span <= 0.02 {
		return "", "", false
	}
	off := c.SourceOffset
	avail := c.dur - off
	if c.dur > 0 && avail <= 0.2 {
		off = 0
		avail = c.dur
	}

	var parts []string
	head := fmt.Sprintf("[%d:a:0]", inIdx)
	if off > 0.005 {
		head += fmt.Sprintf("atrim=start=%.3f,asetpts=N/SR/TB,", off)
	}
	head += "aresample=48000,aformat=channel_layouts=stereo,asetpts=N/SR/TB"

	cur := tag + "src"
	if c.Loop && avail > 0.2 && span > avail-0.05 {
		if avail >= 3.0 {
			xf := math.Min(1.5, avail*0.25)
			step := avail - xf
			reps := int(math.Ceil((span - xf) / step))
			if reps < 2 {
				reps = 2
			}
			if reps <= maxLoopRepeats {
				// Equal-power crossfaded loop eliminates seams and hard restarts.
				var splitOuts strings.Builder
				for k := 0; k < reps; k++ {
					fmt.Fprintf(&splitOuts, "[%slp%d]", tag, k)
				}
				parts = append(parts, fmt.Sprintf("%s,atrim=duration=%.3f,asetpts=N/SR/TB,asplit=%d%s", head, avail, reps, splitOuts.String()))
				prev := fmt.Sprintf("[%slp0]", tag)
				for k := 1; k < reps; k++ {
					nextOut := fmt.Sprintf("[%slx%d]", tag, k)
					if k == reps-1 {
						nextOut = fmt.Sprintf("[%s]", cur)
					}
					parts = append(parts, fmt.Sprintf("%s[%slp%d]acrossfade=d=%.3f:c1=qsin:c2=qsin%s", prev, tag, k, xf, nextOut))
					prev = nextOut
				}
			} else {
				parts = append(parts, fmt.Sprintf("%s,aloop=loop=-1:size=2000000000[%s]", head, cur))
			}
		} else {
			parts = append(parts, fmt.Sprintf("%s,aloop=loop=-1:size=2000000000[%s]", head, cur))
		}
	} else {
		parts = append(parts, fmt.Sprintf("%s,apad[%s]", head, cur))
	}

	fi := c.FadeIn
	if fi <= 0 {
		fi = defaultFadeIn
	}
	fo := c.FadeOut
	if fo <= 0 {
		fo = defaultFadeOut
	}
	if fi > span/2 {
		fi = span / 2
	}
	if fo > span/2 {
		fo = span / 2
	}
	tail := fmt.Sprintf("[%s]atrim=duration=%.3f,asetpts=N/SR/TB,volume=%.3f", cur, span, float64(c.Level)/100)
	if fi > 0.005 {
		tail += fmt.Sprintf(",afade=t=in:d=%.3f:curve=qsin", fi)
	}
	if fo > 0.005 {
		tail += fmt.Sprintf(",afade=t=out:st=%.3f:d=%.3f:curve=qsin", math.Max(0, span-fo), fo)
	}
	if c.Start > 0.001 {
		tail += fmt.Sprintf(",adelay=%d:all=1,asetpts=N/SR/TB", int(math.Round(c.Start*1000)))
	}
	outLabel := "[" + tag + "]"
	tail += fmt.Sprintf(",apad,atrim=start=0:end=%d,asetpts=N/SR/TB%s", programSeconds, outLabel)
	parts = append(parts, tail)
	return strings.Join(parts, ";"), outLabel, true
}

// Add program-length audio buses after the last picture cut. Music and scene
// ambience run on absolute program time so shot transitions never interrupt the
// score. Smooth vocal-band sidechain compression ducks only music during speech.
func (m *episodeMix) filter(args []string, next, seconds int) ([]string, string, error) {
	if !m.hasAudio() {
		if m != nil && m.Loudnorm {
			return append(args, "-filter_complex", "[0:a]loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000,aformat=channel_layouts=stereo,alimiter=limit=0.90:level=0:latency=1[program]"), "[program]", nil
		}
		return args, "0:a:0", nil
	}

	var filters []string
	var musicLabels []string
	var bedLabels []string

	// Legacy single-bed inputs (kept 100% compatible with existing tests & plans).
	addLegacyBed := func(t *episodeBed, tag string, isMusic bool) error {
		if t == nil || t.Level == 0 {
			return nil
		}
		if t.path == "" || t.format == "" {
			return errMix
		}
		args = append(args, "-protocol_whitelist", "file", "-f", t.format, "-i", t.path)
		if t.Loop {
			dur := t.dur
			if dur == 0 {
				dur = probeAudioDuration(context.Background(), t.path, t.format)
			}
			cue := episodeCue{URL: t.URL, Start: 0, End: float64(seconds), Level: t.Level, Loop: true, FadeIn: 0.08, FadeOut: 0.50, path: t.path, format: t.format, dur: dur}
			chain, lbl, ok := buildCueChain(next, tag, cue, seconds, 0.08, 0.50)
			if ok {
				filters = append(filters, chain)
				if isMusic {
					musicLabels = append(musicLabels, lbl)
				} else {
					bedLabels = append(bedLabels, lbl)
				}
			}
		} else {
			lbl := "[" + tag + "]"
			bed := fmt.Sprintf("[%d:a:0]aresample=48000,aformat=channel_layouts=stereo,asetpts=N/SR/TB,apad,atrim=duration=%d,volume=%.3f,afade=t=in:d=0.08,afade=t=out:st=%.2f:d=0.50%s",
				next, seconds, float64(t.Level)/100, math.Max(0, float64(seconds)-0.5), lbl)
			filters = append(filters, bed)
			if isMusic {
				musicLabels = append(musicLabels, lbl)
			} else {
				bedLabels = append(bedLabels, lbl)
			}
		}
		next++
		return nil
	}

	if err := addLegacyBed(m.Music, "legm", true); err != nil {
		return nil, "", err
	}
	if err := addLegacyBed(m.Effects, "lege", false); err != nil {
		return nil, "", err
	}

	addCueList := func(cues []episodeCue, prefix string, defIn, defOut float64, isMusic bool) error {
		for i, c := range cues {
			if c.Level == 0 {
				continue
			}
			if c.path == "" || c.format == "" {
				return errMix
			}
			if c.Loop && c.dur == 0 {
				c.dur = probeAudioDuration(context.Background(), c.path, c.format)
			}
			args = append(args, "-protocol_whitelist", "file", "-f", c.format, "-i", c.path)
			in := next
			next++
			fi := defIn
			if c.Start <= 0.05 && c.FadeIn == 0 {
				fi = 0.08
			}
			chain, lbl, ok := buildCueChain(in, fmt.Sprintf("%s%d", prefix, i), c, seconds, fi, defOut)
			if ok {
				filters = append(filters, chain)
				if isMusic {
					musicLabels = append(musicLabels, lbl)
				} else {
					bedLabels = append(bedLabels, lbl)
				}
			}
		}
		return nil
	}

	if err := addCueList(m.MusicCues, "mc", 1.2, 2.0, true); err != nil {
		return nil, "", err
	}
	if err := addCueList(m.AmbienceCues, "ac", 1.0, 1.2, false); err != nil {
		return nil, "", err
	}
	if err := addCueList(m.SfxCues, "sc", 0.02, 0.08, false); err != nil {
		return nil, "", err
	}

	if len(musicLabels) == 0 && len(bedLabels) == 0 {
		if m.Loudnorm {
			return append(args, "-filter_complex", "[0:a]loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000,aformat=channel_layouts=stereo,alimiter=limit=0.90:level=0:latency=1[program]"), "[program]", nil
		}
		return args, "0:a:0", nil
	}

	var rootFilters []string
	var mixInputs []string
	if len(musicLabels) > 0 {
		rootFilters = append(rootFilters, "[0:a]asplit=2[speech][key]")
	} else {
		rootFilters = append(rootFilters, "[0:a]anull[speech]")
	}
	mixInputs = append(mixInputs, "[speech]")
	filters = append(rootFilters, filters...)

	if len(musicLabels) > 0 {
		scoreIn := musicLabels[0]
		if len(musicLabels) > 1 {
			filters = append(filters, fmt.Sprintf("%samix=inputs=%d:duration=first:normalize=0:dropout_transition=0[score_bus]", strings.Join(musicLabels, ""), len(musicLabels)))
			scoreIn = "[score_bus]"
		}
		smooth := m.SmoothDuck || len(m.MusicCues) > 0
		if smooth {
			// Vocal-band key + longer release prevents pumping between phrases.
			filters = append(filters, fmt.Sprintf("[key]highpass=f=180,lowpass=f=3600[vkey];%s[vkey]sidechaincompress=threshold=0.020:ratio=3.5:attack=35:release=950:makeup=1[music_ducked]", scoreIn))
		} else {
			filters = append(filters, fmt.Sprintf("%s[key]sidechaincompress=threshold=0.023:ratio=3:attack=24:release=460:makeup=1[music_ducked]", scoreIn))
		}
		mixInputs = append(mixInputs, "[music_ducked]")
	}
	mixInputs = append(mixInputs, bedLabels...)

	master := fmt.Sprintf("%samix=inputs=%d:duration=first:normalize=0:dropout_transition=0", strings.Join(mixInputs, ""), len(mixInputs))
	if m.Loudnorm {
		master += ",loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000,aformat=channel_layouts=stereo"
	}
	master += ",alimiter=limit=0.90:level=0:latency=1[program]"
	filters = append(filters, master)
	return append(args, "-filter_complex", strings.Join(filters, ";")), "[program]", nil
}

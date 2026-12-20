package flowrun

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"log"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"creator-backend/internal/agent"
)

type episodeShot struct {
	Reading       string        `json:"reading,omitempty"`
	Delivery      string        `json:"delivery,omitempty"`
	Offscreen     bool          `json:"offscreen,omitempty"`
	Face          string        `json:"face,omitempty"`
	Transition    string        `json:"transition,omitempty"`
	TransitionMs  int           `json:"transition_ms,omitempty"`
	Sync          *dialogueSync `json:"sync,omitempty"`
	Seconds       int
	Subtitle      string
	Speaker, Line string
	Audio         string `json:"audio,omitempty"`
}
type resolvedAudioSample struct {
	index  int
	path   string
	format string
}
type episodePlan struct {
	Mix         *episodeMix       `json:"mix,omitempty"`
	GuideVoices map[string]string `json:"guide_voices,omitempty"`
	// Clean uploaded audio reference samples per role (WAV/MP3, never added to timeline).
	AudioSamples map[string]string `json:"audio_samples,omitempty"`
	// Preceding episode video samples are appended as owned video bindings, never as timeline shots.
	SampleSeconds          []int  `json:"voice_samples,omitempty"`
	SpeechModel            string `json:"speech_model,omitempty"`
	LipsyncModel           string `json:"lipsync_model,omitempty"`
	DubbingLipsync         bool   `json:"dubbing_lipsync,omitempty"`
	Ratio, Language        string
	Shots                  []episodeShot
	Voices                 map[string]string
	audioSampleFiles       []resolvedAudioSample
	gateway                *SuanxiVoiceContext
	width, height, seconds int
}

var episodeLanguages = map[string]string{"zh": "zho", "en": "eng", "ja": "jpn", "ko": "kor", "fr": "fra", "de": "deu", "es": "spa"}

func parseEpisode(raw any) (episodePlan, error) {
	var plan episodePlan
	invalid := errors.New("短剧时间线无效，请检查画幅、语言、镜头和时长")
	b, err := json.Marshal(raw)
	if err != nil || json.Unmarshal(b, &plan) != nil || len(plan.Shots) < 2 || len(plan.Shots) > 450 || episodeLanguages[plan.Language] == "" {
		return plan, invalid
	}
	switch plan.Ratio {
	case "9:16":
		plan.width, plan.height = 720, 1280
	case "16:9":
		plan.width, plan.height = 1280, 720
	case "1:1":
		plan.width, plan.height = 720, 720
	case "3:4":
		plan.width, plan.height = 720, 960
	default:
		return plan, invalid
	}
	for _, shot := range plan.Shots {
		if shot.Seconds < 4 || shot.Seconds > 15 || utf8.RuneCountInString(shot.Subtitle) > 300 || strings.ContainsRune(shot.Subtitle, 0) {
			return plan, invalid
		}
		if shot.Audio != "" && (plan.Voices != nil || (shot.Audio != "dialogue" && shot.Audio != "mute")) {
			return plan, invalid
		}
		switch shot.Transition {
		case "", "cut", "dissolve", "fade_black":
		default:
			return plan, invalid
		}
		if shot.TransitionMs != 0 && (shot.TransitionMs < 200 || shot.TransitionMs > 1500) {
			return plan, invalid
		}
		switch shot.Face {
		case "", "auto", "left", "right", "off":
		default:
			return plan, invalid
		}
		plan.seconds += shot.Seconds
	}
	if plan.seconds > 3600 {
		return plan, invalid
	}
	if err = plan.Mix.validate(); err != nil {
		return plan, err
	}
	if _, err = plan.guides(); err != nil {
		return plan, err
	}
	if _, err = plan.dialogueJobs(); err != nil {
		return plan, err
	}
	_, err = plan.voiceJobs()
	return plan, err
}

func (s *Service) concatEpisode(parent context.Context, uid int64, refs []agent.Reference, raw any, progress func(string, int)) (map[string]any, error) {
	plan, err := parseEpisode(raw)
	if err != nil {
		return nil, err
	}
	pid := projectFromCtx(parent)
	if pid <= 0 || uid <= 0 || len(refs) != len(plan.Shots)+len(plan.SampleSeconds) {
		return nil, errors.New("请检查项目和短剧镜头数量")
	}
	if !CanJoinVideo() {
		return nil, errors.New("后台编码器不可用")
	}
	timeout := 2 * time.Hour
	if jobs, _ := plan.dialogueJobs(); len(jobs) > 0 {
		if !DialogueAvailable() {
			return nil, errSyncMissing
		}
		timeout += time.Duration(plan.seconds) * 15 * time.Second
		anchors := map[string]string{}
		for _, j := range jobs {
			if j.Reference == 0 {
				continue
			}
			role := plan.Shots[j.Index-1].Sync.Role
			url := strings.SplitN(refs[j.Reference-1].URL, "?", 2)[0]
			if other, ok := anchors[url]; ok && other != role {
				return nil, errSyncConfig
			}
			anchors[url] = role
		}
	}
	ctx, cancel := context.WithTimeout(parent, timeout)
	defer cancel()
	if s.Engine != nil && s.Engine.RustAI != nil {
		speechModel := strings.TrimSpace(plan.SpeechModel)
		if speechModel == "" {
			speechModel = s.resolveCreationModel(ctx, uid, "speech")
		}
		lipsyncModel := strings.TrimSpace(plan.LipsyncModel)
		if lipsyncModel == "" {
			lipsyncModel = s.resolveCreationModel(ctx, uid, "lipsync")
		}
		plan.gateway = &SuanxiVoiceContext{
			Client:       s.Engine.RustAI,
			APIKey:       s.engineKey(ctx, uid),
			SpeechModel:  speechModel,
			LipsyncModel: lipsyncModel,
			Storage:      s.Storage,
		}
	}
	if err = s.resolveBeds(ctx, uid, plan.Mix); err != nil {
		return nil, err
	}
	if len(plan.AudioSamples) > 0 {
		roles := make([]string, 0, len(plan.AudioSamples))
		for role := range plan.AudioSamples {
			roles = append(roles, role)
		}
		sortStrings(roles)
		usedURL := map[string]bool{}
		for i, role := range roles {
			u := plan.AudioSamples[role]
			if usedURL[u] {
				return nil, errSyncConfig
			}
			usedURL[u] = true
			format, err := validateAudioRef(u, 100)
			if err != nil {
				return nil, errSyncConfig
			}
			path, _, err := s.resolveOwnedAudio(ctx, uid, u, format)
			if err != nil {
				return nil, errSyncConfig
			}
			plan.audioSampleFiles = append(plan.audioSampleFiles, resolvedAudioSample{index: i + 1, path: path, format: format})
		}
	}
	paths := make([]string, len(refs))
	var total int64
	for i, ref := range refs {
		path, size, err := s.ownedVideo(ctx, uid, ref)
		if err != nil {
			return nil, fmt.Errorf("%d · %w", i+1, err)
		}
		total += size
		if size > 512<<20 || total > 16<<30 {
			return nil, errors.New("短剧素材超过大小限制")
		}
		paths[i] = path
	}
	dir, err := os.MkdirTemp("", "creator-episode-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	out, err := renderEpisode(ctx, dir, plan, paths, progress)
	if err != nil {
		return nil, err
	}
	sf, err := s.Storage.SaveFilm(out)
	if err != nil {
		return nil, errors.New("成片保存失败")
	}
	_, err = s.DB.ExecContext(ctx, `INSERT INTO ai_assets (user_id,project_id,type,source,filename,mime_type,file_size,width,height,duration,url) VALUES (?,?,'video','ai_generated',?,'video/mp4',?,?,?,?,?)`, uid, pid, sf.Filename, sf.FileSize, plan.width, plan.height, plan.seconds, sf.URL)
	if err != nil {
		s.Storage.DeleteByURL(sf.URL)
		return nil, errors.New("成片保存失败")
	}
	return map[string]any{"kind": "video", "url": sf.URL, "width": plan.width, "height": plan.height, "duration": plan.seconds}, nil
}

func (p episodePlan) dubbingLipsyncMode() string {
	if p.Voices == nil || !p.DubbingLipsync {
		return ""
	}
	if isCloudLipsyncModel(p.LipsyncModel) && p.gateway != nil && p.gateway.Client != nil && p.gateway.APIKey != "" {
		return "cloud"
	}
	return ""
}

func shotTransitionSec(shot episodeShot, prevSec int) float64 {
	if shot.Transition != "dissolve" && shot.Transition != "fade_black" {
		return 0
	}
	ms := shot.TransitionMs
	if ms <= 0 {
		if shot.Transition == "fade_black" {
			ms = 700
		} else {
			ms = 500
		}
	}
	d := float64(ms) / 1000.0
	limit := float64(min(prevSec, shot.Seconds)) * 0.35
	if d > limit {
		d = limit
	}
	if d < 0.2 {
		d = 0.2
	}
	return d
}

func joinWithTransitions(ctx context.Context, dir, listPath string, takeNames []string, shots []episodeShot, totalSec int) (string, error) {
	args := []string{"-v", "error", "-nostdin", "-xerror"}
	for _, name := range takeNames {
		args = append(args, "-i", filepath.Join(dir, name))
	}
	audioIn := len(takeNames)
	args = append(args, "-f", "concat", "-safe", "1", "-protocol_whitelist", "file", "-i", listPath)

	var filters []string
	for i, shot := range shots {
		dur := float64(shot.Seconds)
		chain := fmt.Sprintf("[%d:v:0]fps=30,format=yuv420p,setpts=PTS-STARTPTS", i)
		if i > 0 && shot.Transition == "fade_black" {
			half := shotTransitionSec(shot, shots[i-1].Seconds) / 2.0
			chain += fmt.Sprintf(",fade=t=in:st=0:d=%.3f", half)
		}
		if i+1 < len(shots) {
			next := shots[i+1]
			if next.Transition == "fade_black" {
				half := shotTransitionSec(next, shot.Seconds) / 2.0
				chain += fmt.Sprintf(",fade=t=out:st=%.3f:d=%.3f", math.Max(0, dur-half), half)
			} else if next.Transition == "dissolve" {
				d := shotTransitionSec(next, shot.Seconds)
				chain += fmt.Sprintf(",tpad=stop_mode=clone:stop_duration=%.3f", d)
			}
		}
		chain += ",settb=AVTB,setpts=PTS-STARTPTS"
		filters = append(filters, fmt.Sprintf("%s[v%d]", chain, i))
	}

	cur := "[v0]"
	cum := float64(shots[0].Seconds)
	for i := 1; i < len(shots); i++ {
		nextLbl := fmt.Sprintf("[vm%d]", i)
		if i == len(shots)-1 {
			nextLbl = "[vout]"
		}
		if shots[i].Transition == "dissolve" {
			d := shotTransitionSec(shots[i], shots[i-1].Seconds)
			filters = append(filters, fmt.Sprintf("%s[v%d]xfade=transition=fade:duration=%.3f:offset=%.3f,settb=AVTB,setpts=PTS-STARTPTS%s", cur, i, d, cum, nextLbl))
		} else {
			filters = append(filters, fmt.Sprintf("%s[v%d]concat=n=2:v=1:a=0,settb=AVTB,setpts=PTS-STARTPTS%s", cur, i, nextLbl))
		}
		cur = nextLbl
		cum += float64(shots[i].Seconds)
	}

	joined := filepath.Join(dir, "joined.mkv")
	args = append(args,
		"-filter_complex", strings.Join(filters, ";"),
		"-map", "[vout]",
		"-map", fmt.Sprintf("%d:a:0", audioIn),
		"-r", "30",
		"-t", strconv.Itoa(totalSec),
		"-c:v", "libx264", "-threads", "2", "-preset", "veryfast", "-bf", "0", "-crf", "20", "-maxrate", "4M", "-bufsize", "8M", "-pix_fmt", "yuv420p",
		"-c:a", "pcm_s16le",
		joined,
	)
	if out, err := exec.CommandContext(ctx, "ffmpeg", args...).CombinedOutput(); err != nil {
		log.Printf("[episode] joinWithTransitions ffmpeg failed: %v\n%s", err, strings.TrimSpace(string(out)))
		return "", errors.New("镜头转场合成失败")
	}
	return joined, nil
}

func srtTime(sec int) string { return fmt.Sprintf("%02d:%02d:%02d,000", sec/3600, sec/60%60, sec%60) }

// Encode one shot at a time. PCM intermediates avoid per-shot AAC encoder delay.
// Only generated numeric filenames are ever interpolated into the concat manifest.
func renderEpisode(ctx context.Context, dir string, p episodePlan, paths []string, progress func(string, int)) (string, error) {
	jobs, err := p.dialogueJobs()
	if err != nil {
		return "", err
	}
	if len(paths) != len(p.Shots)+len(p.SampleSeconds) {
		return "", errSyncConfig
	}
	for i, seconds := range p.SampleSeconds {
		// Normalize separately. Only the job's reference reader may see these files.
		index := len(p.Shots) + i
		if err := normalizeTake(ctx, paths[index], filepath.Join(dir, sampleName(index+1)), p.width, p.height, seconds, dubTrack{requireAudio: true}); err != nil {
			return "", fmt.Errorf("角色样音 %d · %w", i+1, err)
		}
	}
	for _, sample := range p.audioSampleFiles {
		outWav := filepath.Join(dir, audioSampleName(sample.index))
		if err := exec.CommandContext(ctx, "ffmpeg", "-v", "error", "-nostdin", "-xerror",
			"-protocol_whitelist", "file", "-f", sample.format, "-i", sample.path,
			"-vn", "-t", "30", "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", outWav).Run(); err != nil {
			return "", fmt.Errorf("角色干声样音 %d · 转码失败", sample.index)
		}
	}
	prep := 90
	if len(jobs) > 0 {
		prep = 15
	}
	if len(p.GuideVoices) > 0 {
		if progress != nil {
			progress("正在录制角色台词", 1)
		}
		if err = prepareGuides(ctx, dir, p, jobs); err != nil {
			return "", err
		}
	}
	tracks, err := p.synthesize(ctx, dir)
	if err != nil {
		return "", err
	}
	type take struct {
		track   dubTrack
		path    string
		seconds int
	}
	files := map[take]string{}
	takeNames := make([]string, len(p.Shots))
	hasTransitions := false
	dubLipMode := p.dubbingLipsyncMode()
	var manifest, captions strings.Builder
	at, cue := 0, 0
	for i, shot := range p.Shots {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		if i > 0 && (shot.Transition == "dissolve" || shot.Transition == "fade_black") {
			hasTransitions = true
		}
		track := tracks[i]
		track.requireAudio = shot.Audio == "dialogue"
		track.mute = track.mute || shot.Audio == "mute" || (p.Mix != nil && p.Mix.Clean && shot.Audio == "" && track.path == "")
		if p.Mix != nil && p.Mix.Clean && shot.Sync == nil && !track.mute && track.path == "" && shot.Audio == "dialogue" {
			return "", errSyncConfig
		}
		key := take{track, paths[i], shot.Seconds}
		name, ok := files[key]
		needsUniqueTake := shot.Sync != nil || (dubLipMode != "" && track.path != "" && !shot.Offscreen && shot.Face != "off")
		if !ok || needsUniqueTake {
			name = fmt.Sprintf("%04d.mkv", i)
			if err := normalizeTake(ctx, key.path, filepath.Join(dir, name), p.width, p.height, shot.Seconds, key.track); err != nil {
				return "", fmt.Errorf("%d · %w", i+1, err)
			}
			if !needsUniqueTake {
				files[key] = name
			}
		}
		takeNames[i] = name
		fmt.Fprintf(&manifest, "file '%s'\nduration %d\n", name, shot.Seconds)
		if text := strings.Join(strings.Fields(shot.Subtitle), " "); text != "" {
			cue++
			fmt.Fprintf(&captions, "%d\n%s --> %s\n%s\n\n", cue, srtTime(at), srtTime(at+shot.Seconds), html.EscapeString(text))
		}
		at += shot.Seconds
		if progress != nil {
			progress(fmt.Sprintf("转码 %d / %d", i+1, len(p.Shots)), 2+(prep-2)*(i+1)/len(p.Shots))
		}
	}
	if len(jobs) > 0 {
		useCloudLipsync := isCloudLipsyncModel(p.LipsyncModel) && p.gateway != nil && p.gateway.Client != nil && p.gateway.APIKey != ""
		origFaces := make([]string, len(jobs))
		if useCloudLipsync {
			for i := range jobs {
				origFaces[i] = jobs[i].Face
				jobs[i].Face = "off"
			}
		}
		if err = processDialogue(ctx, dir, jobs, progress); err != nil {
			return "", err
		}
		if useCloudLipsync {
			for i, j := range jobs {
				if origFaces[i] == "off" {
					continue
				}
				if progress != nil {
					progress(fmt.Sprintf("口型同步 · 第 %d 镜 · %d / %d", j.Index, i+1, len(jobs)), 60+30*(i+1)/len(jobs))
				}
				takePath := filepath.Join(dir, j.File)
				speechWav := filepath.Join(dir, fmt.Sprintf("sync-aud-%04d.wav", j.Index))
				if err := exec.CommandContext(ctx, "ffmpeg", "-v", "error", "-nostdin", "-y", "-i", takePath, "-vn", "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", speechWav).Run(); err != nil {
					return "", errors.New("提取对白音轨失败")
				}
				if err := cloudLipsyncShot(ctx, p.gateway, takePath, speechWav, p.width, p.height, p.Shots[j.Index-1].Seconds); err != nil {
					return "", fmt.Errorf("%d · %w", j.Index, err)
				}
			}
		}
	}
	if dubLipMode == "cloud" {
		var lipShots []int
		for i, shot := range p.Shots {
			if tracks[i].path != "" && !shot.Offscreen && shot.Face != "off" {
				lipShots = append(lipShots, i)
			}
		}
		for k, idx := range lipShots {
			if progress != nil {
				progress(fmt.Sprintf("口型同步 · 第 %d 镜 · %d / %d", idx+1, k+1, len(lipShots)), 55+35*(k+1)/len(lipShots))
			}
			takePath := filepath.Join(dir, fmt.Sprintf("%04d.mkv", idx))
			if _, statErr := os.Stat(takePath); statErr != nil {
				// Deduped shot: copy from cached take so cloud lipsync does not mutate another shot.
				if err := normalizeTake(ctx, paths[idx], takePath, p.width, p.height, p.Shots[idx].Seconds, tracks[idx]); err != nil {
					return "", fmt.Errorf("%d · %w", idx+1, err)
				}
			}
			dubWav := filepath.Join(dir, fmt.Sprintf("dub-ls-%04d.wav", idx))
			af := tracks[idx].filter + fmt.Sprintf("aresample=48000,aformat=channel_layouts=stereo,asetpts=N/SR/TB,apad,atrim=duration=%d", p.Shots[idx].Seconds)
			if err := exec.CommandContext(ctx, "ffmpeg", "-v", "error", "-nostdin", "-y", "-i", tracks[idx].path, "-af", af, "-c:a", "pcm_s16le", dubWav).Run(); err != nil {
				return "", errors.New("口型音频准备失败")
			}
			if err := cloudLipsyncShot(ctx, p.gateway, takePath, dubWav, p.width, p.height, p.Shots[idx].Seconds); err != nil {
				return "", fmt.Errorf("%d · %w", idx+1, err)
			}
		}
	}
	list := filepath.Join(dir, "list.txt")
	if err := os.WriteFile(list, []byte(manifest.String()), 0600); err != nil {
		return "", err
	}
	var args []string
	if hasTransitions {
		if progress != nil {
			progress("渲染场景平滑转场", 88)
		}
		joined, err := joinWithTransitions(ctx, dir, list, takeNames, p.Shots, at)
		if err != nil {
			return "", err
		}
		args = []string{"-v", "error", "-nostdin", "-xerror", "-protocol_whitelist", "file", "-i", joined}
	} else {
		args = []string{"-v", "error", "-nostdin", "-xerror", "-f", "concat", "-safe", "1", "-protocol_whitelist", "file", "-i", list}
	}
	if cue > 0 {
		sub := filepath.Join(dir, "captions.srt")
		if err := os.WriteFile(sub, []byte(captions.String()), 0600); err != nil {
			return "", err
		}
		args = append(args, "-f", "srt", "-i", sub)
	}
	if progress != nil {
		progress("整集混音与字幕封装", 92)
	}
	args, audioMap, err := p.Mix.filter(args, 1+min(1, cue), at)
	if err != nil {
		return "", err
	}
	args = append(args, "-map", "0:v:0", "-map", audioMap)
	if cue > 0 {
		args = append(args, "-map", "1:s:0", "-c:s", "mov_text", "-disposition:s:0", "default", "-metadata:s:s:0", "language="+episodeLanguages[p.Language])
	}
	out := filepath.Join(dir, "episode.mp4")
	args = append(args, "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-metadata:s:a:0", "language="+episodeLanguages[p.Language], "-t", strconv.Itoa(at), "-movflags", "+faststart", out)
	if err := exec.CommandContext(ctx, "ffmpeg", args...).Run(); err != nil {
		return "", errors.New("短剧合成失败")
	}
	if progress != nil {
		progress("校验成片轨道与时长", 98)
	}
	data, err := exec.CommandContext(ctx, "ffprobe", "-v", "error", "-show_entries", "stream=codec_type,duration", "-of", "json", out).Output()
	var check struct {
		Streams []struct {
			Kind     string `json:"codec_type"`
			Duration string
		}
	}
	if err != nil || json.Unmarshal(data, &check) != nil || len(check.Streams) != 2+min(1, cue) {
		return "", errors.New("成片轨道不完整")
	}
	for _, st := range check.Streams {
		if st.Kind == "subtitle" {
			continue
		}
		d, err := strconv.ParseFloat(st.Duration, 64)
		if err != nil || math.Abs(d-float64(at)) > 0.1 {
			return "", errors.New("成片时长与时间线不符")
		}
	}
	return out, nil
}

func normalizeTake(ctx context.Context, path, out string, w, h, seconds int, track dubTrack) error {
	clip, err := probeClip(ctx, path)
	if err != nil {
		return err
	}
	if math.Abs(clip.seconds-float64(seconds)) > 0.6 {
		return errors.New("素材时长与镜头设定不符")
	}
	args := append([]string{"-v", "error", "-nostdin", "-xerror", "-threads", "1"}, localMedia(path)...)
	args = append(args, "-i", path)
	missing := errors.New("对白镜头没有声音，请用支持音频的视频模型重生成或替换片段")
	if track.requireAudio && !clip.audio {
		return missing
	}
	audio := "0:a:0"
	if track.path != "" {
		args = append(args, "-i", track.path)
		audio = "1:a:0"
	} else if track.mute || !clip.audio {
		args = append(args, "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo")
		audio = "1:a:0"
	}
	vf := fmt.Sprintf("setpts=PTS-STARTPTS,scale=%d:%d:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=%d:%d:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,tpad=stop_mode=clone:stop_duration=1,format=yuv420p", w, h, w, h)
	af := track.filter + fmt.Sprintf("aresample=48000,aformat=channel_layouts=stereo,asetpts=N/SR/TB,apad,atrim=duration=%d,afade=t=in:d=0.015,afade=t=out:st=%.3f:d=0.015", seconds, math.Max(0, float64(seconds)-0.015))
	// Detect missing/silent audio during the existing encode. A non-silent track
	// may still be ambience only, so actual lines and lip sync need human review.
	const peak = "lavfi.astats.Overall.Peak_level"
	if track.requireAudio {
		af += ",astats=metadata=1:measure_perchannel=none:measure_overall=Peak_level,ametadata=print:key=" + peak + ":file=-"
	}
	args = append(args, "-map", "0:v:0", "-map", audio, "-vf", vf, "-af", af, "-t", strconv.Itoa(seconds), "-c:v", "libx264", "-threads", "2", "-preset", "veryfast", "-bf", "0", "-crf", "21", "-maxrate", "4M", "-bufsize", "8M", "-c:a", "pcm_s16le", out)
	stats, err := exec.CommandContext(ctx, "ffmpeg", args...).Output()
	if err != nil {
		return errors.New("镜头转码失败")
	}
	if track.requireAudio {
		for _, line := range strings.Split(string(stats), "\n") {
			if value, ok := strings.CutPrefix(line, peak+"="); ok {
				if db, err := strconv.ParseFloat(strings.TrimSpace(value), 64); err == nil && db > -60 {
					return nil
				}
			}
		}
		return missing
	}
	return nil
}

func (s *Service) resolveCreationModel(ctx context.Context, uid int64, role string) string {
	if s.DB == nil || uid <= 0 || role == "" {
		return ""
	}
	rows, err := s.DB.QueryContext(ctx, "SELECT scope_user_id, config_json FROM ai_creation_defaults WHERE scope_user_id IN (0,?)", uid)
	if err != nil {
		return ""
	}
	defer rows.Close()
	var personal, platform string
	for rows.Next() {
		var scope int64
		var raw []byte
		if rows.Scan(&scope, &raw) != nil {
			continue
		}
		var cfg struct {
			Models map[string]string `json:"models"`
		}
		if json.Unmarshal(raw, &cfg) != nil {
			continue
		}
		val := strings.TrimSpace(cfg.Models[role])
		if scope == uid {
			personal = val
		} else if scope == 0 {
			platform = val
		}
	}
	if personal != "" {
		return personal
	}
	return platform
}

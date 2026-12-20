package flowrun

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// Pinned to the speaker table of kokoro-multi-lang-v1_0. Persist the public
// identifiers, never an array index or a file path supplied by a client.
var voiceIDs = map[string]map[string]int{
	"zh": {"zf_xiaobei": 45, "zf_xiaoni": 46, "zf_xiaoxiao": 47, "zf_xiaoyi": 48, "zm_yunjian": 49, "zm_yunxi": 50, "zm_yunxia": 51, "zm_yunyang": 52},
	"en": {"af_heart": 3, "af_bella": 2, "af_kore": 5, "af_nicole": 6, "am_adam": 11, "am_liam": 15, "am_michael": 16, "am_onyx": 17},
}

//go:embed dub.py
var dubScript string

var (
	ErrVoiceUnavailable = errors.New("固定配音服务不可用")
	ErrLongLine         = errors.New("对白过长，请缩短台词或延长镜头")
	errVoice            = errors.New("请检查角色、独立音色与对白语言")
	voiceSlots          = make(chan struct{}, 2)
)

func voicePaths() (string, string) {
	root := os.Getenv("ARTODAY_VOICE_DIR")
	if root == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", ""
		}
		root = filepath.Join(home, ".cache", "artoday-voices")
	}
	if !filepath.IsAbs(root) {
		return "", ""
	}
	return filepath.Join(root, "venv", "bin", "python"), filepath.Join(root, "kokoro-multi-lang-v1_0")
}

func VoicesAvailable() bool {
	if os.Getenv("ARTODAY_ENABLE_LOCAL_VOICES") != "1" {
		return false
	}
	py, model := voicePaths()
	if py == "" {
		return false
	}
	for _, p := range []string{py, filepath.Join(model, ".ready"), filepath.Join(model, "model.onnx"), filepath.Join(model, "voices.bin")} {
		if info, err := os.Stat(p); err != nil || !info.Mode().IsRegular() {
			return false
		}
	}
	return CanJoinVideo()
}

func VoiceCatalog() map[string][]string {
	return VoiceCatalogFor(MiniMaxAvailable(), false)
}

func VoiceCatalogFor(includeMiniMax, includeElevenLabs bool) map[string][]string {
	out := map[string][]string{}
	if VoicesAvailable() {
		for lang, ids := range voiceIDs {
			for id := range ids {
				out[lang] = append(out[lang], id)
			}
			sort.Strings(out[lang])
		}
	}
	if includeMiniMax {
		for lang := range episodeLanguages {
			out[lang] = append(out[lang], minimaxVoiceList(lang)...)
		}
	}
	if includeElevenLabs {
		el := elevenVoiceList()
		for lang := range episodeLanguages {
			out[lang] = append(out[lang], el...)
		}
	}
	return out
}

type voiceJob struct {
	Index    int    `json:"index"`
	SID      int    `json:"sid"`
	VoiceID  string `json:"-"`
	Delivery string `json:"-"`
	Text     string `json:"text"`
}

func (p episodePlan) voiceJobs() ([]voiceJob, error) {
	if p.Voices != nil && (len(p.Voices) == 0 || len(p.Voices) > maxEpisodeCast) {
		return nil, errVoice
	}
	used := map[string]bool{}
	for role, id := range p.Voices {
		_, kokoroOK := voiceIDs[p.Language][id]
		if (!kokoroOK && !isCloudVoiceID(id)) || used[id] || strings.TrimSpace(role) == "" || len(role) > 128 {
			return nil, errVoice
		}
		used[id] = true
	}
	var jobs []voiceJob
	for i, s := range p.Shots {
		line := strings.TrimSpace(s.Line)
		if line == "" && s.Speaker == "" {
			continue
		}
		id, ok := p.Voices[s.Speaker]
		if !ok || line == "" || strings.ContainsRune(line, 0) || !strings.ContainsFunc(line, func(r rune) bool { return unicode.IsLetter(r) || unicode.IsDigit(r) }) {
			return nil, fmt.Errorf("%d · %w", i+1, errVoice)
		}
		if utf8.RuneCountInString(line) > min(300, s.Seconds*24) {
			return nil, fmt.Errorf("%d · %w", i+1, ErrLongLine)
		}
		sid := -1
		if v, exists := voiceIDs[p.Language][id]; exists {
			sid = v
		}
		jobs = append(jobs, voiceJob{Index: i, SID: sid, VoiceID: id, Delivery: s.Delivery, Text: line})
	}
	return jobs, nil
}

type dubTrack struct {
	mute, requireAudio bool
	path               string
	filter             string
}

// Use the same timing and gain for auditions and the master. Never truncate
// a spoken line or fall back to another speaker or the original soundtrack.
func (p episodePlan) synthesize(ctx context.Context, dir string) ([]dubTrack, error) {
	tracks := make([]dubTrack, len(p.Shots))
	if p.Voices == nil {
		return tracks, nil
	}
	for i := range tracks {
		tracks[i].mute = true
	}
	jobs, err := p.voiceJobs()
	if err != nil || len(jobs) == 0 {
		return tracks, err
	}
	// Share a natural-speed recording only within this render. Fit the
	// recording separately to each shot so different lengths stay independent.
	type phrase struct {
		voice    string
		delivery string
		text     string
	}
	recorded := make(map[phrase]int)
	var unique []voiceJob
	sources := make([]int, len(jobs))
	for i, job := range jobs {
		del := ""
		if isMiniMaxVoiceID(job.VoiceID) {
			del = inferMiniMaxEmotion(job.Delivery)
		}
		key := phrase{job.VoiceID, del, job.Text}
		if _, ok := recorded[key]; !ok {
			recorded[key] = len(unique)
			unique = append(unique, job)
		}
		sources[i] = recorded[key]
	}

	var kokoroJobs []voiceJob
	var kokoroIdx []int
	var cloudJobs []voiceJob
	var cloudIdx []int
	for i, u := range unique {
		if isCloudVoiceID(u.VoiceID) {
			cloudJobs = append(cloudJobs, u)
			cloudIdx = append(cloudIdx, i)
		} else {
			kokoroJobs = append(kokoroJobs, u)
			kokoroIdx = append(kokoroIdx, i)
		}
	}

	uniquePaths := make([]string, len(unique))
	uniqueDurs := make([]float64, len(unique))

	if len(kokoroJobs) > 0 {
		if !VoicesAvailable() {
			return nil, ErrVoiceUnavailable
		}
		kctx, cancel := context.WithTimeout(ctx, time.Duration(30+15*len(kokoroJobs))*time.Second)
		defer cancel()
		select {
		case voiceSlots <- struct{}{}:
			defer func() { <-voiceSlots }()
		case <-kctx.Done():
			return nil, kctx.Err()
		}
		py, model := voicePaths()
		payload, err := json.Marshal(kokoroJobs)
		if err != nil {
			return nil, err
		}
		cmd := exec.CommandContext(kctx, py, "-I", "-c", dubScript, model, p.Language)
		cmd.Dir = dir
		cmd.Stdin = bytes.NewReader(payload)
		result, err := cmd.Output()
		durations := strings.Fields(string(result))
		if err != nil || len(durations) != len(kokoroJobs) {
			return nil, ErrVoiceUnavailable
		}
		for k, u := range kokoroJobs {
			length, err := strconv.ParseFloat(durations[k], 64)
			if err != nil || length <= 0 || math.IsNaN(length) || math.IsInf(length, 0) {
				return nil, ErrVoiceUnavailable
			}
			uniqueDurs[kokoroIdx[k]] = length
			uniquePaths[kokoroIdx[k]] = filepath.Join(dir, strconv.Itoa(u.Index)+".wav")
		}
	}

	if len(cloudJobs) > 0 {
		mctx, cancel := context.WithTimeout(ctx, time.Duration(30+30*len(cloudJobs))*time.Second)
		defer cancel()
		for k, u := range cloudJobs {
			outWav := filepath.Join(dir, fmt.Sprintf("cloud-%d.wav", u.Index))
			dur, err := synthesizeGatewayLine(mctx, p.gateway, u.VoiceID, u.Text, u.Delivery, outWav)
			if err != nil {
				return nil, err
			}
			uniqueDurs[cloudIdx[k]] = dur
			uniquePaths[cloudIdx[k]] = outWav
		}
	}

	for j, job := range jobs {
		n := job.Index
		src := sources[j]
		length := uniqueDurs[src]
		if length <= 0 || math.IsNaN(length) || math.IsInf(length, 0) {
			return nil, ErrVoiceUnavailable
		}
		tempo := math.Max(1, length/(float64(p.Shots[n].Seconds)-0.5))
		if tempo > 1.2 {
			return nil, fmt.Errorf("%d · %w", n+1, ErrLongLine)
		}
		filter := "adelay=300:all=1,"
		if tempo > 1 {
			filter = fmt.Sprintf("atempo=%.6f,", tempo) + filter
		}
		tracks[n] = dubTrack{mute: true, path: uniquePaths[src], filter: filter}
	}
	return tracks, nil
}

type VoicePreview struct {
	Language    string `json:"language"`
	Voice       string `json:"voice"`
	Line        string `json:"line"`
	Delivery    string `json:"delivery,omitempty"`
	SpeechModel string `json:"speech_model,omitempty"`
	Seconds     int    `json:"seconds"`
}

func (v VoicePreview) Render(ctx context.Context) ([]byte, error) {
	return v.RenderWithGateway(ctx, nil)
}

func (v VoicePreview) RenderWithGateway(ctx context.Context, gw *SuanxiVoiceContext) ([]byte, error) {
	if v.Seconds < 4 || v.Seconds > 15 {
		return nil, errVoice
	}
	if gw != nil && v.SpeechModel != "" {
		copyGW := *gw
		copyGW.SpeechModel = v.SpeechModel
		gw = &copyGW
	}
	p := episodePlan{
		Language:    v.Language,
		SpeechModel: v.SpeechModel,
		Voices:      map[string]string{"a": v.Voice},
		Shots:       []episodeShot{{Speaker: "a", Line: v.Line, Delivery: v.Delivery, Seconds: v.Seconds}},
		gateway:     gw,
	}
	dir, err := os.MkdirTemp("", "creator-audition-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	tracks, err := p.synthesize(ctx, dir)
	if err != nil {
		return nil, err
	}
	track := tracks[0]
	out := filepath.Join(dir, "preview.wav")
	if err = exec.CommandContext(ctx, "ffmpeg", "-v", "error", "-nostdin", "-i", track.path, "-af", track.filter+"aresample=24000", "-c:a", "pcm_s16le", out).Run(); err != nil {
		return nil, ErrVoiceUnavailable
	}
	return os.ReadFile(out)
}

package flowrun

import (
	"bufio"
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

const maxEpisodeCast = 12

// References index either a checked take, an owner-validated video sample after
// the timeline, or (when Reference == 0) a clean audio sample in AudioSamples.
// The worker receives local normalized filenames, never user paths or URLs.
type dialogueSync struct {
	Role      string `json:"role"`
	Reference int    `json:"reference"` // 1-based video binding, or 0 when using audio_samples[role]
	Face      string `json:"face"`
}

func sampleName(index int) string      { return fmt.Sprintf("sample-%04d.mkv", index) }
func audioSampleName(index int) string { return fmt.Sprintf("sample-audio-%04d.wav", index) }

type dialogueJob struct {
	Clean       bool   `json:"clean,omitempty"`
	LipsyncOnly bool   `json:"lipsync_only,omitempty"`
	Guide       string `json:"guide,omitempty"`
	Sample      string `json:"sample,omitempty"`
	Index       int    `json:"index"`
	Reference   int    `json:"reference"`
	Face        string `json:"face"`
	File        string `json:"file"`
}

//go:embed dialogue.py
var dialogueWorker string

var dialogueSlot = make(chan struct{}, 1)
var errSyncConfig = errors.New("请为每位说话角色指定同一段独立样音，并检查说话人位置")
var errSyncMissing = errors.New("声纹与口型服务未安装")

func dialogueRoot() string {
	root := os.Getenv("ARTODAY_DIALOGUE_DIR")
	if root == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return ""
		}
		root = filepath.Join(home, ".cache", "artoday-dialogue")
	}
	if !filepath.IsAbs(root) {
		return ""
	}
	for _, file := range []string{".ready", "venv/bin/python", "models/seed/pipeline.py", "models/muse/unet.safetensors", "models/clean.onnx", "models/detect.onnx"} {
		if st, err := os.Stat(filepath.Join(root, file)); err != nil || !st.Mode().IsRegular() {
			return ""
		}
	}
	return root
}

func DialogueAvailable() bool {
	if os.Getenv("ARTODAY_ENABLE_LOCAL_DIALOGUE") != "1" {
		return false
	}
	return dialogueRoot() != "" && CanJoinVideo()
}

func (p episodePlan) dialogueJobs() ([]dialogueJob, error) {
	if len(p.SampleSeconds) > maxEpisodeCast || len(p.AudioSamples) > maxEpisodeCast {
		return nil, errSyncConfig
	}
	for _, seconds := range p.SampleSeconds {
		if seconds < 4 || seconds > 15 {
			return nil, errSyncConfig
		}
	}
	// Deterministic ordering for audio samples so local filenames are stable.
	audioIndex := map[string]int{}
	if len(p.AudioSamples) > 0 {
		roles := make([]string, 0, len(p.AudioSamples))
		for role, u := range p.AudioSamples {
			if strings.TrimSpace(role) == "" || len(role) > 128 {
				return nil, errSyncConfig
			}
			if _, err := validateAudioRef(u, 100); err != nil {
				return nil, errSyncConfig
			}
			roles = append(roles, role)
		}
		sortStrings(roles)
		for i, role := range roles {
			audioIndex[role] = i + 1
		}
	}
	usedAudio := map[string]bool{}
	samples := map[int]string{}
	var jobs []dialogueJob
	refs := map[string]int{}
	count := 0
	for i, shot := range p.Shots {
		if shot.Audio == "dialogue" {
			count++
		}
		s := shot.Sync
		if s == nil {
			continue
		}
		hasAudioSample := audioIndex[s.Role] > 0
		if p.Voices != nil || shot.Audio != "dialogue" || len(s.Role) > 128 || strings.TrimSpace(s.Role) == "" {
			return nil, errSyncConfig
		}
		if s.Reference == 0 {
			if !hasAudioSample {
				return nil, errSyncConfig
			}
		} else if hasAudioSample || s.Reference < 1 || s.Reference > len(p.Shots)+len(p.SampleSeconds) {
			return nil, errSyncConfig
		}
		switch s.Face {
		case "auto", "left", "right", "off":
		default:
			return nil, errSyncConfig
		}
		job := dialogueJob{Clean: p.Mix != nil && p.Mix.Clean, Index: i + 1, Reference: s.Reference, Face: s.Face, File: fmt.Sprintf("%04d.mkv", i)}
		if s.Reference == 0 {
			usedAudio[s.Role] = true
			job.Sample = audioSampleName(audioIndex[s.Role])
		} else if s.Reference > len(p.Shots) {
			if other, ok := samples[s.Reference]; ok && other != s.Role {
				return nil, errSyncConfig
			}
			samples[s.Reference] = s.Role
			job.Sample = sampleName(s.Reference)
		} else {
			anchor := p.Shots[s.Reference-1].Sync
			if anchor == nil || anchor.Role != s.Role || anchor.Reference != s.Reference {
				return nil, errSyncConfig
			}
		}
		refKey := s.Reference
		if s.Reference == 0 {
			refKey = -audioIndex[s.Role]
		}
		if existing, ok := refs[s.Role]; ok && existing != refKey {
			return nil, errSyncConfig
		}
		refs[s.Role] = refKey
		jobs = append(jobs, job)
	}
	if len(samples) != len(p.SampleSeconds) || len(usedAudio) != len(audioIndex) || len(refs) > maxEpisodeCast || len(jobs) > 0 && len(jobs) != count {
		return nil, errSyncConfig
	}
	return jobs, nil
}

func sortStrings(items []string) {
	for i := 1; i < len(items); i++ {
		for j := i; j > 0 && items[j] < items[j-1]; j-- {
			items[j], items[j-1] = items[j-1], items[j]
		}
	}
}

var dialogueErrors = map[string]string{
	"ambiguous": "检测到多张脸或位置跳变，请指定说话人位置或拆分镜头",
	"missing":   "未能持续跟踪说话人，请核对左右位置或换用清晰的正面镜头",
	"short":     "角色样音太短，请选择对白更长的镜头",
	"speech":    "未提取到清晰人声，请检查原声",
	"timing":    "换声后时长不匹配，请检查原声",
	"encode":    "镜头转码失败",
}

func processDialogue(ctx context.Context, dir string, jobs []dialogueJob, progress func(string, int)) error {
	root := dialogueRoot()
	if root == "" {
		return errSyncMissing
	}
	select {
	case dialogueSlot <- struct{}{}:
		defer func() { <-dialogueSlot }()
	case <-ctx.Done():
		return ctx.Err()
	}
	input, err := json.Marshal(jobs)
	if err != nil {
		return err
	}
	cmd := exec.CommandContext(ctx, filepath.Join(root, "venv/bin/python"), "-I", "-u", "-c", dialogueWorker, filepath.Join(root, "models"))
	cmd.Dir = dir
	cmd.Stdin = bytes.NewReader(input)
	stream, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err = cmd.Start(); err != nil {
		return errSyncMissing
	}
	done := 0
	var failure error
	sc := bufio.NewScanner(stream)
	for sc.Scan() {
		var i int
		var status string
		if _, err = fmt.Sscan(sc.Text(), &i, &status); err != nil {
			continue
		}
		if progress != nil && done < len(jobs) && i == jobs[done].Index && (status == "voice" || status == "lips") {
			part, stage := 0, "角色配音"
			if status == "lips" {
				part, stage = 1, "口型同步"
			}
			progress(fmt.Sprintf("%s · 第 %d 镜 · %d / %d", stage, i, done+1, len(jobs)), 15+75*(2*done+part)/(2*len(jobs)))
		}
		if msg, ok := dialogueErrors[status]; ok {
			failure = fmt.Errorf("%d · %s", i, msg)
		}
		if done < len(jobs) && i == jobs[done].Index && status == "ok" {
			done++
			if progress != nil {
				progress(fmt.Sprintf("声纹与口型 %d / %d", done, len(jobs)), 15+75*done/len(jobs))
			}
		}
	}
	err = cmd.Wait()
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if failure != nil {
		return failure
	}
	if err != nil || done != len(jobs) {
		return errors.New("声纹与口型处理失败，请检查模型与可用内存")
	}
	return nil
}

// A fixed text-to-speech guide controls diction. Its output is never mixed
// into the original soundtrack. Reference audio continues to define timbre.
func (p episodePlan) guides() (episodePlan, error) {
	g := episodePlan{Language: p.Language, Voices: p.GuideVoices, Shots: make([]episodeShot, len(p.Shots))}
	roles := map[string]bool{}
	for i, shot := range p.Shots {
		if shot.Sync == nil || p.GuideVoices == nil {
			if shot.Reading != "" {
				return g, errVoice
			}
			continue
		}
		if p.Mix == nil || !p.Mix.Clean || strings.TrimSpace(shot.Reading) == "" {
			return g, errVoice
		}
		roles[shot.Sync.Role] = true
		g.Shots[i] = episodeShot{Seconds: shot.Seconds, Speaker: shot.Sync.Role, Line: shot.Reading}
	}
	if len(roles) != len(p.GuideVoices) {
		return g, errVoice
	}
	_, err := g.voiceJobs()
	return g, err
}

func prepareGuides(ctx context.Context, dir string, p episodePlan, jobs []dialogueJob) error {
	g, err := p.guides()
	if err != nil {
		return err
	}
	tracks, err := g.synthesize(ctx, dir)
	if err != nil {
		return err
	}
	for i, j := range jobs {
		tr := tracks[j.Index-1]
		name := fmt.Sprintf("guide-%04d.wav", j.Index)
		if err := exec.CommandContext(ctx, "ffmpeg", "-v", "error", "-nostdin", "-i", tr.path, "-af", tr.filter+"aresample=48000", "-ac", "1", filepath.Join(dir, name)).Run(); err != nil {
			return ErrVoiceUnavailable
		}
		jobs[i].Guide = name
	}
	return nil
}

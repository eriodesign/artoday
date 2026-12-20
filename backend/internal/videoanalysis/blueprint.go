// High-level reference video analysis and Artoday Film/Studio remake blueprint
// compiler combining rea-video shot/transition/motion analysis with Artoday
// EpisodeStudio / VideoStudio conventions.
package videoanalysis

import (
	"context"
	"fmt"
	"math"
	"strings"
)

// AnalysisProgress reports work within a stage, never a guessed overall percentage.
type AnalysisProgress func(stage string, completed, total int)

func (p AnalysisProgress) stage(stage string) {
	if p != nil {
		p(stage, 0, 0)
	}
}

// AnalyzeOptions controls full reference video analysis.
type AnalyzeOptions struct {
	Progress           AnalysisProgress `json:"-"`
	IncludeMotion      bool
	IncludePalette     bool
	IncludePerformance bool
	MinShotSec         float64
	CutThreshold       float64
	MaxMotionShots     int
}

// ShotReport combines a detected Shot with optional intra-shot motion & palette.
type ShotReport struct {
	Shot
	Motion      *MotionAnalysis  `json:"motion,omitempty"`
	Palette     *ColorPalette    `json:"palette,omitempty"`
	Performance *ShotPerformance `json:"performance,omitempty"`
}

// BlueprintShot maps one measured reference shot to Artoday EpisodeStudio fields.
type BlueprintShot struct {
	ShotIndex      int     `json:"shot_index"`
	RefStart       float64 `json:"ref_start"`
	RefEnd         float64 `json:"ref_end"`
	RefDuration    float64 `json:"ref_duration"`
	RecommendedSec int     `json:"recommended_seconds"` // snapped to Artoday VIDEO_DURATIONS
	Transition     string  `json:"transition"`          // cut | dissolve | fade_black
	RefTransition  string  `json:"ref_transition"`
	CameraHint     string  `json:"camera_hint"`
	MotionSummary  string  `json:"motion_summary"`
	HasStagger     bool    `json:"has_stagger,omitempty"`
	DominantColour string  `json:"dominant_colour,omitempty"`
}

// RemakeBlueprint provides a ready-to-apply Artoday film/studio remake skeleton.
type RemakeBlueprint struct {
	Ratio             string          `json:"ratio"`
	TargetSeconds     int             `json:"target_seconds"`
	MotionPersonality string          `json:"motion_personality"` // Playful | Premium | Corporate | Energetic
	PacingSummary     string          `json:"pacing_summary"`
	TransitionCounts  map[string]int  `json:"transition_counts"`
	Palette           []string        `json:"palette,omitempty"`
	Shots             []BlueprintShot `json:"shots"`
}

// AnalysisResult is the complete response returned by AnalyzeVideo.
type AnalysisResult struct {
	Video       VideoInfo        `json:"video"`
	ShotCount   int              `json:"shot_count"`
	Shots       []ShotReport     `json:"shots"`
	Palette     *ColorPalette    `json:"palette,omitempty"`
	Reveal      *RevealCue       `json:"reveal,omitempty"`
	Blueprint   *RemakeBlueprint `json:"remake_blueprint"`
	Attribution []string         `json:"attribution"`
}

// AnalyzeVideo runs shot boundary detection, 12-class transition classification,
// optional intra-shot motion event analysis & palette extraction, and builds an
// Artoday remake blueprint.
func AnalyzeVideo(ctx context.Context, path string, opts AnalyzeOptions) (*AnalysisResult, error) {
	opts.Progress.stage("probe")
	info, err := Probe(ctx, path)
	if err != nil {
		return nil, err
	}
	track, err := buildTrackWindow(ctx, path, info, 0, info.Duration, opts.Progress)
	if err != nil {
		return nil, err
	}
	opts.Progress.stage("detect")
	shots := DetectShots(track, DetectOptions{
		MinShotSec:   opts.MinShotSec,
		CutThreshold: opts.CutThreshold,
		Dissolve:     true,
	})
	maxMotion := opts.MaxMotionShots
	if maxMotion <= 0 {
		maxMotion = 8
	}
	if maxMotion > 24 {
		maxMotion = 24
	}

	reports := make([]ShotReport, len(shots))
	var globalPalette *ColorPalette
	motionCount := min(maxMotion, len(shots))
	for i, sh := range shots {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if opts.Progress != nil && opts.IncludeMotion && i < motionCount {
			opts.Progress("motion", i, motionCount)
		}
		rep := ShotReport{Shot: sh}
		if opts.IncludeMotion && i < maxMotion && sh.Duration >= 0.25 {
			// Cap per-shot motion analysis window to 15s for speed.
			dur := math.Min(sh.Duration, 15.0)
			m, pal, merr := AnalyzeMotion(ctx, path, info, sh.Start, dur)
			if merr == nil {
				rep.Motion = m
				if opts.IncludePalette && pal != nil {
					rep.Palette = pal
					if globalPalette == nil {
						globalPalette = pal
					}
				}
			}
		}
		reports[i] = rep
	}

	if opts.Progress != nil && opts.IncludeMotion && motionCount > 0 {
		opts.Progress("motion", motionCount, motionCount)
	}
	if opts.IncludePalette && globalPalette == nil && len(shots) > 0 {
		frames, _, _, _, derr := DecodeRGBFrames(ctx, path, info, DecodeOptions{
			StartSec:    info.Duration / 2.0,
			DurationSec: 0.2,
			TargetWidth: 96,
			MaxFrames:   1,
		})
		if derr == nil && len(frames) > 0 {
			p := ExtractPalette(frames[0], 6, 0.02)
			globalPalette = &p
		}
	}

	if opts.IncludePerformance {
		opts.Progress.stage("performance")
		if err := measurePerformance(ctx, path, info, track, reports); err != nil {
			return nil, err
		}
	}

	bp := BuildBlueprint(info, reports, globalPalette)
	reveal := DetectReveal(track, reports, info.Duration)
	return &AnalysisResult{
		Video:     info,
		ShotCount: len(reports),
		Shots:     reports,
		Palette:   globalPalette,
		Reveal:    reveal,
		Blueprint: bp,
		Attribution: []string{
			"Shot/transition/motion detection adapted from JuneYaooo/rea-video (Apache-2.0)",
			"Motion curve fitting & design rules adapted from heygen-com/hyperframes (Apache-2.0) and LottieFiles/motion-design-skill (MIT)",
		},
	}, nil
}

// BuildBlueprint converts measured shots into an Artoday EpisodeStudio / VideoStudio plan.
func BuildBlueprint(info VideoInfo, shots []ShotReport, pal *ColorPalette) *RemakeBlueprint {
	ratio := inferArtodayRatio(info.Width, info.Height)
	transCounts := make(map[string]int)
	bpShots := make([]BlueprintShot, 0, len(shots))
	totalRec := 0
	var durations []float64
	easeOutFastCnt := 0

	for _, sh := range shots {
		if sh.TransitionIn != "" && sh.TransitionIn != "start" {
			transCounts[sh.TransitionIn]++
		}
		durations = append(durations, sh.Duration)
		recSec := snapArtodayDuration(sh.Duration)
		totalRec += recSec
		artTrans := mapArtodayTransition(sh.TransitionIn)
		refTrans := sh.TransitionIn
		if sh.Transition != nil {
			parts := []string{sh.Transition.Type}
			if sh.Transition.Mode != "" {
				parts = append(parts, sh.Transition.Mode)
			}
			if sh.Transition.Direction != "" {
				parts = append(parts, sh.Transition.Direction)
			}
			if sh.Transition.Via != "" {
				parts = append(parts, "via "+sh.Transition.Via)
			}
			refTrans = strings.Join(parts, " ")
		}

		camHint := "static"
		switch sh.TransitionIn {
		case "whip":
			camHint = "whip_pan"
		case "zoom":
			camHint = "push_in"
		case "spin":
			camHint = "orbit"
		case "shake":
			camHint = "handheld"
		}

		motionDesc := summarizeShotMotion(sh)
		hasStagger := sh.Motion != nil && len(sh.Motion.Sequences) > 0
		if sh.Motion != nil {
			for _, ev := range sh.Motion.Events {
				if ev.Easing == "ease_out" && ev.T1-ev.T0 <= 0.35 {
					easeOutFastCnt++
				}
			}
		}
		domColor := ""
		if sh.Palette != nil && len(sh.Palette.Colours) > 0 {
			domColor = sh.Palette.Colours[0].Hex
		}
		bpShots = append(bpShots, BlueprintShot{
			ShotIndex:      sh.Index,
			RefStart:       sh.Start,
			RefEnd:         sh.End,
			RefDuration:    sh.Duration,
			RecommendedSec: recSec,
			Transition:     artTrans,
			RefTransition:  refTrans,
			CameraHint:     camHint,
			MotionSummary:  motionDesc,
			HasStagger:     hasStagger,
			DominantColour: domColor,
		})
	}

	avgDur := info.Duration
	if len(durations) > 0 {
		var sum float64
		for _, d := range durations {
			sum += d
		}
		avgDur = sum / float64(len(durations))
	}

	personality := "Corporate"
	switch {
	case avgDur < 1.8 || transCounts["whip"]+transCounts["flash"]+transCounts["zoom"]+transCounts["glitch"] >= 2:
		personality = "Energetic"
	case avgDur >= 3.5 && (transCounts["dissolve"]+transCounts["fade"] > 0 || easeOutFastCnt == 0):
		personality = "Premium"
	case easeOutFastCnt >= 3:
		personality = "Playful"
	}

	var palHex []string
	if pal != nil {
		for _, sw := range pal.Colours {
			palHex = append(palHex, sw.Hex)
		}
	}

	pacing := fmt.Sprintf("共 %d 镜，总时长 %.1fs，平均 %.2fs/镜，建议动效人格：%s", len(shots), info.Duration, avgDur, personality)
	return &RemakeBlueprint{
		Ratio:             ratio,
		TargetSeconds:     totalRec,
		MotionPersonality: personality,
		PacingSummary:     pacing,
		TransitionCounts:  transCounts,
		Palette:           palHex,
		Shots:             bpShots,
	}
}

func inferArtodayRatio(w, h int) string {
	if w <= 0 || h <= 0 {
		return "9:16"
	}
	r := float64(w) / float64(h)
	switch {
	case r < 0.68:
		return "9:16"
	case r < 0.88:
		return "3:4"
	case r < 1.18:
		return "1:1"
	default:
		return "16:9"
	}
}

func snapArtodayDuration(sec float64) int {
	allowed := []int{4, 5, 6, 8, 10, 12, 15}
	best := allowed[0]
	bestDiff := math.Abs(sec - float64(best))
	for _, v := range allowed[1:] {
		if d := math.Abs(sec - float64(v)); d < bestDiff {
			bestDiff = d
			best = v
		}
	}
	return best
}

func mapArtodayTransition(t string) string {
	switch t {
	case "dissolve", "blur":
		return "dissolve"
	case "fade", "flash":
		return "fade_black"
	default:
		return "cut"
	}
}

func summarizeShotMotion(sh ShotReport) string {
	var parts []string
	if sh.Transition != nil && sh.Transition.Type != "cut" {
		parts = append(parts, fmt.Sprintf("入场转场:%s(%.2fs)", sh.Transition.Type, sh.Transition.Duration))
	}
	if len(sh.Beats) > 0 {
		parts = append(parts, fmt.Sprintf("画面节拍:%d处", len(sh.Beats)))
	}
	if sh.Motion != nil {
		if sh.Motion.Layer != nil {
			parts = append(parts, fmt.Sprintf("持续动态层(%.0f%%画面)", sh.Motion.Layer.Share*100))
		}
		if len(sh.Motion.Events) > 0 {
			parts = append(parts, fmt.Sprintf("%d个动效事件", len(sh.Motion.Events)))
		}
		if len(sh.Motion.Sequences) > 0 {
			seq := sh.Motion.Sequences[0]
			parts = append(parts, fmt.Sprintf("交错序列(%d项,间隔%.2fs)", seq.Count, seq.Interval))
		}
	}
	if len(parts) == 0 {
		return fmt.Sprintf("镜头 %d（%.2fs）", sh.Index, sh.Duration)
	}
	return strings.Join(parts, " · ")
}

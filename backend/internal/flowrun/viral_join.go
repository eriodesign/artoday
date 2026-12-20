package flowrun

import (
	"encoding/json"
	"errors"
	"math"

	"creator-backend/internal/agent"
)

var (
	errViralLengths     = errors.New("原速复刻需要 1 至 8 个片段，每段 2 至 15.15 秒")
	errViralJoin        = errors.New("原速复刻的参考区间与生成片段不一致，请重新编排")
	errViralShotLengths = errors.New("逐镜复刻需要 1 至 8 个片段，每段 0.5 至 15.15 秒")
	errViralShotJoin    = errors.New("逐镜复刻的首帧镜头与拼接顺序不一致，请重新编排")
)

func viralDurations(raw any, count int) ([]float64, error) {
	var lengths []float64
	b, err := json.Marshal(raw)
	if err != nil || count < 1 || count > 8 || json.Unmarshal(b, &lengths) != nil || len(lengths) != count {
		return nil, errViralLengths
	}
	for _, sec := range lengths {
		if math.IsNaN(sec) || math.IsInf(sec, 0) || sec < 2-1e-6 || sec > 15.15+1e-6 {
			return nil, errViralLengths
		}
	}
	return lengths, nil
}

func viralShotDurations(raw any, count int) ([]float64, error) {
	var lengths []float64
	b, err := json.Marshal(raw)
	if err != nil || count < 1 || count > 8 || json.Unmarshal(b, &lengths) != nil || len(lengths) != count {
		return nil, errViralShotLengths
	}
	for _, sec := range lengths {
		if math.IsNaN(sec) || math.IsInf(sec, 0) || sec < 0.5-1e-6 || sec > 15.15+1e-6 {
			return nil, errViralShotLengths
		}
	}
	return lengths, nil
}

// splitJoinRefs separates the ordered video clips from an optional single
// audio_source video reference wired into concat_video.
func viralTransitions(raw any, seams int) ([]string, error) {
	if raw == nil {
		return nil, nil
	}
	var list []string
	b, err := json.Marshal(raw)
	if err != nil || json.Unmarshal(b, &list) != nil || len(list) != seams {
		return nil, errViralJoin
	}
	for _, kind := range list {
		switch kind {
		case "", "cut", "flash", "fade_white", "fade_black":
		default:
			return nil, errViralJoin
		}
	}
	return list, nil
}

func splitJoinRefs(args map[string]any, refs []agent.Reference) ([]agent.Reference, *agent.Reference) {
	audioID, _ := args["audio_source"].(string)
	if audioID == "" {
		if list, ok := args["audio_source"].([]string); ok && len(list) > 0 {
			audioID = list[0]
		}
	}
	if audioID == "" {
		return refs, nil
	}
	byID := make(map[string]agent.Reference, len(refs))
	var audioRef *agent.Reference
	var rest []agent.Reference
	for i := range refs {
		r := refs[i]
		if r.ID != "" {
			byID[r.ID] = r
		}
		if r.ID == audioID && audioRef == nil {
			cp := r
			audioRef = &cp
			continue
		}
		rest = append(rest, r)
	}
	if ids, ok := args["clips"].([]string); ok && len(ids) > 0 {
		ordered := make([]agent.Reference, 0, len(ids))
		for _, id := range ids {
			if r, found := byID[id]; found {
				ordered = append(ordered, r)
			}
		}
		return ordered, audioRef
	}
	return rest, audioRef
}

func checkJoinInputsAndAudio(join *Node, args map[string]any, invalid error) ([]Input, error) {
	var clips []Input
	var audioSource string
	for _, in := range join.Inputs {
		switch in.Arg {
		case "clips":
			clips = append(clips, in)
		case "audio_source":
			if audioSource != "" || in.Multi {
				return nil, invalid
			}
			k, _ := parseFrom(in.From)
			if k != "slot" {
				return nil, invalid
			}
			audioSource = in.From
		default:
			return nil, invalid
		}
	}
	mode, _ := args["audio_mode"].(string)
	switch mode {
	case "", "generated", "mute":
	case "source":
		if audioSource == "" {
			return nil, invalid
		}
	default:
		return nil, invalid
	}
	return clips, nil
}

// The same source is wired to both analysis and rendering. The reference
// intervals and join order must still agree after per-item changes or a rerun.
func (g *Graph) checkViralJoin(join *Node, effective func(*Node) map[string]any) error {
	args := effective(join)
	raw, hasR2V := args["viral_durations"]
	rawShot, hasShot := args["viral_shot_durations"]
	if hasR2V && hasShot {
		return errViralJoin
	}
	if hasShot {
		return g.checkViralShotJoin(join, rawShot, args, effective)
	}
	if !hasR2V {
		return nil
	}
	clipInputs, err := checkJoinInputsAndAudio(join, args, errViralJoin)
	if err != nil {
		return err
	}
	lengths, err := viralDurations(raw, len(clipInputs))
	if err != nil {
		return err
	}
	if _, err := viralTransitions(args["viral_transitions"], len(clipInputs)-1); err != nil {
		return err
	}
	if _, err := viralOmissions(args["viral_omit"], lengths); err != nil {
		return err
	}
	if _, drama := args["drama_timeline"]; drama || g.Outputs["final"] != "node:"+join.Ref {
		return errViralJoin
	}
	singleSource := func(n *Node, port string) string {
		var from string
		for _, link := range n.Inputs {
			if link.Arg == port {
				if from != "" {
					return ""
				}
				from = link.From
			}
		}
		return from
	}
	var source string
	var elapsed float64
	for i, in := range clipInputs {
		kind, ref := parseFrom(in.From)
		video := g.node(ref)
		if kind != "node" || video == nil || video.Tool != "generate_video" || in.Arg != "clips" {
			return errViralJoin
		}
		clip := singleSource(video, "reference_videos")
		kind, ref = parseFrom(singleSource(video, "prompt_in"))
		plan := g.node(ref)
		if i == 0 {
			source = clip
		}
		if clip == "" || clip != source || kind != "node" || plan == nil || plan.Tool != "analyze_video" {
			return errViralJoin
		}
		v, p := effective(video), effective(plan)
		duration := numArg(v["duration"])
		if singleSource(plan, "video") != source || p["mode"] == "first_frame" || duration < 4 || duration > 15 ||
			duration != math.Trunc(duration) || numArg(p["duration"]) != duration || duration+0.150001 < lengths[i] {
			return errViralJoin
		}
		for _, window := range []map[string]any{v, p} {
			start, end, err := agent.VideoReferenceWindow(window)
			if err != nil || math.Abs(start-elapsed) > 0.005 || math.Abs(end-start-lengths[i]) > 0.001 {
				return errViralJoin
			}
		}
		elapsed += lengths[i]
	}
	if !CanJoinVideo() {
		return errors.New("后台编码器不可用，请选择本地拼接")
	}
	return nil
}

// Shot-by-shot keyframe-guided remake joins 1..8 clips with exact cut lengths
// (0.5s–15.15s) matching the reference video's shot rhythm. Supports both:
//   - per-shot first-frame (+ optional last-frame) I2V clips, and
//   - keyframe-guided R2V segments (approved swapped keyframes in reference_images
//     paired with contiguous reference_start..reference_end windows of ref_video).
func (g *Graph) checkViralShotJoin(join *Node, raw any, args map[string]any, effective func(*Node) map[string]any) error {
	clipInputs, err := checkJoinInputsAndAudio(join, args, errViralShotJoin)
	if err != nil {
		return err
	}
	lengths, err := viralShotDurations(raw, len(clipInputs))
	if err != nil {
		return err
	}
	if _, drama := args["drama_timeline"]; drama || g.Outputs["final"] != "node:"+join.Ref {
		return errViralShotJoin
	}
	var r2vSource string
	var elapsed float64
	var mode string // "i2v" or "r2v"
	for i, in := range clipInputs {
		kind, ref := parseFrom(in.From)
		video := g.node(ref)
		if kind != "node" || video == nil || video.Tool != "generate_video" || in.Arg != "clips" {
			return errViralShotJoin
		}
		var firstFrame, refVideo string
		var refVideos, refImages int
		for _, link := range video.Inputs {
			switch link.Arg {
			case "first_frame":
				if firstFrame != "" {
					return errViralShotJoin
				}
				firstFrame = link.From
			case "reference_videos":
				refVideos++
				refVideo = link.From
			case "reference_images":
				refImages++
			}
		}
		v := effective(video)
		duration := numArg(v["duration"])
		if duration < 4 || duration > 15 || duration != math.Trunc(duration) || duration+0.150001 < lengths[i] {
			return errViralShotJoin
		}
		if refVideos > 0 {
			rawEdit, _ := v["raw"].(bool)
			if mode == "i2v" || firstFrame != "" || refVideos != 1 || (refImages == 0 && !rawEdit) {
				return errViralShotJoin
			}
			mode = "r2v"
			if i == 0 {
				r2vSource = refVideo
			}
			if refVideo == "" || refVideo != r2vSource {
				return errViralShotJoin
			}
			start, end, err := agent.VideoReferenceWindow(v)
			if err != nil || math.Abs(start-elapsed) > 0.005 || math.Abs(end-start-lengths[i]) > 0.002 {
				return errViralShotJoin
			}
			elapsed += lengths[i]
		} else {
			if mode == "r2v" || firstFrame == "" {
				return errViralShotJoin
			}
			mode = "i2v"
			fk, fref := parseFrom(firstFrame)
			if fk == "node" {
				img := g.node(fref)
				if img == nil || img.Tool != "generate_image" {
					return errViralShotJoin
				}
			} else if fk != "slot" {
				return errViralShotJoin
			}
		}
	}
	if !CanJoinVideo() {
		return errors.New("后台编码器不可用，请选择本地拼接")
	}
	return nil
}

// Keep the original cadence for common constant-rate sources. These clocks
// have an integral number of 48 kHz samples per video frame.
func viralFPS(args map[string]any) int {
	switch numArg(args["fps"]) {
	case 24:
		return 24
	case 25:
		return 25
	default:
		return 30
	}
}

// A take is the raw result from one video node. An edit is opt-in, in
// that take's local seconds, and applies to picture and sound together.
type takeOmission struct {
	Start float64 `json:"start"`
	End   float64 `json:"end"`
}

var errOmission = errors.New("请检查剪除区间，剪辑后片段需保留目标时长的 80% 至 125%")

func viralOmissions(raw any, lengths []float64) ([]*takeOmission, error) {
	if raw == nil {
		return nil, nil
	}
	var edits []*takeOmission
	b, err := json.Marshal(raw)
	if err != nil || json.Unmarshal(b, &edits) != nil || len(edits) != len(lengths) {
		return nil, errOmission
	}
	for _, e := range edits {
		if e != nil && (e.Start < .1 || e.End-e.Start < 1.0/30 || e.End > 16) {
			return nil, errOmission
		}
	}
	return edits, nil
}

// Round the resulting split once, so the edit never moves the next segment.
// Avoid forcing large speed changes just to fit a short fragment.
func (e takeOmission) split(duration float64, frames, fps int) ([]timedCut, error) {
	tail := duration - e.End
	kept := e.Start + tail
	rate := kept * float64(fps) / float64(frames)
	if tail < .1 || rate < .8 || rate > 1.25 {
		return nil, errOmission
	}
	first := int(math.Round(e.Start * float64(frames) / kept))
	return []timedCut{{keep: e.Start, frames: first}, {start: e.End, keep: tail, frames: frames - first}}, nil
}

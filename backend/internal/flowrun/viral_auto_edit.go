package flowrun

import (
	"context"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"

	"creator-backend/internal/agent"
)

// Private edit inputs are attached by the runner. Never accept a filename,
// old render or alternate script via a graph argument.
type directorReel struct {
	visualOnly bool
	script     string
	language   string
	linked     bool
	locked     bool
	backup     directorBackup
}
type directorBackup struct{ url, script string }
type backupKey struct{}
type directorAutoEdit struct {
	LipSync        string               `json:"lip_sync,omitempty"`
	VisualRepaired bool                 `json:"visual_repaired,omitempty"`
	Duration       float64              `json:"duration"`
	Speech         string               `json:"speech"`
	Reused         int                  `json:"reused"`
	Actions        []gestureCheck       `json:"actions,omitempty"`
	Selected       string               `json:"selected"`
	Repaired       bool                 `json:"repaired"`
	Audio          []directorAudioRange `json:"audio,omitempty"`
	Fault          int                  `json:"fault_take,omitempty"`
}
type directorAudioRange struct {
	Take   int     `json:"take"`
	Backup bool    `json:"backup,omitempty"`
	In     float64 `json:"in"`
	Out    float64 `json:"out"`
	At     float64 `json:"at"`
	Until  float64 `json:"until"`
}

// Use the actual prompt wire, not lexicographic node order. A missing plan
// never borrows another take's words. Explicit dialogue is never rearranged.
func withDirectorReels(ctx context.Context, g *Graph, done map[string]*Step, links map[string]takeContinuation) context.Context {
	edit, ok := ctx.Value(alignmentKey{}).(viralEdit)
	join := g.directorJoin()
	if !ok || !edit.director || join == nil {
		return ctx
	}
	previous, _ := ctx.Value(backupKey{}).(map[string]directorBackup)
	for _, in := range join.Inputs {
		if in.Arg != "clips" {
			continue
		}
		_, ref := parseFrom(in.From)
		video := g.node(ref)
		if video == nil {
			return ctx
		}
		if step := done[ref]; step != nil {
			if model, _ := step.Args["model"].(string); strings.Contains(strings.ToLower(model), "minimax") {
				edit.native = true
			}
		}
		_, linked := links[ref]
		r := directorReel{linked: linked, backup: previous[ref]}
		for _, input := range video.Inputs {
			if input.Arg != "prompt_in" {
				continue
			}
			kind, from := parseFrom(input.From)
			n := g.node(from)
			if plan := done[from]; kind == "node" && n != nil && plan != nil && plan.Tool == "analyze_video" {
				r.script, _ = plan.Result["script"].(string)
				prompt, _ := plan.Result["video_prompt"].(string)
				r.visualOnly = strings.TrimSpace(r.script) == "" && agent.IsVisualPerformance(prompt)
				r.language, _ = n.Args["language"].(string)
				for _, args := range []map[string]any{plan.Args, n.Args} {
					direction, _ := args["direction"].(string)
					r.locked = r.locked || strings.Contains(direction, "Spoken words (verbatim):")
				}
			}
		}
		edit.reels = append(edit.reels, r)
	}
	return context.WithValue(ctx, alignmentKey{}, edit)
}

// Pair an earlier video with the plan that actually produced it. Limit
// reuse to an unmodified automatic run within the very same item. A change
// of cast or of production still invalidates the entire earlier group.
func directorBackups(g *Graph, steps []*Step) map[string]directorBackup {
	out := make(map[string]directorBackup)
	plans := map[string]string{}
	for _, st := range steps {
		if st.Status != "done" {
			continue
		}
		switch st.Tool {
		case "generate_image", "talent_pack":
			clear(plans)
			clear(out)
		case "analyze_video":
			plans[st.Ref], _ = st.Result["script"].(string)
		case "generate_video":
			n := g.node(st.Ref)
			if n == nil || len(st.Outputs) != 1 || st.Outputs[0].Kind != "video" {
				continue
			}
			for _, wire := range n.Inputs {
				if wire.Arg != "prompt_in" {
					continue
				}
				_, from := parseFrom(wire.From)
				if script := plans[from]; script != "" {
					out[st.Ref] = directorBackup{url: st.Outputs[0].URL, script: script}
				}
			}
		}
	}
	return out
}

func repeatedLines(a, b string) bool {
	left, right := directorSpeechWords(a), directorSpeechWords(b)
	if min(len(left), len(right)) < 8 {
		return false
	}
	triples := func(words []string) map[[3]string]bool {
		r := map[[3]string]bool{}
		for i := 2; i < len(words); i++ {
			r[[3]string{words[i-2], words[i-1], words[i]}] = true
		}
		return r
	}
	x, y := triples(left), triples(right)
	shared := 0
	for p := range x {
		if y[p] {
			shared++
		}
	}
	return shared >= 3 && shared*100 >= min(len(x), len(y))*18
}

// A repeated introduction is disposable only when every content word
// has already been said. A new attribute, number or negation vetoes it.
func redundantEnding(earlier, ending string) bool {
	if !repeatedLines(earlier, ending) {
		return false
	}
	known := map[string]bool{}
	for _, s := range directorSpeechWords(earlier) {
		known[s] = true
	}
	words := directorSpeechWords(ending)
	for i, s := range words {
		if known[s] || len(s) > 4 && known[s+"s"] {
			continue
		}
		switch s {
		case "see", "here", "heres", "these", "the", "and", "it", "its", "at", "this", "that", "they", "look":
		case "length":
			// The previous phrase already named the point it reaches.
			if i == 0 || !priorLandmark(directorSpeechWords(earlier), words[i-1]) {
				return false
			}
		default:
			return false
		}
	}
	return true
}

func priorLandmark(before []string, name string) bool {
	for i, word := range before {
		if i < 2 || (word != name && word != name+"s") {
			continue
		}
		if slices.Contains([]string{"at", "to", "past", "above", "below"}, before[i-2]) && slices.Contains([]string{"my", "the", "your", "her", "his", "their"}, before[i-1]) {
			return before[i-2] == "at" || before[i-2] == "to"
		}
	}
	return false
}

func noteDirectorIssue(best *directorSelection, code string) {
	if !slices.Contains(best.review.Issues, code) {
		best.review.Issues = append(best.review.Issues, code)
	}
	best.review.Status = "attention"
	for i := range best.report.Candidates {
		score := &best.report.Candidates[i]
		if score.Method == best.report.Selected && !slices.Contains(score.Issues, code) {
			score.Issues = append(score.Issues, code)
		}
	}
}

// Read-only QA. A transcription mismatch may flag a take, never edit
// its audio or repaint the performer.
func reviewDirectorEdit(ctx context.Context, edit viralEdit, best *directorSelection, clips []clipInfo, lengths []float64, fps int, generated bool) {
	ends := poseBoundaries(lengths, fps)
	if len(ends) != len(clips)+1 {
		return
	}
	a := &directorAutoEdit{Selected: "source_takes", Speech: "none", Reused: len(clips), Duration: float64(ends[len(clips)]) / float64(fps)}
	best.report.AutoEdit = a
	a.VisualRepaired = best.report.Selected == "hybrid"
	for _, candidate := range best.report.Candidates {
		if candidate.Method == best.report.Selected {
			a.Actions = candidate.Actions
		}
	}
	defer recordActionIssues(best, a)
	if !generated || len(edit.reels) != len(clips) {
		return
	}
	if !slices.ContainsFunc(edit.reels, func(x directorReel) bool { return strings.TrimSpace(x.script) != "" }) {
		return
	}
	a.Speech = "unavailable"
	if !supportsReels(edit.reels) || best.report.Incomplete {
		return
	}
	var fault string
	locked := slices.ContainsFunc(edit.reels, func(r directorReel) bool { return r.locked })
	var original []string
	for i, c := range clips {
		reel := edit.reels[i]

		line, err := directorSpoken(ctx, c.path, reel.script)
		if err != nil {
			return
		}
		original = append(original, directorSpeechWords(reel.script)...)
		issue := ""
		switch {
		case line.Missing:
			issue = "speech_missing"
		case line.Extra:
			issue = "speech_extra"
		case !line.Complete:
			issue = "speech_unverified"
		case !locked && reel.linked && i > 0 && repeatedLines(edit.reels[i-1].script, reel.script):
			issue = "speech_repeat"
		}
		if issue == "" {
			continue
		}
		if a.Fault == 0 {
			a.Fault = i + 1
			fault = issue
		}
		noteDirectorIssue(best, issue)
	}
	if a.Fault == 0 {
		// Check the delivered AAC too. The encoder may have cut a final word
		// even when all the unedited sources passed.
		pcm, _ := directorPCM(ctx, best.path, lengths)
		heard, state := directorSpeech(ctx, pcm)
		if state != "measured" {
			return
		}
		if slices.Equal(original, heard) && !slices.Contains(best.review.Issues, "speech_extra") {
			a.Speech = "verified"
			return
		}
		fault = "speech_unverified"
	}
	a.Speech = "attention"
	noteDirectorIssue(best, fault)
}

// Compare paired semantic evidence. A new failed action or a lost match
// vetoes an apparent improvement in motion energy.
func gestureGain(before, after []gestureCheck) (int, bool) {
	if len(before) == 0 {
		return 0, true
	}
	if len(before) != len(after) {
		return 0, false
	}
	delta := 0
	for i, a := range before {
		b := after[i]
		if a.Action != b.Action || math.Abs(a.Start-b.Start) > .01 || math.Abs(a.End-b.End) > .01 {
			return 0, false
		}
		if a.Status == b.Status {
			continue
		}
		// Never trade away a correct gesture or replace measurable evidence
		// with an obscured face. A displaced minor gesture can lose its match
		// only when gains on other events more than compensate.
		if a.Status == "match" || b.Status == "unclear" || b.Status == "different" {
			return 0, false
		}
		weight := map[string]int{"match": 24, "drift": 8, "missing": 0, "different": 0, "unclear": 0}
		delta += weight[b.Status] - weight[a.Status]
	}
	return delta, delta >= 0
}

// Refit the most displaced observed event of a continuous take. Mapping
// onset → onset preserves every frame on both sides and both endpoints.
// A separate decode and detector pass must prove that the edit improved.
func gestureRetime(ctx context.Context, clips []clipInfo, cuts []timedCut, fps int, events []gestureCheck) ([]clipInfo, []timedCut, bool) {
	if len(clips) != len(cuts) || len(cuts) >= 24 || fps < 10 {
		return nil, nil, false
	}
	var out []clipInfo
	var plan []timedCut
	frame := 0
	for i, cut := range cuts {
		pivot, offset := 0, 0
		for _, e := range events {
			if e.Status != "drift" || e.Observed == nil {
				continue
			}
			p := int(math.Round(e.Start*float64(fps))) - frame
			d := int(math.Round((*e.Observed - e.Start) * float64(fps)))
			if absGesture(d) <= absGesture(offset) || !safePoseSplit(cut, fps, p, d) {
				continue
			}
			pivot, offset = p, d
		}
		frame += cut.frames
		if offset == 0 {
			out = append(out, clips[i])
			plan = append(plan, cut)
			continue
		}
		// Keep real editorial cuts stationary.
		grid := poseGrid(ctx, clips[i].path, cut.start, cut.keep, cut.frames)
		if grid == nil {
			return nil, nil, false
		}
		if _, edges := poseChanges(grid, fps); len(edges) > 0 {
			return nil, nil, false
		}
		pivot = quietPivot(ctx, clips[i], cut, pivot, offset, fps)
		left, right := cut, cut
		left.frames = pivot
		right.frames -= pivot
		left.keep = cut.keep * float64(pivot+offset) / float64(cut.frames)
		right.start += left.keep
		right.keep -= left.keep
		out = append(out, clips[i], clips[i])
		plan = append(plan, left, right)
	}
	if len(plan) <= len(cuts) || len(plan) > 24 {
		return nil, nil, false
	}
	for i := range plan {
		plan[i].sharedGain = true
	}
	return out, plan, true
}

// For a linked take choose a stable opening first. An alternate opening
// may be used only for a measured discontinuity. Keep the original audio
// clock throughout picture comparisons. Only the final speech pass can
// change the soundtrack.
func (s *Service) hybridMovie(ctx context.Context, uid int64, source string, edit viralEdit, best *directorSelection, clips []clipInfo, cuts []timedCut, lengths []float64, fps int, out string) bool {
	ends := poseBoundaries(lengths, fps)
	if len(ends) != len(edit.reels)+1 || len(clips) != len(edit.reels) || len(cuts) != len(clips) {
		return false
	}
	for i, r := range edit.reels {
		if i == 0 || !r.linked || r.locked || r.backup.url == "" || (i+1 < len(edit.reels) && edit.reels[i+1].linked) {
			continue
		}
		path, _, err := s.videoPath(ctx, uid, agent.Reference{Kind: "video", URL: r.backup.url}, true)
		if err != nil || path == clips[i].path {
			continue
		}
		alt, err := probeClip(ctx, path)
		if err != nil || alt.seconds > 20 || alt.seconds < lengths[i]-.25 || alt.w != clips[i].w || alt.h != clips[i].h {
			continue
		}
		base := best.path
		broken := false
		for _, seam := range best.review.Seams {
			broken = broken || seam.Jump && math.Abs(seam.At-float64(ends[i])/float64(fps)) < .05
		}
		if broken {
			other := slices.Clone(clips)
			other[i] = alt
			plan := slices.Clone(cuts)
			plan[i], _, err = fitGeneratedCut(ctx, alt, cuts[i].frames, fps)
			if err != nil {
				continue
			}
			if inputs, p, ok := directorRetime(ctx, source, other, plan, lengths, fps); ok {
				other, plan = inputs, p
			}
			base = filepath.Join(filepath.Dir(out), "seam-base.mp4")
			// Re-encoding even identical AAC can change ASR evidence.
			// Compare the pictures on exactly the same audio packets.
			picture := filepath.Join(filepath.Dir(out), "seam-picture.mp4")
			args, _, _ := renderJoinArgs(other, picture, plan, fps, []clipInfo{{audio: false}}, []timedCut{{frames: ends[len(clips)], keep: float64(ends[len(clips)]) / float64(fps), rawTrack: true}})
			if encodeJoin(ctx, args, plan, nil) != nil {
				return false
			}
			mux := append([]string{"-v", "error", "-nostdin", "-xerror"}, localMedia(picture)...)
			mux = append(mux, "-i", picture)
			mux = append(mux, localMedia(best.path)...)
			mux = append(mux, "-i", best.path, "-map", "0:v:0", "-map", "1:a:0", "-c", "copy", base)
			if exec.CommandContext(ctx, "ffmpeg", mux...).Run() != nil {
				return false
			}
			alt = clips[i]
		}
		return directorHybrid(ctx, base, alt, ends[i], ends[i+1], fps, out)
	}
	return false
}

// Restoring a broken continuous seam can exchange one overlapping minor
// head movement for another. Require at least as many matches, no new
// contrary or unknown actions, and unchanged proof outside the repair.
func seamGestureGain(a, b []gestureCheck) (int, bool) {
	if len(a) == 0 || len(a) != len(b) {
		return 0, false
	}
	lost, won, secondary := 0, 0, 0
	for i, x := range a {
		y := b[i]
		if x.Action != y.Action || x.Start != y.Start || x.End != y.End {
			return 0, false
		}
		if x.Status == y.Status {
			continue
		}
		if y.Status == "different" || y.Status == "unclear" {
			return 0, false
		}
		if x.Status == "match" {
			if x.Action != "look_down" && !strings.HasPrefix(x.Action, "tilt_") {
				return 0, false
			}
			lost++
		}
		if y.Status == "match" {
			won++
		}
		if x.Status == "drift" {
			secondary--
		}
		if y.Status == "drift" {
			secondary++
		}
	}
	delta := 24*(won-lost) + 8*secondary
	return delta, lost <= 1 && won >= lost && delta >= 0
}

func openingFrames(audio []directorAudioRange, fps int) int {
	end := 0.
	for _, g := range audio {
		if g.Take != 1 || g.Backup || math.Abs(g.At-end) > .001 {
			break
		}
		end = g.Until
	}
	return int(end * float64(fps))
}

func recordActionIssues(best *directorSelection, a *directorAutoEdit) {
	for _, check := range a.Actions {
		switch check.Status {
		case "missing", "different", "drift":
			noteDirectorIssue(best, "action_"+check.Status)
		case "unclear":
			noteDirectorIssue(best, "action_unverified")
		}
	}
}

func supportsReels(reels []directorReel) bool {
	dir := directorASRDir()
	if dir == "" {
		return false
	}
	_, english := os.Stat(filepath.Join(dir, ".english-only"))
	for _, r := range reels {
		if english == nil && r.language != "" && r.language != "en" && !strings.HasPrefix(r.language, "en-") {
			return false
		}
		if !directorASRSupports(r.script) {
			return false
		}
	}
	return true
}

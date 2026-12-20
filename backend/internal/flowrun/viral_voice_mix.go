package flowrun

import (
	"context"
	"fmt"
	"math"
	"os"
	"os/exec"
	"slices"
	"strings"
)

type voiceSource struct {
	path, script  string
	take          int
	backup        bool
	originalScale float64
	omit          bool
	proof         spokenTake
}

func (v voiceSource) usable() bool {
	return v.path != "" && v.proof.Complete && !v.proof.Missing && v.proof.SafeEnd > 0
}

type voicePhrase struct {
	directorAudioRange
	words []string
}

// Split only inside sustained quiet, with a word on either side. Never
// splice individual words or synthesize missing syllables. The final line
// of a very sparse continuation can be brought forward as a voice-over
// while the earlier short reaction still closes the demonstration.
func breathGroups(ctx context.Context, v voiceSource) []voicePhrase {
	if !v.usable() {
		return nil
	}
	pcm, _ := directorPCM(ctx, v.path, nil)
	if len(pcm) == 0 || v.proof.SafeEnd > float64(len(pcm))/64000+.001 {
		return nil
	}
	// Only spread pauses between complete sentences. A hesitation inside
	// a product name or a conjunction remains part of its performance.
	sentence := map[int]bool{}
	for i, r := range v.script {
		if strings.ContainsRune(".?!。！？", r) {
			sentence[len(directorSpeechWords(v.script[:i]))] = true
		}
	}
	cut := []float64{0}
	for _, gap := range interiorPauses(pcm[:int(v.proof.SafeEnd*16000)*4], 16) {
		mid := (gap.start + gap.end) / 2
		n := 0
		for _, w := range v.proof.Words {
			if w.End <= mid {
				n += len(directorSpeechWords(w.Text))
			}
		}
		if sentence[n] && mid-cut[len(cut)-1] > .55 && v.proof.SafeEnd-mid > .55 {
			cut = append(cut, mid)
		}
	}
	cut = append(cut, v.proof.SafeEnd)
	expected := directorSpeechWords(v.script)
	var out []voicePhrase
	index := 0
	for i, start := range cut[:len(cut)-1] {
		end := cut[i+1]
		var said []string
		for _, w := range v.proof.Words {
			// Whisper may assign the following word the start of a breath.
			// Count it with the phrase containing its vowel.
			if w.End > start && w.End <= end+.001 {
				said = append(said, directorSpeechWords(w.Text)...)
			}
		}
		if i == len(cut)-2 {
			said = expected[index:]
		}
		if len(said) == 0 || index+len(said) > len(expected) {
			return nil
		}
		out = append(out, voicePhrase{directorAudioRange{Take: v.take, Backup: v.backup, In: start, Out: end}, expected[index : index+len(said)]})
		index += len(said)
	}
	return out
}

func spreadVoices(ctx context.Context, voices []voiceSource, ends []int, fps int, actions []gestureCheck) []voicePhrase {
	if len(voices) == 0 || len(voices)+1 != len(ends) || fps < 10 {
		return nil
	}
	total := float64(ends[len(voices)]) / float64(fps)
	var plan []voicePhrase
	for i, v := range voices {
		if v.omit {
			continue
		}
		groups := breathGroups(ctx, v)
		if len(groups) == 0 {
			return nil
		}
		// A standalone demonstration insert can precede a short reaction.
		// Do not move it across an instruction or another speaker.
		if i == 1 && len(voices) == 2 && len(groups) == 1 && len(plan) >= 3 && v.proof.SafeEnd < .45*(total-float64(ends[1])/float64(fps)) && len(plan[len(plan)-1].words) <= 3 {
			plan = slices.Insert(plan, len(plan)-1, groups[0])
		} else {
			plan = append(plan, groups...)
		}
	}
	if len(plan) == 0 || len(plan) > 32 {
		return nil
	}
	seconds := 0.
	for _, g := range plan {
		seconds += g.Out - g.In
	}
	if seconds < total*.50 || seconds > total*1.14 {
		return nil
	}
	// Don't stretch a short phrase to fill a long performance. Use breathing
	// room between beats and keep natural speed around the measured words.
	scale := min(1.09, total/seconds)
	gap := (total - scale*seconds) / float64(max(1, len(plan)-1))
	if gap > 3 || len(plan) == 1 && gap > .5 {
		return nil
	}
	// Keep the longest possible opening in sync with the real picture.
	// Fit only the remaining phrases around the measured demonstration.
	cursor := 0.
	native := voices[0].originalScale
	first := 0
	if native >= .82 && native <= 1.12 && !voices[0].backup {
		rem := seconds
		for i, g := range plan[:len(plan)-1] {
			if g.Take != 1 || g.In != plan[max(i-1, 0)].Out && i > 0 {
				break
			}
			rem -= g.Out - g.In
			rest := (total - g.Out*native - rem*scale) / float64(len(plan)-i-1)
			if rest < 0 || rest > 3.2 {
				break
			}
			first, gap = i+1, rest
		}
	}
	for i := range plan {
		g := &plan[i]
		if i < first {
			g.At, g.Until = g.In*native, g.Out*native
		} else {
			g.At = cursor
			g.Until = cursor + (g.Out-g.In)*scale
		}
		cursor = g.Until + gap
	}
	// A hand near the hair is a useful anchor for a short demonstration.
	// Keep both neighbouring pauses intact and avoid crowding the reaction.
	for i := 1; i < len(plan)-1; i++ {
		g := &plan[i]
		if g.Take == 1 || i < first {
			continue
		}
		delta := math.Inf(1)
		for _, a := range actions {
			if a.Observed != nil && (a.Status == "drift" || a.Status == "match") && strings.HasPrefix(a.Action, "hair_sweep") {
				d := *a.Observed - (g.At+g.Until)/2
				if math.Abs(d) < math.Abs(delta) {
					delta = d
				}
			}
		}
		if math.Abs(delta) < min(gap*.6, 1.2) {
			delta = max(delta, plan[i+1].At-g.Until-3.4)
			g.At += delta
			g.Until += delta
		}
	}
	return plan
}

func renderDirectorSpeech(ctx context.Context, movie, out string, voices []voiceSource, ends []int, fps int, actions []gestureCheck) ([]directorAudioRange, bool) {
	plan := spreadVoices(ctx, voices, ends, fps, actions)
	if len(plan) == 0 {
		return nil, false
	}
	args := []string{"-v", "error", "-nostdin", "-xerror", "-y", "-filter_complex_threads", "2"}
	for _, v := range append([]voiceSource{{path: movie}}, voices...) {
		args = append(args, localMedia(v.path)...)
		args = append(args, "-i", v.path)
	}
	var graph, tracks strings.Builder
	var ranges []directorAudioRange
	var expected []string
	for i, g := range plan {
		duration := g.Until - g.At
		if duration < .18 || g.Take < 1 || g.Take > len(voices) {
			return nil, false
		}
		fmt.Fprintf(&graph, "[%d:a:0]atrim=start=%.6f:end=%.6f,asetpts=PTS-STARTPTS,atempo=%.8f,loudnorm=I=-16:LRA=11:TP=-1.5,aresample=48000,aformat=channel_layouts=stereo,apad,atrim=duration=%.7f,afade=t=in:d=0.006,afade=t=out:st=%.7f:d=0.018,adelay=%dS:all=1[a%d];", g.Take, g.In, g.Out, (g.Out-g.In)/duration, duration, duration-.018, int(math.Round(g.At*48000)), i)
		fmt.Fprintf(&tracks, "[a%d]", i)
		ranges = append(ranges, g.directorAudioRange)
		expected = append(expected, g.words...)
	}
	duration := float64(ends[len(voices)]) / float64(fps)
	fmt.Fprintf(&graph, "%samix=inputs=%d:normalize=0:duration=longest,apad,atrim=end_sample=%d[a]", tracks.String(), len(plan), int(math.Round(duration*48000)))
	args = append(args, "-filter_complex", graph.String(), "-map", "0:v:0", "-map", "[a]", "-c:v", "copy", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", out)
	if exec.CommandContext(ctx, "ffmpeg", args...).Run() != nil {
		return nil, false
	}
	stat, err := os.Stat(out)
	if err != nil || stat.Size() > 100000000 {
		return nil, false
	}
	clip, err := probeVideo(ctx, out, 180)
	if err != nil || !clip.audio || math.Abs(clip.seconds-duration)*float64(fps) > .51 {
		return nil, false
	}
	pcm, _ := directorPCM(ctx, out, nil)
	// Long gaps between short reactions trigger hallucinations on some
	// recognizers. Verify the actual encoded audio, excluding only intervals
	// which the mix left empty and which are independently proven quiet.
	var joined []byte
	last := 0
	for _, g := range ranges {
		left, right := int(math.Round(g.At*16000))*4, int(math.Round(g.Until*16000))*4
		if left < last || right > len(pcm) || directorAudible(pcm[last:left]) {
			return nil, false
		}
		joined = append(joined, pcm[left:right]...)
		joined = append(joined, make([]byte, 16000*4/8)...)
		last = right
	}
	if directorAudible(pcm[last:]) {
		return nil, false
	}
	heard, state := directorSpeech(ctx, joined)
	if state != "measured" || len(heard) == 0 || !slices.Equal(expected, heard) {
		return nil, false
	}
	return ranges, true
}

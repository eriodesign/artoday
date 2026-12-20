package flowrun

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"math"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestDirectorSpeechPausesProtectSpeechEdges(t *testing.T) {
	// An opening silence, a short breath, two internal pauses and a tail.
	pcm := make([]byte, 300*320*4)
	loud := func(first, end int) {
		for offset := first * 320 * 4; offset < end*320*4; offset += 4 {
			binary.LittleEndian.PutUint32(pcm[offset:], math.Float32bits(.1))
		}
	}
	if len(speechPauses(pcm)) != 0 {
		t.Fatal("silent track is not evidence of speech")
	}
	loud(45, 70)
	loud(78, 86)
	loud(131, 166)
	loud(206, 246)
	pauses := speechPauses(pcm)
	if len(pauses) != 2 || pauses[0] != (speechPause{91 * .02, 126 * .02}) ||
		math.Abs(pauses[1].start-3.42) > 1e-6 || math.Abs(pauses[1].end-4.02) > 1e-6 {
		t.Fatalf("speech or leading/trailing silence treated as a pause %+v", pauses)
	}
	loud(0, 300)
	if len(speechPauses(pcm)) != 0 {
		t.Fatal("continuous audio cannot donate time")
	}
}

func TestDirectorPausePlanProtectsEverySample(t *testing.T) {
	const fps = 30
	cut := timedCut{start: .25, keep: 5.3, frames: 144}
	gap := speechPause{3.2, 4.25}
	plan := pausePlan(cut, fps, 1.7, gap)
	if len(plan) != 4 || plan[0].start >= cut.start || plan[2].start != gap.start {
		t.Fatalf("did not restore the action %+v", plan)
	}
	total := 0
	at := plan[0].start
	for i, p := range plan {
		limit := 1.30
		if i == 2 {
			limit = 2
		}
		speed := p.keep * fps / float64(p.frames)
		if math.Abs(at-p.start) > 1e-8 || speed < .8 || speed > limit+1e-8 {
			t.Fatalf("discontinuous or unsafe part %+v", p)
		}
		total += p.frames
		at += p.keep
	}
	if total != cut.frames || math.Abs(at-cut.start-cut.keep) > 1e-8 {
		t.Fatalf("wrong length or clipped tail %+v", plan)
	}
	cut.frames -= fps
	if pausePlan(cut, fps, 1.7, gap) != nil {
		t.Fatal("impossible pacing should keep original")
	}
}

func TestDirectorPausePreservesQuietAudio(t *testing.T) {
	if !CanJoinVideo() {
		t.Skip("ffmpeg unavailable")
	}
	ctx := t.Context()
	dir := t.TempDir()
	src, out := filepath.Join(dir, "tone.mp4"), filepath.Join(dir, "mix.mp4")
	cmd := exec.CommandContext(ctx, "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=gray:size=96x168:rate=30:d=5.6",
		"-f", "lavfi", "-i", "sine=frequency=250:duration=5.6", "-af", "volume=0.04:enable='between(t,3.15,4.30)'",
		"-c:v", "libx264", "-c:a", "aac", src)
	if b, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%v %s", err, b)
	}
	clip, err := probeClip(ctx, src)
	if err != nil {
		t.Fatal(err)
	}
	plan := pausePlan(timedCut{start: .25, keep: 5.3, frames: 144}, 30, 1.7, speechPause{3.2, 4.25})
	args, _, _ := timedJoinArgs([]clipInfo{clip, clip, clip, clip}, out, plan, 30)
	if err := encodeJoin(ctx, args, plan, nil); err != nil {
		t.Fatal(err)
	}
	pcm, _ := directorPCM(ctx, out, []float64{4.8})
	if len(pcm) < 4*16000*4 {
		t.Fatal("missing audio track")
	}
	energy := func(at float64) float64 {
		var sum float64
		mid := int(at*16000) * 4
		for i := mid - 6400; i < mid+6400; i += 4 {
			x := float64(math.Float32frombits(binary.LittleEndian.Uint32(pcm[i:])))
			sum += x * x
		}
		return sum
	}
	quiet := float64(plan[0].frames+plan[1].frames+plan[2].frames/2) / 30
	if ratio := energy(quiet) / energy(1); !(ratio > 0 && ratio < .01) {
		t.Fatalf("room tone muted or raised to speech level %.3f", ratio)
	}
}

func TestDirectorPrefixGainRequiresMovingAgreement(t *testing.T) {
	source, _ := poseChanges(poseFixture(44, false), 24)
	early, _ := poseChanges(poseFixture(27, false), 24)
	opposite, _ := poseChanges(poseFixture(44, true), 24)
	if prefixGain(source, early, source, 60, 24) <= 0 {
		t.Fatal("no recovery for advanced movement")
	}
	if prefixGain(source, source, source, 60, 24) != 0 || prefixGain(source, early, opposite, 60, 24) != 0 ||
		prefixGain(source, early, source, 10, 24) != 0 {
		t.Fatal("cannot retime a tie, reversal, or an empty prefix")
	}
}

func TestDirectorRecoveredPoseOnSpokenTake(t *testing.T) {
	if !CanJoinVideo() {
		t.Skip("ffmpeg unavailable")
	}
	ctx := t.Context()
	src := filepath.Join(t.TempDir(), "untrimmed.mp4")
	grid := poseFixture(38, false)
	grid = append(grid, bytes.Repeat(grid[len(grid)-poseCells:], 48)...)
	cmd := exec.CommandContext(ctx, "ffmpeg", "-v", "error", "-f", "rawvideo", "-pixel_format", "gray",
		"-s", "4x7", "-framerate", "24", "-i", "pipe:0", "-f", "lavfi", "-i", "sine=frequency=300:duration=6",
		"-vf", "scale=96:168:flags=neighbor,format=yuv420p",
		"-af", "volume=0:enable='between(t,1,2.4)+between(t,3.9,4.9)'", "-c:v", "libx264", "-c:a", "aac", src)
	cmd.Stdin = bytes.NewReader(grid)
	if b, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%v %s", err, b)
	}
	clip, err := probeClip(ctx, src)
	if err != nil {
		t.Fatal(err)
	}
	cut := timedCut{start: .3, keep: 5.4, frames: 120}
	reference := grid[:cut.frames*poseCells]
	parts := recoverPoseClock(ctx, reference, clip, cut, 24)
	if len(parts) != 4 || parts[0].start >= cut.start || math.Abs(parts[3].start+parts[3].keep-5.7) > 1e-8 {
		t.Fatalf("did not recover the early gesture without losing speech: %+v", parts)
	}
	clear(reference[80*poseCells:])
	if recoverPoseClock(ctx, reference, clip, cut, 24) != nil {
		t.Fatal("must not recover through a real source cut")
	}
}

func TestDirectorSelectedTimingsFollowOnlyRenderedPlan(t *testing.T) {
	first := timedCut{keep: 3, frames: 90}
	last := timedCut{start: .25, keep: 5.3, frames: 144}
	base := []timedCut{first, last}
	previous := []takeTiming{{Take: 2, SourceIn: .25, SourceOut: 5.55, CheckTail: true}}
	if len(selectedTimings(previous, base, nil, 30)) != 0 {
		t.Fatal("modified the timing of the original edit")
	}
	plan := append([]timedCut{first}, pausePlan(last, 30, 1.7, speechPause{3.2, 4.25})...)
	rows := selectedTimings(previous, base, plan, 30)
	if len(rows) != 1 || len(rows[0].Segments) != 4 || rows[0].Segments[0].From != 90 ||
		rows[0].Segments[3].To != 234 || rows[0].Segments[2].SourceIn != 3.2 {
		t.Fatalf("wrong timeline %+v", rows)
	}
	data, err := json.Marshal(rows)
	var legacy []takeTiming
	if err != nil || json.Unmarshal(data, &legacy) != nil || len(legacy) != 1 || legacy[0].Take != 2 ||
		!legacy[0].CheckTail || legacy[0].SourceIn != 0 || math.Abs(legacy[0].SourceOut-5.55) > 1e-8 ||
		math.Abs(legacy[0].Rate-5.55/4.8) > 1e-8 {
		t.Fatalf("incompatible timing summary %s", data)
	}
	if selectedTimings(previous, base, plan[:len(plan)-1], 30) != nil {
		t.Fatal("printed an incomplete timeline")
	}
}

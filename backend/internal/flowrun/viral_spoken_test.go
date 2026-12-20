package flowrun

import (
	"encoding/binary"
	"encoding/json"
	"math"
	"strings"
	"testing"
)

func spokenFixture(text string) ([]spokenWord, []byte) {
	terms := strings.Fields(text)
	pcm := make([]byte, len(terms)*16000)
	words := make([]spokenWord, len(terms))
	for i, term := range terms {
		words[i] = spokenWord{Text: term, Start: float64(i) * .25, End: float64(i+1) * .25, Confidence: .96}
	}
	for i := 0; i < len(pcm); i += 4 {
		binary.LittleEndian.PutUint32(pcm[i:], math.Float32bits(.1))
	}
	return words, pcm
}

func TestSpokenMatchesInOrderWithConfidence(t *testing.T) {
	for _, tc := range []struct {
		name, expected, heard    string
		complete, missing, extra bool
	}{
		{"punctuation", "It's ready. Try it!", "IT’S ready, try IT.", true, false, false},
		{"phonetic substitution", "The knight is here", "the night is here", true, false, false},
		{"slight spelling", "I bought these flowers", "I bought these flowres", false, true, true},
		{"single edit", "Bring the flowers over", "bring the flouers over", true, false, false},
		{"missing ending", "See it work now", "see it work", false, true, false},
		{"wrong order", "Bright and clear", "clear and bright", false, true, true},
		{"wrong digit", "Pack number 24345", "pack number 24385", false, true, true},
		{"different line", "Here is the answer", "People will remember today", false, true, true},
		{"CJK segmentation", "转身看这里。", "转身 看 这里", true, false, false},
		{"unexpected intro", "Here we go", "again here we go", true, false, true},
		{"internal addition", "Here we go", "here now we go", true, false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			words, pcm := spokenFixture(tc.heard)
			out, err := matchSpoken(directorSpeechWords(tc.expected), words, pcm)
			if err != nil || out.Complete != tc.complete || out.Missing != tc.missing || out.Extra != tc.extra ||
				(out.SafeEnd > 0) != (tc.complete && !tc.extra) || out.Score < 0 || out.Score > 100 {
				t.Fatalf("unexpected decision %+v, %v", out, err)
			}
		})
	}
}

func TestSpokenUsesActualReleaseBeforeTrailingWords(t *testing.T) {
	words, pcm := spokenFixture("Show the ending extra stuff after")
	wanted := directorSpeechWords("Show the ending")
	// Recognition leads the real end of the word. First test the case
	// where no safe acoustic cut exists, despite the reliable prefix.
	continuous, err := matchSpoken(wanted, words, pcm)
	if err != nil || !continuous.Complete || !continuous.Extra || continuous.SafeEnd != 0 {
		t.Fatalf("cut through speech %+v %v", continuous, err)
	}
	clear(pcm[85*640 : 89*640])
	out, err := matchSpoken(wanted, words, pcm)
	if err != nil || !out.Complete || !out.Extra || out.Missing || out.Score >= 80 || math.Abs(out.SafeEnd-.87) > 1e-6 {
		t.Fatalf("missed acoustic release %+v %v", out, err)
	}
	data, err := json.Marshal(out)
	if err != nil || strings.Contains(string(data), "ending") {
		t.Fatalf("transcript leaked into report %s", data)
	}
	for i := 0; i < len(pcm); i += 4 {
		binary.LittleEndian.PutUint32(pcm[i:], math.Float32bits(.006))
	}
	out, err = matchSpoken(wanted, words, pcm)
	if err != nil || out.SafeEnd != 0 {
		t.Fatal("mistook quiet speech for a pause")
	}
}

func TestSpokenFirstCompleteLineAndASRNoise(t *testing.T) {
	words, pcm := spokenFixture("Go right now go right now")
	clear(pcm[75*640 : 83*640])
	out, err := matchSpoken(directorSpeechWords("go right now"), words, pcm)
	if err != nil || !out.Extra || !out.Complete || out.SafeEnd < .75 || out.SafeEnd > .83 {
		t.Fatalf("late repeat replaced first utterance %+v", out)
	}
	words, pcm = spokenFixture("Go right now uh")
	words[3].Confidence = .08
	out, err = matchSpoken(directorSpeechWords("go right now"), words, pcm)
	if err != nil || out.Extra || !out.Complete || out.SafeEnd != 1 {
		t.Fatalf("false extra words or clipped real tail %+v", out)
	}
	words[2].Confidence = .02
	out, err = matchSpoken(directorSpeechWords("go right now"), words, pcm)
	if err != nil || out.Complete || out.SafeEnd != 0 {
		t.Fatal("unreliable ending accepted")
	}
	words[2].Confidence = math.NaN()
	if _, err = matchSpoken(directorSpeechWords("go right now"), words, pcm); err == nil {
		t.Fatal("accepted broken confidence data")
	}
}

func TestSpokenMissingOfflineModelIsNotASpeechFailure(t *testing.T) {
	t.Setenv("ARTODAY_DIRECTOR_ASR_DIR", "")
	if out, err := directorSpoken(t.Context(), "missing.mp4", "a line"); err == nil || out.Missing || out.SafeEnd != 0 {
		t.Fatalf("missing model should be inconclusive %+v %v", out, err)
	}
}

package flowrun

import (
	"encoding/binary"
	"math"
	"slices"
	"strings"
	"testing"
)

func TestDirectorSpeechPreserved(t *testing.T) {
	for _, test := range []struct {
		before, after string
		want          bool
	}{
		{"HOLD up, girls! You’re ready.", "hold up girls, you're ready", true},
		{"let me see the back please", "let me see the bag please", true},
		{"look right down in that cart", "look right down in that", false},
		{"look right down in that cart", "look right down in the cart", true},
		{"look right down in that cart", "look right down cart", false},
		{"see the back", "", false},
		{"see the back", "see the back see the back", false},
		{"购物车", "购物车马上抢购", false},
		{"check out the hairline", "hairline the out check", false},
		{"请点击下方的购物车", "请点击下方的购物", false},
		{"请点击下方的购物车", "请点击下面的购物车", true},
		{"试戴这款假发，好看吗？", "试戴好看吗", false},
		{"Look 这里", "look 这 里", true},
	} {
		got := directorSpeechPreserved(directorSpeechWords(test.before), directorSpeechWords(test.after))
		if got != test.want {
			t.Errorf("from %q to %q: preserved=%v", test.before, test.after, got)
		}
	}
	if !slices.Equal(directorSpeechWords("It’s 29 元。"), []string{"its", "29", "元"}) {
		t.Error("unexpected normalization")
	}
}

func TestDirectorSpeechOffline(t *testing.T) {
	pcm := make([]byte, 320*4*2)
	for i := 0; i < len(pcm); i += 4 {
		if i == len(pcm)/2 && directorAudible(pcm) {
			t.Error("isolated sound mistaken for speech")
		}
		binary.LittleEndian.PutUint32(pcm[i:], math.Float32bits(.1))
	}
	for _, setting := range []struct{ dir, status string }{{"", "disabled"}, {".", "unavailable"}, {t.TempDir(), "unavailable"}} {
		t.Setenv("ARTODAY_DIRECTOR_ASR_DIR", setting.dir)
		if words, status := directorSpeech(t.Context(), pcm); status != setting.status || words != nil {
			t.Fatalf("status %s", status)
		}
	}
	if !directorAudible(pcm) {
		t.Error("sustained sound ignored")
	}
}

func TestDirectorExtraSpeech(t *testing.T) {
	tokens := directorSpeechWords
	intro := "See how they move and bounce."
	outro := "And the ends have these little curls."
	other := "One two three four five six seven eight nine ten eleven twelve thirteen fourteen."
	for _, x := range []struct {
		plans [][]string
		heard string
		want  bool
	}{
		{[][]string{tokens(intro), tokens(outro)}, intro + outro + other, true},
		{[][]string{tokens(outro), tokens(intro)}, intro + outro + " That's it!", false},
		{[][]string{tokens(intro), nil}, intro + outro + other, false},
		{[][]string{tokens(intro), tokens(outro)}, other + other, false},
		{[][]string{tokens(intro)}, strings.Repeat("move ", 28), false},
		{[][]string{tokens("看一下发尾的小卷")}, "看一下发尾的小卷这里又出现了多余的台词", true},
		{[][]string{tokens(intro)}, "", false},
	} {
		if directorExtraSpeech(x.plans, tokens(x.heard)) != x.want {
			t.Errorf("unexpected result for %q", x.heard)
		}
	}
}

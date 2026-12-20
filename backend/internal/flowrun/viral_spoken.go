package flowrun

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/binary"
	"encoding/json"
	"errors"
	"math"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

//go:embed viral_spoken.py
var spokenTranscribe string

type spokenWord struct {
	Text       string  `json:"text"`
	Start      float64 `json:"start"`
	End        float64 `json:"end"`
	Confidence float64 `json:"confidence"`
}

// Complete describes coverage of the plan. A complete line may still be
// followed by unscripted dialogue. SafeEnd is zero when trimming is unsafe.
type spokenTake struct {
	Words    []spokenWord `json:"-"`
	Score    int          `json:"score"`
	Complete bool         `json:"complete"`
	Extra    bool         `json:"extra"`
	Missing  bool         `json:"missing"`
	SafeEnd  float64      `json:"safe_end"`
}

var errSpoken = errors.New("无法在本地核对口播")

// Only pass bounded local PCM to the isolated interpreter. Never prime
// recognition with the expected words or send either to a remote service.
func directorSpoken(parent context.Context, path string, expected string) (spokenTake, error) {
	dir := directorASRDir()
	wanted := directorSpeechWords(expected)
	if len(wanted) == 0 || len(wanted) > 512 || !directorASRInstalled(dir) || !directorASRLanguage(dir, expected) {
		return spokenTake{}, errSpoken
	}
	python, model := filepath.Join(dir, "venv", "bin", "python"), filepath.Join(dir, "model")
	ctx, cancel := context.WithTimeout(parent, 45*time.Second)
	defer cancel()
	select {
	case directorASRSlot <- struct{}{}:
		defer func() { <-directorASRSlot }()
	case <-ctx.Done():
		return spokenTake{}, ctx.Err()
	}
	pcm, _ := directorPCM(ctx, path, nil)
	if len(pcm) == 0 || len(pcm) > 61*16000*4 {
		return spokenTake{}, errSpoken
	}
	if !directorAudible(pcm) {
		return spokenTake{Missing: true}, nil
	}
	cmd := exec.CommandContext(ctx, python, "-I", "-B", "-c", spokenTranscribe, model)
	cmd.Env = []string{"HF_HUB_OFFLINE=1", "TRANSFORMERS_OFFLINE=1", "HF_HUB_DISABLE_TELEMETRY=1", "OMP_NUM_THREADS=2", "OPENBLAS_NUM_THREADS=1", "TOKENIZERS_PARALLELISM=false"}
	cmd.Stdin = bytes.NewReader(pcm)
	out, err := cmd.Output()
	if ctx.Err() != nil {
		return spokenTake{}, ctx.Err()
	}
	var words []spokenWord
	if err != nil || len(out) > 128<<10 || json.Unmarshal(out, &words) != nil || len(words) > 512 {
		return spokenTake{}, errSpoken
	}
	return matchSpoken(wanted, words, pcm)
}

var soundAlikes = strings.NewReplacer("ph", "f", "kn", "n", "wr", "r", "wh", "w", "ck", "k")

// A weak spelling match can explain one phonetic substitution among strong
// neighbours. Never use it on short words, digits or single CJK characters.
func closeSpelling(a, b string) bool {
	if min(len(a), len(b)) < 4 || max(len(a), len(b)) > 48 || len(a)-len(b) > 1 || len(b)-len(a) > 1 {
		return false
	}
	for _, s := range []string{a, b} {
		for _, ch := range s {
			if ch < 'a' || ch > 'z' {
				return false
			}
		}
	}
	if a[0] != b[0] || a[len(a)-1] != b[len(b)-1] || min(len(a), len(b)) < 5 {
		return soundAlikes.Replace(a) == soundAlikes.Replace(b)
	}
	i := 0
	for i < min(len(a), len(b)) && a[i] == b[i] {
		i++
	}
	if len(a) > len(b) {
		return a[i+1:] == b[i:]
	}
	if len(a) < len(b) {
		return a[i:] == b[i+1:]
	}
	return i < len(a) && a[i+1:] == b[i+1:]
}

type spokenToken struct {
	text string
	word int
}

// Semi-global alignment. A skip inside the planned line costs more than
// stopping after the last matching word. This prevents later repetitions
// from moving the cut point past the first complete utterance.
func spokenPath(plan []string, tokens []spokenToken, words []spokenWord) []int {
	width := len(tokens) + 1
	trace := make([]byte, (len(plan)+1)*width)
	row := make([]float64, width)
	for j := range row {
		row[j] = -.4 * float64(j)
	}
	for i, target := range plan {
		diag := row[0]
		row[0] -= .6
		for j, heard := range tokens {
			prev := row[j+1]
			best, step := prev-.6, byte('d')
			if insert := row[j] - .4; insert > best {
				best, step = insert, 'i'
			}
			quality := 0.
			if target == heard.text {
				quality = 1
			} else if closeSpelling(target, heard.text) {
				quality = .7
			}
			if quality > 0 {
				if match := diag + quality*(.65+.35*words[heard.word].Confidence); match > best {
					best, step = match, 'm'
				}
			}
			trace[(i+1)*width+j+1] = step
			diag, row[j+1] = prev, best
		}
	}
	end := 0
	for j, score := range row {
		if score > row[end] {
			end = j
		}
	}
	path := make([]int, len(plan))
	for i, j := len(plan), end; i > 0; {
		switch trace[i*width+j] {
		case 'm':
			path[i-1] = j - 1
			i--
			j--
		case 'i':
			j--
		default:
			path[i-1] = -1
			i--
		}
	}
	return path
}

func matchSpoken(plan []string, words []spokenWord, pcm []byte) (spokenTake, error) {
	duration := float64(len(pcm)) / (16000 * 4)
	var tokens []spokenToken
	for i, w := range words {
		if !(w.Start >= 0 && w.End >= w.Start && w.End <= duration+.2 && w.Confidence >= 0 && w.Confidence <= 1) ||
			i > 0 && w.Start < words[i-1].End-.05 {
			return spokenTake{}, errSpoken
		}
		for _, text := range directorSpeechWords(w.Text) {
			tokens = append(tokens, spokenToken{text, i})
		}
	}
	if len(plan) == 0 || len(plan) > 512 || len(tokens) > 512 {
		return spokenTake{}, errSpoken
	}
	result := spokenTake{Words: words}
	path := spokenPath(plan, tokens, words)
	used := make([]bool, len(tokens))
	var coverage, confidence float64
	approx, last := 0, -1
	for i, j := range path {
		if j < 0 {
			result.Missing = true
			continue
		}
		used[j], last = true, j
		p := words[tokens[j].word].Confidence
		confidence += p
		credit := .65 + .35*p
		if tokens[j].text != plan[i] {
			approx++
			credit *= .7
		}
		coverage += credit
	}
	// Ignore isolated, low-confidence ASR noise. A sustained unplanned
	// phrase is actionable even when individual invented words are uncertain.
	extra, next, interior := 0, -1, false
	for i := 0; i < len(tokens); {
		if used[i] {
			i++
			continue
		}
		first := i
		var strong float64
		for i < len(tokens) && !used[i] {
			strong = max(strong, words[tokens[i].word].Confidence)
			i++
		}
		start := words[tokens[first].word].Start
		stop := words[tokens[i-1].word].End
		if strong < .5 && (i-first == 1 && stop-start < .45 || stop-start < .25) {
			continue
		}
		from, to := min(len(pcm), 4*int(start*16000)), min(len(pcm), 4*int(stop*16000))
		if to <= from || !directorAudible(pcm[from:to]) {
			continue
		}
		extra += i - first
		if first < last {
			interior = true
		} else {
			next = tokens[first].word
		}
	}
	result.Extra = extra > 0
	n := len(plan)
	result.Score = int(math.Round(200 * coverage / float64(2*n+extra)))
	if result.Missing || last < 0 || confidence < .55*float64(n) || approx*3 > n {
		return result, nil
	}
	ending := words[tokens[last].word]
	if ending.Confidence < .4 || ending.Start >= ending.End {
		return result, nil
	}
	result.Complete = true
	if !interior {
		result.SafeEnd = spokenSafeEnd(pcm, ending, next, words)
	}
	return result, nil
}

// ASR timestamps can lead the actual vowel by several hundred milliseconds.
// Find an acoustic boundary after the last word, including soft consonants.
// Never cut a continuous voiced run or infer a safe edit from ASR alone.
func spokenSafeEnd(pcm []byte, last spokenWord, next int, words []spokenWord) float64 {
	const block = 160 * 4 // 10 ms
	duration := float64(len(pcm)) / (16000 * 4)
	energy := make([]float64, len(pcm)/block)
	for i := range energy {
		for j := i * block; j < (i+1)*block; j += 4 {
			x := float64(math.Float32frombits(binary.LittleEndian.Uint32(pcm[j:])))
			energy[i] += x * x / 160
		}
	}
	start := int(math.Ceil(last.End*100 - 1e-8))
	if next < 0 {
		// On a clean take keep all audible material and a short release.
		for i := len(energy) - 1; i >= start; i-- {
			if energy[i] > 1e-5 {
				return min(duration, float64(i+1)*.01+.15)
			}
		}
		return min(duration, last.End+.15)
	}
	after := words[next]
	limit := min(len(energy), start+65, int(math.Floor((after.End-.04)*100)))
	if limit <= start || last.End <= last.Start {
		return 0
	}
	// Require a 20 dB drop as well as absolute quiet. A softly spoken
	// phrase can itself sit below -40 dBFS throughout.
	var peak float64
	for _, e := range energy[max(0, int(last.Start*100)):limit] {
		peak = max(peak, e)
	}
	threshold := min(1e-4, peak*.01)
	for i := start; i < limit; {
		if energy[i] >= threshold {
			i++
			continue
		}
		lo := i
		for i < limit && energy[i] < threshold {
			i++
		}
		if i-lo >= 3 {
			return min(float64(lo)*.01+.12, float64(lo+i)*.005)
		}
	}
	return 0
}

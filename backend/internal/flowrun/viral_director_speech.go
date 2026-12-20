package flowrun

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/binary"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unicode"
)

//go:embed viral_director_speech.py
var directorTranscribe string

// Bound CPU and model memory even if several long remakes finish together.
var directorASRSlot = make(chan struct{}, 1)

// An explicit setting (including an empty opt-out) always wins. Only discover
// an offline installation marked ready by the current user. Never search PATH,
// a working directory, a shared temporary directory or another user's home.
func directorASRDir() string {
	if dir, set := os.LookupEnv("ARTODAY_DIRECTOR_ASR_DIR"); set {
		return dir
	}
	dir := privateDirectorInstall("artoday-director", "model")
	if !directorASRInstalled(dir) {
		return ""
	}
	return dir
}

func privateDirectorInstall(name, models string) string {
	home, err := os.UserHomeDir()
	if err != nil || !filepath.IsAbs(home) {
		return ""
	}
	cache := filepath.Join(home, ".cache")
	dir := filepath.Join(cache, name)
	ready := filepath.Join(dir, ".ready")
	for _, path := range []string{
		home, cache, dir, filepath.Join(dir, "venv"), filepath.Join(dir, "venv", "bin"),
		filepath.Join(dir, models), ready,
	} {
		info, err := os.Lstat(path)
		if err != nil || info.Mode().Perm()&0o022 != 0 {
			return ""
		}
		stat, ok := info.Sys().(*syscall.Stat_t)
		if !ok || int(stat.Uid) != os.Geteuid() {
			return ""
		}
		if (path == ready && !info.Mode().IsRegular()) || (path != ready && !info.IsDir()) {
			return ""
		}
	}
	return dir
}

func directorASRInstalled(dir string) bool {
	if !filepath.IsAbs(dir) {
		return false
	}
	python := filepath.Join(dir, "venv", "bin", "python")
	model := filepath.Join(dir, "model")
	for _, path := range []string{python, filepath.Join(model, "model.bin"), filepath.Join(model, "config.json"), filepath.Join(model, "tokenizer.json")} {
		info, err := os.Stat(path) // venv/bin/python commonly links to the system interpreter.
		if err != nil || !info.Mode().IsRegular() || info.Size() == 0 || (path == python && info.Mode()&0o111 == 0) {
			return false
		}
	}
	return true
}

func directorASRSupports(script string) bool {
	return directorASRLanguage(directorASRDir(), script)
}

// The offline installer may mark an English-only Whisper model. Avoid treating
// a language mismatch as missed dialogue. Latin-script cues are a conservative
// heuristic, not language identification; allow isolated names and loanwords.
func directorASRLanguage(dir, script string) bool {
	if !filepath.IsAbs(dir) {
		return false
	}
	if _, err := os.Lstat(filepath.Join(dir, ".english-only")); err != nil {
		return os.IsNotExist(err)
	}
	for _, r := range script {
		if unicode.IsLetter(r) && !unicode.Is(unicode.Latin, r) {
			return false
		}
	}
	words := directorSpeechWords(script)
	cues := 0
	for _, word := range words {
		switch word {
		case "hola", "gracias", "bonjour", "merci", "ciao", "grazie", "obrigado", "obrigada", "hallo", "danke", "guten", "merhaba":
			return false
		case "el", "la", "los", "las", "un", "una", "uno", "es", "de", "del", "en", "por", "para", "que", "esta", "este", "con", "muy",
			"je", "suis", "est", "les", "une", "des", "vous", "pour", "et", "le", "avec", "cest", "ce", "pas", "du",
			"ich", "ist", "das", "der", "und", "ein", "eine", "nicht", "für", "mit", "sie", "zu", "sono", "il", "di", "che", "uma", "eu", "você":
			cues++
		default:
			if strings.IndexFunc(word, func(r rune) bool { return r > unicode.MaxASCII }) >= 0 {
				cues++
			}
		}
	}
	return cues < 2 || cues*5 < len(words)
}

// Always compare audible regions per take, even when no local ASR is
// installed. A silent replacement in the middle of a film must not win
// because its remaining takes contain sound.
func directorPCM(parent context.Context, path string, lengths []float64) ([]byte, []bool) {
	ctx, cancel := context.WithTimeout(parent, 30*time.Second)
	defer cancel()
	args := append([]string{"-nostdin", "-v", "error"}, localMedia(path)...)
	args = append(args, "-i", path, "-t", "121", "-map", "0:a:0", "-vn", "-ac", "1", "-ar", "16000", "-f", "f32le", "-")
	pcm, err := exec.CommandContext(ctx, "ffmpeg", args...).Output()
	if err != nil || len(pcm) == 0 || len(pcm)%4 != 0 {
		return nil, nil
	}
	var active []bool
	var elapsed float64
	start := 0
	for _, length := range lengths {
		elapsed += length
		end := min(len(pcm), int(math.Round(elapsed*16000))*4)
		if end <= start {
			return nil, nil
		}
		// Ignore codec bleed from neighbouring takes.
		padding := min(6400, (end-start)/8/4*4)
		active = append(active, directorAudible(pcm[start+padding:end-padding]))
		start = end
	}
	return pcm, active
}

// Only mono PCM is passed to the offline helper. No account data, media URL
// or environment credentials cross this boundary. Never persist the transcript.
func directorSpeech(parent context.Context, pcm []byte) ([]string, string) {
	if len(pcm) == 0 {
		return nil, "unavailable"
	}
	if !directorAudible(pcm) {
		return nil, "quiet"
	}
	dir := directorASRDir()
	if dir == "" {
		return nil, "disabled"
	}
	if !directorASRInstalled(dir) {
		return nil, "unavailable"
	}
	python := filepath.Join(dir, "venv", "bin", "python")
	model := filepath.Join(dir, "model")
	ctx, cancel := context.WithTimeout(parent, 30*time.Second)
	defer cancel()
	select {
	case directorASRSlot <- struct{}{}:
		defer func() { <-directorASRSlot }()
	case <-ctx.Done():
		return nil, "unavailable"
	}
	cmd := exec.CommandContext(ctx, python, "-I", "-B", "-c", directorTranscribe, model)
	cmd.Env = []string{"HF_HUB_OFFLINE=1", "TRANSFORMERS_OFFLINE=1", "HF_HUB_DISABLE_TELEMETRY=1", "OMP_NUM_THREADS=2", "OPENBLAS_NUM_THREADS=1", "TOKENIZERS_PARALLELISM=false"}
	cmd.Stdin = bytes.NewReader(pcm)
	out, err := cmd.Output()
	if err != nil || len(out) > 64<<10 {
		return nil, "unavailable"
	}
	words := directorSpeechWords(string(out))
	if len(words) == 0 || len(words) > 2000 {
		return nil, "unavailable"
	}
	return words, "measured"
}

func directorAudible(pcm []byte) bool {
	// Two adjacent 20ms frames above -50 dBFS avoid treating an isolated
	// click or a silent AAC stream as speech and hallucinating words.
	const samples = 320
	active := false
	for len(pcm) >= 4*samples {
		var energy float64
		for i := 0; i < 4*samples; i += 4 {
			x := float64(math.Float32frombits(binary.LittleEndian.Uint32(pcm[i:])))
			energy += x * x
		}
		loud := energy >= samples*1e-5
		if loud && active {
			return true
		}
		active = loud
		pcm = pcm[4*samples:]
	}
	return false
}

func directorSpeechWords(text string) []string {
	var words []string
	var word strings.Builder
	flush := func() {
		if word.Len() > 0 {
			words = append(words, word.String())
			word.Reset()
		}
	}
	for _, r := range strings.ToLower(text) {
		switch {
		case unicode.In(r, unicode.Han, unicode.Hiragana, unicode.Katakana, unicode.Hangul):
			flush()
			words = append(words, string(r))
		case unicode.IsLetter(r) || unicode.IsNumber(r):
			word.WriteRune(r)
		case r != '\'' && r != '’':
			flush()
		}
	}
	flush()
	return words
}

// Compare observed speech to the incumbent, not to an invented script.
// Ordered overlap absorbs isolated ASR substitutions. An ending that stops
// on the preceding words instead of finishing the line is a separate veto.
func directorSpeechPreserved(before, after []string) bool {
	n, m := len(before), len(after)
	if n == 0 {
		return true
	}
	if m == 0 || n > 2000 || m > 2000 {
		return false
	}
	row := make([]int, m+1)
	early := 0
	for i, x := range before {
		diag := 0
		for j, y := range after {
			prev := row[j+1]
			if x == y {
				row[j+1] = diag + 1
			} else {
				row[j+1] = max(prev, row[j])
			}
			diag = prev
		}
		if i < n-1 && x == after[m-1] && (i == 0 || m == 1 || before[i-1] == after[m-2]) {
			early = row[m]
		}
	}
	if early == row[m] && before[n-1] != after[m-1] {
		return false
	}
	return row[m] > 0 && max(n, m)-row[m] <= max(1, n/6)
}

// Detect substantial additions even in the very first render. Require strong
// evidence of the planned language and content before using word counts.
// Clip order is irrelevant here. Words are never included in a review.
func directorExtraSpeech(plans [][]string, heard []string) bool {
	if len(plans) == 0 || len(heard) > 2000 {
		return false
	}
	counts := make(map[string]int)
	planned := 0
	for _, words := range plans {
		// Missing script, non-speaking cut, or partial historical evidence.
		if len(words) == 0 {
			return false
		}
		for _, word := range words {
			counts[word]++
		}
		planned += len(words)
	}
	if planned < 5 || len(heard)-planned < max(9, (planned+2)/3) {
		return false
	}
	matched := 0
	for _, word := range heard {
		if counts[word] > 0 {
			counts[word]--
			matched++
		}
	}
	return matched*5 >= planned*4
}

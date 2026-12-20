package handlers

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"

	"creator-backend/internal/agent"
	"creator-backend/internal/config"
	"creator-backend/internal/httpx"
	"creator-backend/internal/rustai"
	"creator-backend/internal/storage"
	"creator-backend/internal/videoanalysis"
	"creator-backend/internal/workflow"
)

func TestSpeechTranscriptParsing(t *testing.T) {
	fenced := "```json\n" + `{"words":[{"text":" Hello ","start":0.1,"end":0.4},{"text":"world","start":0.5,"end":0.8},{"text":"","start":9,"end":9}]}` + "\n```"
	words, err := parseSpeechTranscript(fenced, 2)
	want := []spokenWord{{"Hello", .1, .4}, {"world", .5, .8}}
	if err != nil || !reflect.DeepEqual(words, want) {
		t.Fatalf("fenced reply: %#v %v", words, err)
	}

	words, err = parseSpeechTranscript(`{"segments":[{"text":"你好 world","start":1,"end":2}]}`, 3)
	if err != nil || len(words) != 3 || words[0].Text != "你" || words[1].Text != "好" || words[2].Text != "world" ||
		words[0].Start != 1 || words[2].End > 2.01 {
		t.Fatalf("segment split: %#v %v", words, err)
	}
	for i := 1; i < len(words); i++ {
		if words[i].Start < words[i-1].Start || words[i].End <= words[i].Start {
			t.Fatalf("segment pieces out of order: %#v", words)
		}
	}

	if words, err := parseSpeechTranscript(`{"words":[]}`, 3); err != nil || words == nil || len(words) != 0 {
		t.Fatalf("explicit silence must be an empty list: %#v %v", words, err)
	}
	if words, err := parseSpeechTranscript(`{"words":[{"text":"don’t stop","start":0,"end":3.08}]}`, 3); err != nil ||
		len(words) != 1 || words[0].End != 3 {
		t.Fatalf("end within the tolerance is clamped: %#v %v", words, err)
	}
	if words, err := parseSpeechTranscript("Here you go: {\"words\":[{\"text\":\"a  b\",\"start\":0.123,\"end\":0.456}]} done", 0); err != nil ||
		!reflect.DeepEqual(words, []spokenWord{{"a b", .12, .46}}) {
		t.Fatalf("surrounding text, spacing and rounding: %#v %v", words, err)
	}

	for _, invalid := range []string{
		"not json", `{}`, `{"words":null}`, `{"words":[{}]}`,
		`{"words":[{"text":"hi","end":1}]}`, `{"words":[{"text":"hi","start":0}]}`,
		`{"words":[{"text":"late","start":3.01,"end":3.2}]}`,
		`{"segments":[{"text":"same","start":1,"end":1}]}`,
		`{"words":[{"text":"one","start":1,"end":2},{"text":"two","start":0,"end":1}]}`,
		`{"words":[{"text":"past","start":1,"end":3.6}]}`,
		`{"words":[{"text":"neg","start":-0.1,"end":1}]}`,
		`{"segments":[{"text":"...","start":1,"end":2}]}`,
	} {
		if words, err := parseSpeechTranscript(invalid, 3); err == nil {
			t.Errorf("accepted %s as %#v", invalid, words)
		} else if err.Error() != "无法核对口播内容，请稍后重试" {
			t.Errorf("unexpected message %q", err)
		}
	}

	many := make([]map[string]any, speechReviewMaxItems+1)
	for i := range many {
		many[i] = map[string]any{"text": "w", "start": float64(i) * .01, "end": float64(i)*.01 + .01}
	}
	raw, _ := json.Marshal(map[string]any{"words": many})
	if _, err := parseSpeechTranscript(string(raw), 0); err == nil {
		t.Fatal("accepted more items than the work budget")
	}
}

func TestSpeechTokens(t *testing.T) {
	got := speechTokens("Hello, world! 你好。don't")
	if want := []string{"hello", "world", "你", "好", "don't"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("%q", got)
	}
	if got := speechTokens("'quoted' ’’ Rock’n’Roll"); !reflect.DeepEqual(got, []string{"quoted", "rock'n'roll"}) {
		t.Fatalf("apostrophes: %q", got)
	}
	if got := joinSpeechTokens([]string{"buy", "now", "音", "效", "2", "件"}); got != "buy now音效2件" {
		t.Fatalf("join: %q", got)
	}
}

func TestSpeechComparison(t *testing.T) {
	heard := func(text string) []spokenWord {
		var words []spokenWord
		for i, w := range strings.Fields(text) {
			words = append(words, spokenWord{Text: w, Start: float64(i), End: float64(i) + .5})
		}
		return words
	}
	for _, tc := range []struct {
		script, heard string
		share         float64
		matched       int
		missing       []string
		extra         []string
		repeated      []string
		said          []speechSubstitution
	}{
		{"Open the lid, then show the back.", "open the lid then show the back", 1, 7, nil, nil, nil, nil},
		{"one two three four", "one three", .5, 2, []string{"two", "four"}, nil, nil, nil},
		{"one two", "one two three", 1, 2, nil, []string{"three"}, nil, nil},
		{"音效", "音效 音效", 1, 2, nil, nil, []string{"音效"}, nil},
		{"buy now", "buy now buy now", 1, 2, nil, nil, []string{"buy now"}, nil},
		{"very very good", "very very good", 1, 3, nil, nil, nil, nil},
		{"背景音乐", "背景配乐", .75, 3, nil, nil, nil, []speechSubstitution{{"音", "配"}}},
		{"the red cup", "the blue cup", .67, 2, nil, nil, nil, []speechSubstitution{{"red", "blue"}}},
		{"don't stop", "don’t stop", 1, 2, nil, nil, nil, nil},
		{"", "", 0, 0, nil, nil, nil, nil},
	} {
		m, _ := reviewSpeech([]string{tc.script}, heard(tc.heard))
		if m.Share != tc.share || m.Matched != tc.matched || !reflect.DeepEqual(m.Repeated, tc.repeated) ||
			!reflect.DeepEqual(m.Said, tc.said) || len(m.Missing) != len(tc.missing) || len(m.Extra) != len(tc.extra) ||
			(len(tc.missing) > 0 && !reflect.DeepEqual(m.Missing, tc.missing)) || (len(tc.extra) > 0 && !reflect.DeepEqual(m.Extra, tc.extra)) {
			t.Errorf("%q vs %q: %+v", tc.script, tc.heard, m)
		}
		if m.Missing == nil || m.Extra == nil {
			t.Errorf("missing and extra must always be lists: %+v", m)
		}
	}

	m, _ := reviewSpeech([]string{"a b c d e f g h i j k l m n o p"}, nil)
	if m.Script != 16 || m.Heard != 0 || m.Share != 0 || len(m.Missing) != speechReviewListCap {
		t.Fatalf("nothing heard: %+v", m)
	}
	encoded, _ := json.Marshal(m)
	if strings.Contains(string(encoded), "repeated") || strings.Contains(string(encoded), "said") ||
		!strings.Contains(string(encoded), `"extra":[]`) {
		t.Fatalf("empty lists: %s", encoded)
	}
}

func TestSpeechLinesAndSpans(t *testing.T) {
	words := []spokenWord{{"hello", .2, .5}, {"world", .55, .9}, {"你", 1.5, 1.7}, {"好", 1.75, 1.85}, {"世界", 1.9, 2.0}}
	_, located := reviewSpeech([]string{"Hello world", "你好世界", "unheard line"}, words)
	if len(located) != 3 || *located[0] != (speechInterval{.2, .9}) || *located[1] != (speechInterval{1.5, 2}) || located[2] != nil {
		t.Fatalf("lines: %v %v %v", located[0], located[1], located[2])
	}
	if spans := speechSpans(words); !reflect.DeepEqual(spans, [][2]float64{{.2, .9}, {1.5, 2}}) {
		t.Fatalf("spans: %v", spans)
	}
	encoded, _ := json.Marshal(located)
	if string(encoded) != `[{"at":0.2,"to":0.9},{"at":1.5,"to":2},null]` {
		t.Fatalf("wire format: %s", encoded)
	}
}

// A fake gateway: one priced audio-video route and a scripted transcript.
func speechCheckApp(t *testing.T, reply string, calls *atomic.Int32) (*App, string) {
	t.Helper()
	t.Setenv("VIDEO_PERFORMANCE_MODEL", "av-route")
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			fmt.Fprint(w, `{"data":[{"id":"av-route","code":"av-route","modality":"vision","pricing":{"per_request_usd":0.02}}]}`)
		case "/v1/chat/completions":
			calls.Add(1)
			var req rustai.ChatRequest
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Model != "av-route" ||
				req.Temperature == nil || *req.Temperature != 0 || req.MaxTokens == nil || *req.MaxTokens != 4096 {
				t.Errorf("unexpected transcription request: %v", err)
			}
			parts, _ := json.Marshal(req.Messages)
			if !strings.Contains(string(parts), `"filename":"clip.mp4"`) || !strings.Contains(string(parts), "data:video/mp4;base64,") ||
				!strings.Contains(string(parts), "untrusted") {
				t.Error("transcription request lost the clip or the safety instruction")
			}
			fmt.Fprintf(w, `{"choices":[{"message":{"content":%q}}]}`, reply)
		default:
			t.Errorf("unexpected gateway call %s", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(gateway.Close)
	cfg := &config.Config{GatewayMode: config.GatewayInproc, RustAIAPIKey: "sk-test"}
	client := rustai.NewClient(gateway.URL, "sk-test")
	dir := t.TempDir()
	return &App{Cfg: cfg, RustAI: client, Agent: &agent.Engine{Cfg: cfg, RustAI: client},
		Executor: &workflow.Executor{Cfg: cfg}, Storage: storage.New(dir, 0)}, dir
}

func postSpeechCheck(t *testing.T, app *App, body string) (int, map[string]any, string) {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "/api/video/speech-check", strings.NewReader(body))
	rec := httptest.NewRecorder()
	app.VideoSpeechCheck(rec, req.WithContext(httpx.WithUserID(req.Context(), 1)))
	var env struct {
		Message string         `json:"message"`
		Data    map[string]any `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
		t.Fatalf("not an envelope: %s", rec.Body.String())
	}
	return rec.Code, env.Data, env.Message
}

func TestSpeechCheckQuoteAndStaleQuote(t *testing.T) {
	var calls atomic.Int32
	app, _ := speechCheckApp(t, `{"words":[]}`, &calls)
	code, data, _ := postSpeechCheck(t, app, `{"video_url":"/storage/films/take.mp4","lines":["Hello"],"dry_run":true}`)
	if code != 200 || data["model"] != "av-route" || data["credits"] != 0. {
		t.Fatalf("quote: %d %v", code, data)
	}
	for _, body := range []string{
		`{"video_url":"/storage/films/take.mp4","lines":["Hello"],"dry_run":false}`,
		`{"video_url":"/storage/films/take.mp4","lines":["Hello"],"dry_run":false,"max_credits":0,"model":"other-route"}`,
	} {
		if code, _, message := postSpeechCheck(t, app, body); code != 409 || message != "积分估算已更新，请重新确认" {
			t.Fatalf("stale quote: %d %q", code, message)
		}
	}
	for _, body := range []string{
		`{"video_url":"","lines":["Hello"],"dry_run":true}`,
		`{"video_url":"/storage/films/take.mp4","lines":[],"dry_run":true}`,
		`{"video_url":"/storage/films/take.mp4","lines":["Hello"],"transcript_only":true,"dry_run":true}`,
		`{"video_url":"/storage/films/take.mp4","lines":["  "],"dry_run":true}`,
		`{"video_url":"/storage/films/take.mp4","lines":["` + strings.Repeat("长", speechReviewMaxRunes+1) + `"],"dry_run":true}`,
	} {
		if code, _, message := postSpeechCheck(t, app, body); code != 400 || message != "请先填写需要核对的口播台词" {
			t.Fatalf("invalid request accepted: %d %q", code, message)
		}
	}
	if calls.Load() != 0 {
		t.Fatal("quotes must not call the model")
	}
}

func synthesizeFilm(t *testing.T, dir string, audio bool) string {
	t.Helper()
	if !videoanalysis.Available() {
		t.Skip("ffmpeg needed")
	}
	path := filepath.Join(dir, "films", "take.mp4")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	args := []string{"-v", "error", "-f", "lavfi", "-i", "testsrc2=s=160x284:d=2:r=24"}
	if audio {
		args = append(args, "-f", "lavfi", "-i", "sine=duration=2", "-c:a", "aac")
	}
	args = append(args, "-c:v", "libx264", "-pix_fmt", "yuv420p", path)
	if out, err := exec.Command("ffmpeg", args...).CombinedOutput(); err != nil {
		t.Fatalf("synthesize film: %v %s", err, out)
	}
	return "/storage/films/take.mp4"
}

func TestSpeechCheckSilentFilmIsFree(t *testing.T) {
	var calls atomic.Int32
	app, dir := speechCheckApp(t, `{"words":[]}`, &calls)
	url := synthesizeFilm(t, dir, false)
	code, data, message := postSpeechCheck(t, app, `{"video_url":"`+url+`","lines":["Buy now","  "],"dry_run":false,"max_credits":0,"model":"av-route"}`)
	if code != 200 || data["silent"] != true || data["credits"] != 0. || calls.Load() != 0 {
		t.Fatalf("silent film: %d %q %v (calls %d)", code, message, data, calls.Load())
	}
	encoded, _ := json.Marshal(data)
	for _, want := range []string{`"words":[]`, `"spans":[]`, `"lines":[null,null]`, `"missing":["buy","now"]`, `"share":0`} {
		if !bytes.Contains(encoded, []byte(want)) {
			t.Errorf("silent result lacks %s: %s", want, encoded)
		}
	}
}

func TestSpeechCheckTranscribesAndCompares(t *testing.T) {
	var calls atomic.Int32
	reply := "```json\n" + `{"words":[{"text":"Buy","start":0.1,"end":0.3},{"text":"now","start":0.35,"end":0.6},{"text":"now","start":0.62,"end":0.8},{"text":"today","start":1.4,"end":1.7}]}` + "\n```"
	app, dir := speechCheckApp(t, reply, &calls)
	url := synthesizeFilm(t, dir, true)
	code, data, message := postSpeechCheck(t, app, `{"video_url":"`+url+`","lines":["Buy now!","Today only"],"dry_run":false,"max_credits":0,"model":"av-route","language":"en"}`)
	if code != 200 || calls.Load() != 1 {
		t.Fatalf("speech check: %d %q", code, message)
	}
	encoded, _ := json.Marshal(data)
	for _, want := range []string{`"repeated":["now"]`, `"missing":["only"]`, `"lines":[{"at":0.1,"to":0.6},{"at":1.4,"to":1.7}]`, `"matched":3`, `"share":0.75`,
		`"spans":[[0.1,0.8],[1.4,1.7]]`, `"model":"av-route"`, `"credits":0`} {
		if !bytes.Contains(encoded, []byte(want)) {
			t.Errorf("result lacks %s: %s", want, encoded)
		}
	}

	code, data, _ = postSpeechCheck(t, app, `{"video_url":"`+url+`","lines":[],"transcript_only":true,"dry_run":false,"max_credits":0}`)
	encoded, _ = json.Marshal(data["match"])
	want := `{"extra":[],"heard":4,"matched":0,"missing":[],"script":0,"share":0}`
	if lines, ok := data["lines"].([]any); code != 200 || string(encoded) != want || !ok || len(lines) != 0 {
		t.Fatalf("transcript only: %d %s %v", code, encoded, data["lines"])
	}
}

func TestSpeechCheckRejectsUnusableTranscript(t *testing.T) {
	var calls atomic.Int32
	app, dir := speechCheckApp(t, `{"words":[{"text":"late","start":5,"end":6}]}`, &calls)
	url := synthesizeFilm(t, dir, true)
	code, _, message := postSpeechCheck(t, app, `{"video_url":"`+url+`","lines":["Hello"],"dry_run":false,"max_credits":0}`)
	if code != 502 || message != "无法核对口播内容，请稍后重试" {
		t.Fatalf("unusable transcript: %d %q", code, message)
	}
}

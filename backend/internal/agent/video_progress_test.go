package agent

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"creator-backend/internal/rustai"
)

func TestVideoSpokenDraftBoundary(t *testing.T) {
	for _, tc := range []struct {
		raw, want string
		complete  bool
	}{
		{`{"script":"Try it`, "Try it", false},
		{`{"script":"Try \"it\"!", "video_prompt":"private`, `Try "it"!`, true},
		{`{"script":"abc\uD83D`, "", false},
		{`{"script":"abc\uD83D\uDC4D`, "abc👍", false},
		{`{"shot":{"script":"hidden"},"script":"你好\n新一轮`, "你好\n新一轮", false},
		{`{"shot":{"script":"hidden"},"video_prompt":"hidden"}`, "", false},
		{`{"video_prompt":"embedded \"script\": \"hidden\""}`, "", false},
		{`{"script":{"script":"hidden"}}`, "", false},
		{`<think>{"script":"hidden"}</think>`, "", false},
		{"```json\n" + `{"script":"Yes"}`, "Yes", true},
	} {
		if got, complete := spokenDraft(tc.raw); got != tc.want || complete != tc.complete {
			t.Errorf("input %q got %q, %t", tc.raw, got, complete)
		}
	}
}

func TestVideoScriptStreamFiltersProviderDataAndKeepsCost(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req rustai.ChatRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || !req.Stream {
			t.Errorf("expected streaming request, err=%v", err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		for _, chunk := range []string{
			`{"hook":"hidden","shots":[{"script":"hidden"}],`,
			`"script":"Hello`,
			` again"`,
			`,"video_prompt":"hidden"}`,
		} {
			b, _ := json.Marshal(chunk)
			fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"hidden\",\"content\":%s}}]}\n\n", b)
			w.(http.Flusher).Flush()
		}
		fmt.Fprint(w, "data: {\"cost_usd\":0.03}\n\ndata: [DONE]\n\n")
	}))
	defer srv.Close()
	e := &Engine{RustAI: rustai.NewClient(srv.URL, "test")}
	var drafts []string
	out, usd, err := e.visionJSONWithScript(t.Context(), "test", "vision-test", "private", nil, func(p VideoProgress) {
		drafts = append(drafts, p.DraftScript)
		if strings.Contains(p.Text, "hidden") {
			t.Error("leaked hidden fields")
		}
	})
	if err != nil || out["script"] != "Hello again" || usd != .03 || !slices.Equal(drafts, []string{"Hello", "Hello again"}) {
		t.Fatalf("drafts=%q final=%v cost=%v err=%v", drafts, out, usd, err)
	}
}

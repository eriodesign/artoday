package agent

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"creator-backend/internal/config"
	"creator-backend/internal/rustai"
)

func TestDramaUsesScriptStyleAndPreservesDialogue(t *testing.T) {
	const premise = "Write exactly 2 shots. Premise: La dernière navette"
	const script = "Un bus vide s’arrête. |\nLéa s’approche. | Léa : Il y a quelqu’un ?"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req rustai.ChatRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Error(err)
			return
		}
		if len(req.Messages) != 2 || req.Messages[0].Role != "system" ||
			!strings.Contains(mustJSON(req.Messages[0].Content), "action | speaker") ||
			req.Messages[1].Content != premise {
			t.Errorf("unexpected script request: %+v", req.Messages)
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{
			"message": map[string]string{"role": "assistant", "content": script},
		}}})
	}))
	defer server.Close()
	e := &Engine{Cfg: &config.Config{}, RustAI: rustai.NewClient(server.URL, "test")}
	stream := NewSinkStream(func(ev map[string]any) {})
	result, err := e.toolGenerateText(context.Background(), stream, &StreamRequest{Surface: "board"}, "test", "script", map[string]any{
		"style": "drama", "instruction": premise,
	})
	if err != nil || result["kind"] != "text" || result["style"] != "drama" || result["text"] != script {
		t.Fatalf("script result = %v, error = %v", result, err)
	}
}

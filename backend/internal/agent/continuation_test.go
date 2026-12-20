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

func TestBoardNativeContinuation(t *testing.T) {
	var requests []rustai.ChatRequest
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req rustai.ChatRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Error(err)
			return
		}
		requests = append(requests, req)
		msg := map[string]any{"role": "assistant", "content": "完成"}
		switch len(requests) {
		case 1, 3:
			id, args := "first", `{"instruction":"撰写"}`
			if len(requests) == 3 {
				id, args = "second", `{"instruction":"翻译","source_text":"生成文本1"}`
				last := req.Messages[len(req.Messages)-1]
				if last.Role != "tool" || last.ToolCallID != "first" || !strings.Contains(mustJSON(last.Content), "实际文案") {
					t.Errorf("missing native result: %+v", last)
				}
			}
			msg["content"] = ""
			msg["tool_calls"] = []rustai.ToolCall{{ID: id, Type: "function", Function: rustai.ToolCallFunction{Name: "generate_text", Arguments: args}}}
		case 2:
			msg["content"] = "实际文案"
		case 4:
			if !strings.Contains(mustJSON(req.Messages), "实际文案") {
				t.Error("missing previous text")
			}
			msg["content"] = "translated"
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"message": msg}}})
	}))
	defer srv.Close()
	e := &Engine{Cfg: &config.Config{}, RustAI: rustai.NewClient(srv.URL, "test")}
	ctx := context.Background()
	var next *DirectToolRequest
	var done int
	stream := NewSinkStream(func(ev map[string]any) {
		switch ev["type"] {
		case "CONFIRMATION_REQUIRED":
			next = &DirectToolRequest{ProjectID: 7, Continuation: ev["continuation"].(string), ToolName: "generate_text", Args: ev["args"].(map[string]any)}
		case "TOOL_CALL_RESULT":
			if ev["error"] != "" {
				t.Errorf("result: %v", ev)
			}
			done++
		case "RUN_ERROR":
			t.Errorf("unexpected error %v", ev)
		}
	})
	defer stream.Close()
	e.planBoard(ctx, stream, 1, "test", &StreamRequest{ProjectID: 7, Surface: "board", ControlMode: "confirm"}, "test", []rustai.ChatMessage{{Role: "user", Content: "生成并翻译"}}, &outputRegistry{}, 1)
	for i := 0; i < 2; i++ {
		current := next
		if current == nil || done != i {
			t.Fatalf("approval %d, completed %d", i, done)
		}
		if e.approvals.take(current.Continuation, 2, current) != nil {
			t.Fatal("wrong owner")
		}
		next = nil
		e.resumeBoard(ctx, stream, 1, "test", current)
		if e.approvals.take(current.Continuation, 1, current) != nil {
			t.Fatal("reused approval")
		}
	}
	if next != nil || done != 2 || len(requests) != 5 {
		t.Fatalf("finished %d, requests %d", done, len(requests))
	}
}

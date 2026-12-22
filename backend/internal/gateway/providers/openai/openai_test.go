package openai

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"creator-backend/internal/gateway/catalog"
	"creator-backend/internal/gateway/providers/upstream"
	"creator-backend/internal/gateway/wire"
)

func fake(t *testing.T, h http.HandlerFunc) *Provider {
	t.Helper()
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	return NewCompatible("sk-test", srv.URL+"/v1", true)
}

func chatRequest(t *testing.T, body string) *wire.ChatRequest {
	t.Helper()
	req, err := wire.DecodeChat([]byte(body))
	if err != nil {
		t.Fatal(err)
	}
	return req
}

func TestChatForwardsAndAdaptsReasoningModels(t *testing.T) {
	var got map[string]any
	p := fake(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/chat/completions" || r.Header.Get("Authorization") != "Bearer sk-test" {
			t.Errorf("request %s %q", r.URL.Path, r.Header.Get("Authorization"))
		}
		_ = json.NewDecoder(r.Body).Decode(&got)
		_, _ = io.WriteString(w, `{"id":"x","choices":[{"message":{"role":"assistant","content":"hi"},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":5}}`)
	})
	m := catalog.Model{Code: "openai-chat", Upstream: "gpt-5-mini"}
	resp, err := p.Chat(context.Background(), m, chatRequest(t, `{"model":"openai-chat","temperature":0.2,"max_tokens":100,"messages":[{"role":"user","content":"hi"}],"tools":[{"type":"function","function":{"name":"f"}}]}`), nil)
	if err != nil {
		t.Fatal(err)
	}
	if got["model"] != "gpt-5-mini" || got["max_completion_tokens"] != float64(100) || got["max_tokens"] != nil || got["temperature"] != nil || got["tools"] == nil {
		t.Fatalf("upstream body: %v", got)
	}
	if resp.Raw == nil || resp.Usage.PromptTokens != 10 || resp.Usage.CompletionTokens != 5 {
		t.Fatalf("response: %+v", resp)
	}
}

func TestChatStream(t *testing.T) {
	var got map[string]any
	p := fake(t, func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&got)
		w.Header().Set("Content-Type", "text/event-stream")
		for _, line := range []string{
			`{"choices":[{"index":0,"delta":{"role":"assistant","content":"Hel"}}]}`,
			`{"choices":[{"index":0,"delta":{"content":"lo"}}]}`,
			`{"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"f","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}`,
			`{"choices":[],"usage":{"prompt_tokens":7,"completion_tokens":3,"cost":0.0012}}`,
		} {
			_, _ = io.WriteString(w, "data: "+line+"\n\n")
		}
		_, _ = io.WriteString(w, "data: [DONE]\n\n")
	})
	var chunks []map[string]any
	resp, err := p.Chat(context.Background(), catalog.Model{Code: "c", Upstream: "anthropic/claude-sonnet"}, chatRequest(t, `{"model":"c","temperature":0.5,"messages":[{"role":"user","content":"hi"}]}`), func(c map[string]any) error {
		chunks = append(chunks, c)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if got["stream"] != true || got["stream_options"] == nil || got["temperature"] != 0.5 {
		t.Fatalf("upstream body: %v", got)
	}
	if !resp.Streamed || len(chunks) != 3 || resp.Usage.PromptTokens != 7 || resp.Usage.CostUSD != 0.0012 {
		t.Fatalf("streamed %v, %d chunks, usage %+v", resp.Streamed, len(chunks), resp.Usage)
	}
}

func TestImageGenerateAndEdit(t *testing.T) {
	png := []byte("\x89PNG fake")
	var genBody map[string]any
	var editFields map[string]string
	var editFiles int
	p := fake(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/images/generations":
			_ = json.NewDecoder(r.Body).Decode(&genBody)
		case "/v1/images/edits":
			if err := r.ParseMultipartForm(1 << 20); err != nil {
				t.Error(err)
			}
			editFields = map[string]string{}
			for k, v := range r.MultipartForm.Value {
				editFields[k] = v[0]
			}
			editFiles = len(r.MultipartForm.File["image[]"])
		}
		_, _ = io.WriteString(w, `{"data":[{"b64_json":"`+upstream.DataURL(png, "image/png")[len("data:image/png;base64,"):]+`"}]}`)
	})
	m := catalog.Model{Code: "openai-image", Upstream: "gpt-image-1", Modality: "image", MaxRefs: 10,
		Options: map[string]any{"quality": map[string]any{"2k": "high", "default": "medium"}, "input_fidelity": "high"}}
	_, res, err := p.Submit(context.Background(), m, &wire.MediaRequest{Kind: "image", Prompt: "p", AspectRatio: "3:4", Resolution: "2k"})
	if err != nil {
		t.Fatal(err)
	}
	if genBody["size"] != "1024x1536" || genBody["quality"] != "high" || genBody["model"] != "gpt-image-1" || string(res.Assets[0].Data) != string(png) {
		t.Fatalf("generate: %v / %+v", genBody, res)
	}
	ref := upstream.DataURL(png, "image/png")
	_, res, err = p.Submit(context.Background(), m, &wire.MediaRequest{Kind: "image", Prompt: "edit", AspectRatio: "16:9", ReferenceImages: []string{ref, ref}})
	if err != nil {
		t.Fatal(err)
	}
	if editFiles != 2 || editFields["size"] != "1536x1024" || editFields["quality"] != "medium" || editFields["input_fidelity"] != "high" || len(res.Assets) != 1 {
		t.Fatalf("edit: %v files=%d", editFields, editFiles)
	}
}

func TestErrors(t *testing.T) {
	p := fake(t, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
		_, _ = io.WriteString(w, `{"error":{"message":"Your request was rejected by the safety system.","code":"moderation_blocked"}}`)
	})
	_, _, err := p.Submit(context.Background(), catalog.Model{Code: "i"}, &wire.MediaRequest{Kind: "image", Prompt: "x"})
	var we *wire.Error
	if !errors.As(err, &we) || we.Code != "content_policy_violation" {
		t.Fatalf("got %v", err)
	}
	if _, _, err := p.Submit(context.Background(), catalog.Model{}, &wire.MediaRequest{Kind: "video"}); !strings.Contains(err.Error(), "unsupported") {
		t.Fatalf("video: %v", err)
	}
}

func TestChatReplaysJSONWhenEndpointIgnoresStream(t *testing.T) {
	for _, tc := range []struct {
		finish string
		want   string
	}{
		{"stop", "stop"}, {"length", "length"}, {"", "incomplete"},
	} {
		t.Run(tc.want, func(t *testing.T) {
			p := fake(t, func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json; charset=utf-8")
				_, _ = io.WriteString(w, `{"choices":[{"message":{"content":[{"type":"text","text":"manuscript"}],"reasoning_content":"notes"},"finish_reason":"`+tc.finish+`"}],"usage":{"completion_tokens":9}}`)
			})
			req := chatRequest(t, `{"model":"c","stream":true,"messages":[{"role":"user","content":"plan"}]}`)
			resp, err := p.Chat(context.Background(), catalog.Model{Code: "c", Upstream: "demo"}, req, func(map[string]any) error {
				t.Fatal("unexpected double delivery")
				return nil
			})
			if err != nil || resp.Streamed || resp.Content != "manuscript" || resp.FinishReason != tc.want || resp.Reasoning != "notes" || resp.Usage.CompletionTokens != 9 {
				t.Fatalf("replay = %+v, error = %v", resp, err)
			}
		})
	}
}

func TestReplayToolCallsAndInvalidReplies(t *testing.T) {
	out, err := decodeReplay([]byte(`{"choices":[{"message":{"tool_calls":[{"id":"one","function":{"name":"f","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}`))
	if err != nil || len(out.ToolCalls) != 1 || out.ToolCalls[0].Function.Name != "f" {
		t.Fatalf("tool replay: %+v, %v", out, err)
	}
	for _, body := range []string{`{}`, `{"choices":[{}]}`, `{"choices":[{"message":{},"finish_reason":"content_filter"}]}`} {
		if _, err := decodeReplay([]byte(body)); err == nil {
			t.Fatalf("accepted invalid completion: %s", body)
		}
	}
}

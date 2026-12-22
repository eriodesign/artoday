package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"creator-backend/internal/config"
	"creator-backend/internal/rustai"
	"creator-backend/internal/storage"
)

// Exercise the serialized request and SSE reader. In particular a syntactically
// complete last screen is not proof the model finished writing its contents.
func TestDetailManuscriptCompletion(t *testing.T) {
	var b strings.Builder
	for i := 1; i <= 14; i++ {
		fmt.Fprintf(&b, "【第 %d 屏 · 取景】\n文案层：%s\n字体层：宋体\n场景层：场景 %d\n内容层：视角 %d\n", i, strings.Repeat("光与影。", 60), i, i)
	}
	plan := b.String()
	for _, tc := range []struct {
		stage, finish, text, want string
	}{
		{"detail_research", "stop", "商品分析", ""},
		{"detail_direction", "stop", "整页方向", ""},
		{"review", "stop", plan, ""},
		{"image", "stop", plan, ""},
		{"image", "length", plan, "输出上限"},
		{"review", "max_tokens", plan, "输出上限"},
		{"image", "content_filter", "", "审核未通过"},
		{"image", "stop", " \n ", "未返回正文"},
		{"image", "", plan, "未返回完整内容"},
		{"image", "stop", plan[:strings.Index(plan, "【第 14 屏")], "14 屏"},
		{"", "stop", "普通识图", ""},
	} {
		t.Run(tc.stage+"-"+tc.finish+"-"+tc.want, func(t *testing.T) {
			var requests atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/v1/chat/completions" {
					t.Errorf("unexpected request %s", r.URL.Path)
					http.NotFound(w, r)
					return
				}
				requests.Add(1)
				var request rustai.ChatRequest
				if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
					t.Error(err)
					return
				}
				if tc.stage == "" {
					if request.MaxTokens != nil || request.Stream {
						t.Error("changed unrelated vision request")
					}
					w.Header().Set("Content-Type", "application/json")
					fmt.Fprintf(w, "{\"choices\":[{\"message\":{\"content\":%q},\"finish_reason\":\"stop\"}]}", tc.text)
					return
				}
				if !request.Stream || request.MaxTokens == nil || *request.MaxTokens < 8192 {
					t.Errorf("long-form request missing completion allowance")
				}
				w.Header().Set("Content-Type", "text/event-stream")
				fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":%q}}]}\n\n", tc.text)
				fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{},\"finish_reason\":%q}]}\n\ndata: [DONE]\n\n", tc.finish)
			}))
			defer server.Close()
			eng := &Engine{Storage: storage.New(t.TempDir(), 0), Cfg: &config.Config{}, RustAI: rustai.NewClient(server.URL, "test")}
			args := map[string]any{"task": "custom", "image": "https://example.org/photo.jpg", "question": "Prepare the manuscript"}
			if tc.stage != "" {
				args["market_app"] = "product_detail"
				args["market_refs"] = []any{"primary"}
				args["market_stage"] = tc.stage
				args["screen_count"] = 14.0
				args["detail_review"] = tc.stage == "image" || tc.stage == "review"
			}
			stream := NewSinkStream(func(map[string]any) {})
			defer stream.Close()
			got, err := eng.toolAnalyzeImage(context.Background(), stream, &StreamRequest{Surface: "board"}, "test", "call", args)
			if requests.Load() != 1 {
				t.Errorf("sent %d requests, err=%v", requests.Load(), err)
			}
			if tc.want != "" {
				if got != nil || err == nil || !strings.Contains(err.Error(), tc.want) {
					t.Fatalf("unexpected completion, wanted %q, got %v", tc.want, err)
				}
			} else if err != nil || got["text"] != tc.text {
				t.Fatalf("lost completion: %v", err)
			}
		})
	}
}

package rustai

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestSeedanceRefundRetry(t *testing.T) {
	const rejected = `{"job_id":"1","status":"failed","model":"seedance-2.0-mini","cost_usd":"0.00","error":{"code":"ai_provider_error","retry_once":true}}`
	for _, tc := range []struct {
		name, first         string
		twice, stop, wantOK bool
		posts               int32
	}{
		{"recovered", rejected, false, false, true, 2},
		{"bounded", rejected, true, false, false, 2},
		{"user stop", rejected, false, true, false, 1},
		{"no hint", strings.Replace(rejected, "true", "false", 1), false, false, false, 1},
		{"billed", strings.Replace(rejected, "0.00", "0.15", 1), false, false, false, 1},
		{"moderation", strings.Replace(rejected, "ai_provider_error", "content_policy_violation", 1), false, false, false, 1},
		{"cancelled", strings.Replace(rejected, "failed", "cancelled", 1), false, false, false, 1},
		{"other job", strings.Replace(rejected, `"1"`, `"8"`, 1), false, false, false, 1},
		{"other model", strings.Replace(rejected, "seedance-2.0-mini", "demo", 1), false, false, false, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			var calls atomic.Int32
			var first atomic.Value
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/v1/videos/generations":
					body, _ := io.ReadAll(r.Body)
					n := calls.Add(1)
					if n == 1 {
						first.Store(string(body))
					} else if first.Load() != string(body) {
						t.Error("retry changed video input")
					}
					fmt.Fprintf(w, `{"job_id":"%d"}`, n)
				case "/v1/jobs/1":
					fmt.Fprint(w, tc.first)
				case "/v1/jobs/2":
					if tc.twice {
						fmt.Fprint(w, strings.Replace(rejected, `"1"`, `"2"`, 1))
						return
					}
					fmt.Fprint(w, `{"status":"succeeded","result_media_url":"https://example.test/result.mp4"}`)
				default:
					http.NotFound(w, r)
				}
			}))
			defer srv.Close()
			c := NewClientWithMediaLimit(srv.URL, "test", 1)
			c.pollInterval = time.Millisecond
			parent, cancel := context.WithTimeout(context.Background(), 6*time.Second)
			defer cancel()
			ctx, stop, release := WithJobStop(parent)
			defer release()
			got, err := c.GenerateVideo(ctx, "", VideoRequest{Model: "seedance-2.0-mini", Duration: 5, Resolution: "480p", AspectRatio: "16:9", SourceImageURL: "https://example.test/start.jpg", ReferenceImages: []string{"https://example.test/ref.jpg"}}, func(s string) {
				if tc.stop && strings.Contains(s, "退款") {
					stop()
				}
			})
			if (err == nil) != tc.wantOK || calls.Load() != tc.posts || tc.wantOK && (got == nil || got.JobID != "2") {
				t.Fatalf("result=%v err=%v posts=%d", got, err, calls.Load())
			}
		})
	}
}

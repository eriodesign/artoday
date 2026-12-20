package rustai

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestPollJobWaitsForTerminalStatusAcrossRequeues(t *testing.T) {
	states := []map[string]any{
		{"status": "running", "stage": "polling", "progress": 35},
		{"status": "running", "stage": "polling", "progress": 67},
		{"status": "queued", "stage": "queued", "progress": 10},
		{"status": "running", "stage": "polling", "progress": 66},
		{"status": "queued", "stage": "queued", "progress": 10},
		{"status": "succeeded", "result_media_url": "https://example.org/finished.png"},
	}
	var idx int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		i := int(atomic.AddInt32(&idx, 1)) - 1
		if i >= len(states) {
			i = len(states) - 1
		}
		_ = json.NewEncoder(w).Encode(states[i])
	}))
	defer srv.Close()

	c := NewClient(srv.URL, "k")
	c.pollInterval = 5 * time.Millisecond
	var msgs []string
	result, err := c.PollJob(context.Background(), "k", "job1", 5*time.Second, func(s string) {
		msgs = append(msgs, s)
	})
	if err != nil || result["status"] != "succeeded" {
		t.Fatalf("still-billable job was abandoned: result=%v err=%v", result, err)
	}
	if len(msgs) < 3 {
		t.Fatalf("expected progress messages, got %v", msgs)
	}
	if msgs[0] != "渲染中 35%" {
		t.Fatalf("expected deduplicated stage text '渲染中 35%%', got %q", msgs[0])
	}
	if !strings.HasPrefix(msgs[2], "排队中 10%") || !strings.Contains(msgs[2], "上游重试中") {
		t.Fatalf("expected clear retry hint on first requeue, got %q", msgs[2])
	}
}

func TestAsyncMediaKeepsOriginalJob(t *testing.T) {
	for _, kind := range []string{"image", "video"} {
		t.Run(kind, func(t *testing.T) {
			var posts, reads atomic.Int32
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Authorization") != "Bearer platform" {
					t.Error("missing key")
				}
				switch r.Method {
				case "POST":
					var in map[string]any
					if r.URL.Path != "/v1/"+kind+"s/generations" || json.NewDecoder(r.Body).Decode(&in) != nil || in["async"] != true {
						t.Error("expected async", r.URL.Path, in)
					}
					posts.Add(1)
					w.WriteHeader(202)
					w.Write([]byte(`{"id":"job_4201","job_id":"4201","status":"queued","cost_usd":"0.50"}`))
				case "GET":
					if r.URL.Path != "/v1/jobs/4201" {
						t.Error("wrong path")
					}
					switch reads.Add(1) {
					case 1:
						w.WriteHeader(429)
					case 2:
						w.WriteHeader(502)
					case 3:
						w.Write([]byte("{"))
					case 4:
						w.Write([]byte(`{"status":"running","progress":65}`))
					default:
						w.Write([]byte(`{"status":"succeeded","result_media_url":"https://example.org/result","cost_usd":"0.012"}`))
					}
				default:
					t.Error("unexpected cancellation")
				}
			}))
			defer srv.Close()
			c := NewClient(srv.URL, "platform")
			c.pollInterval = time.Millisecond
			c.MediaJobWait = time.Second
			var id string
			ctx := WithJobObserver(context.Background(), func(job string) { id = job })
			var cost float64
			if kind == "image" {
				got, err := c.GenerateImage(ctx, "", ImageRequest{Model: "demo"}, nil)
				if err != nil || len(got.URLs) != 1 {
					t.Fatal(got, err)
				}
				cost = got.CostUSD
			} else {
				got, err := c.GenerateVideo(ctx, "", VideoRequest{Model: "demo"}, nil)
				if err != nil || got.URL == "" {
					t.Fatal(got, err)
				}
				cost = got.CostUSD
			}
			if id != "4201" || cost != 0.012 || posts.Load() != 1 || reads.Load() != 5 {
				t.Fatalf("id=%s cost=%v posts=%d reads=%d", id, cost, posts.Load(), reads.Load())
			}
		})
	}
}

func TestOnlyUserCanWithdrawUnstartedJobs(t *testing.T) {
	for _, tc := range []struct {
		mode    string
		deleted int32
		success bool
	}{
		{"disconnect", 0, false}, {"timeout", 0, false}, {"withdrawn", 1, false}, {"in_flight", 1, true}, {"uncertain", 1, true},
	} {
		t.Run(tc.mode, func(t *testing.T) {
			var deleted, submitted atomic.Int32
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.Method {
				case "POST":
					submitted.Add(1)
					w.WriteHeader(202)
					w.Write([]byte(`{"job_id":"201","status":"queued"}`))
				case "DELETE":
					deleted.Add(1)
					switch tc.mode {
					case "in_flight":
						w.WriteHeader(409)
					case "uncertain":
						w.WriteHeader(503)
					default:
						w.Write([]byte(`{"status":"cancelled"}`))
					}
				case "GET":
					if tc.mode == "timeout" {
						<-r.Context().Done()
						return
					}
					w.Write([]byte(`{"status":"succeeded","result_media_url":"https://example.org/ok.png","cost_usd":"0.12"}`))
				}
			}))
			defer srv.Close()
			client := NewClient(srv.URL, "test")
			client.pollInterval = time.Millisecond
			client.MediaJobWait = 200 * time.Millisecond
			parent, disconnect := context.WithCancel(context.Background())
			defer disconnect()
			ctx, stop, release := WithJobStop(parent)
			defer release()
			ctx = WithJobObserver(ctx, func(string) {
				switch tc.mode {
				case "disconnect":
					disconnect()
				case "timeout":
				default:
					stop()
					stop()
				}
			})
			res, err := client.GenerateImage(ctx, "", ImageRequest{Model: "test"}, nil)
			if (err == nil) != tc.success || deleted.Load() != tc.deleted || submitted.Load() != 1 || Retryable(err) {
				t.Fatal(tc.mode, deleted.Load(), submitted.Load(), err)
			}
			if tc.success && res.CostUSD != 0.12 {
				t.Fatal("lost settlement", res)
			}
			if tc.mode == "withdrawn" && FriendlyError(err, "") != "任务已停止" {
				t.Fatal(err)
			}
		})
	}
}

func TestJobFailureIsSpecificAndPrivate(t *testing.T) {
	for code, hint := range map[string]string{"ai_timeout": "生成超时", "lease_exhausted": "执行中断", "client_disconnected": "连接提前中断", "user_cancelled": "任务已停止", "ai_media_upload_error": "保存失败", "submission_unknown": "确认任务是否已提交"} {
		err := &GatewayError{Code: code, Status: 502, Message: "argolink seedance.nz https://private.example"}
		msg := FriendlyError(err, "")
		if Retryable(err) || !strings.Contains(msg, hint) || strings.Contains(msg, "argolink") || strings.Contains(msg, ".nz") || strings.Contains(msg, "private") {
			t.Fatal(code, msg)
		}
	}
}

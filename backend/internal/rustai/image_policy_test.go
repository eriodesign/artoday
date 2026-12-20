package rustai

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const (
	primaryRoute = "argolink-image-gpt26-sunburst"
	backupRoute  = "argolink-image-nano-banana-3"
	imageCatalog = `{"data":[
 {"modality":"image","id":"gpt-image-2.6-sunburst","code":"openai-image","is_default":true,"pricing":{"per_image_tiers_usd":{"2k":0.12}}},
 {"modality":"image","id":"gpt-image-2.6-sunburst","code":"argolink-image-gpt26-sunburst","capabilities":{"max_reference_images":16},"pricing":{"per_image_tiers_usd":{"2k":"0.015","4k":0.015}}},
 {"modality":"image","id":"nano-banana-3","code":"argolink-image-nano-banana-3","capabilities":{"max_reference_images":14},"pricing":{"per_image_tiers_usd":{"2k":0.02,"4k":0.025}}}
 ]}`
	noOutput = `{"job_id":"1","modality":"image","model":"gpt-image-2.6-sunburst","status":"failed","cost_usd":"0.00","output":null,"error":{"code":"ai_image_no_output","fallback_allowed":true}}`
)

func TestDefaultImageRecovery(t *testing.T) {
	for _, tc := range []struct {
		name, first string
		edit        func(*ImageRequest)
		posts       int32
		success     bool
	}{
		{"recovered", noOutput, nil, 2, true},
		{"unavailable", strings.Replace(noOutput, "ai_image_no_output", "ai_image_unavailable", 1), nil, 2, true},
		{"rate limited", strings.Replace(noOutput, "ai_image_no_output", "ai_provider_rate_limited", 1), nil, 2, true},
		{"4k", noOutput, func(q *ImageRequest) { q.Resolution = "4K" }, 2, true},
		{"text only", noOutput, func(q *ImageRequest) { q.ImageURL = ""; q.Model = "" }, 2, true},
		{"main success", `{"job_id":"1","model":"gpt-image-2.6-sunburst","status":"succeeded","cost_usd":"0.015","result_media_url":"https://example.test/a.png"}`, nil, 1, true},
		{"second failed", noOutput, nil, 2, false},
		{"stop", noOutput, nil, 1, false},
		{"bm blocked", noOutput, nil, 1, false},
		{"unknown refs", noOutput, nil, 1, false},
		{"disabled", noOutput, nil, 1, false},
		{"pinned", noOutput, func(q *ImageRequest) { q.Model = primaryRoute }, 1, false},
		{"pinned by id", noOutput, func(q *ImageRequest) { q.Model = "gpt-image-2.6-sunburst" }, 1, false},
		{"tool", noOutput, func(q *ImageRequest) { q.EditOperation = "upscale" }, 1, false},
		{"mask", noOutput, func(q *ImageRequest) { q.MaskURL = "https://example.test/mask.png" }, 1, false},
		{"cap", noOutput, func(q *ImageRequest) { q.MaxCostMicro = 15000 }, 1, false},
		{"15 refs", noOutput, func(q *ImageRequest) { q.ReferenceImages = make([]string, 15) }, 1, false},
		{"missing refund", strings.Replace(noOutput, "true", "false", 1), nil, 1, false},
		{"billed", strings.Replace(noOutput, "0.00", "0.015", 1), nil, 1, false},
		{"unknown cost", strings.Replace(noOutput, "cost_usd", "missing", 1), nil, 1, false},
		{"wrong job", strings.Replace(noOutput, `"1"`, `"2"`, 1), nil, 1, false},
		{"wrong model", strings.Replace(noOutput, "gpt-image-2.6-sunburst", "anything", 1), nil, 1, false},
		{"wrong type", strings.Replace(noOutput, `"image"`, `"video"`, 1), nil, 1, false},
		{"moderation", strings.Replace(noOutput, "ai_image_no_output", "content_policy_violation", 1), nil, 1, false},
		{"moderation wrapper", strings.Replace(noOutput, `"error":{`, `"error":{"message":"Prompt or image unsafe",`, 1), nil, 1, false},
		{"cancel", strings.Replace(noOutput, "failed", "cancelled", 1), nil, 1, false},
		{"timeout", strings.Replace(noOutput, "ai_image_no_output", "ai_timeout", 1), nil, 1, false},
		{"transport", strings.Replace(noOutput, "ai_image_no_output", "client_disconnected", 1), nil, 1, false},
		{"ambiguous", strings.Replace(noOutput, "ai_image_no_output", "ai_provider_error", 1), nil, 1, false},
		{"has output", strings.Replace(noOutput, "null", `{"url":"https://example.test/a.png"}`, 1), nil, 1, false},
		{"unconfirmed submit", noOutput, nil, 1, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			var calls atomic.Int32
			var first atomic.Value
			req := ImageRequest{Model: "image/default", Resolution: "2K", AspectRatio: "3:4", Prompt: "edit", NegativePrompt: "logos", ImageURL: "https://example.test/photo.jpg"}
			if tc.edit != nil {
				tc.edit(&req)
			}
			gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Authorization") != "Bearer bm-test" {
					t.Error("wrong account")
				}
				switch r.URL.Path {
				case "/v1/models":
					if tc.name == "unknown refs" {
						fmt.Fprint(w, strings.Replace(imageCatalog, "14}", "0}", 1))
						return
					}
					fmt.Fprint(w, imageCatalog)
				case "/v1/images/generations":
					n := calls.Add(1)
					var sent ImageRequest
					if err := json.NewDecoder(r.Body).Decode(&sent); err != nil {
						t.Error(err)
					}
					if !sent.Async {
						t.Error("missing async")
					}
					if n == 1 {
						first.Store(sent)
						if autoImage(req.Model) && (sent.Model != primaryRoute || sent.MaxCostMicro != 15000) {
							t.Errorf("wrong primary %s / %d", sent.Model, sent.MaxCostMicro)
						}
						if tc.name == "unconfirmed submit" {
							w.WriteHeader(502)
							fmt.Fprint(w, tc.first)
							return
						}
					} else {
						original := first.Load().(ImageRequest)
						original.Model = backupRoute
						original.MaxCostMicro = 20000
						if req.Resolution == "4K" {
							original.MaxCostMicro = 25000
						}
						if !reflect.DeepEqual(sent, original) {
							t.Errorf("changed input or wrong backup: %+v", sent)
						}
					}
					w.WriteHeader(http.StatusAccepted)
					fmt.Fprintf(w, `{"job_id":"%d"}`, n)
				case "/v1/jobs/1":
					fmt.Fprint(w, tc.first)
				case "/v1/jobs/2":
					if tc.name == "second failed" {
						fmt.Fprint(w, strings.ReplaceAll(strings.Replace(noOutput, `"1"`, `"2"`, 1), "gpt-image-2.6-sunburst", "nano-banana-3"))
						return
					}
					cost := "0.020"
					if req.Resolution == "4K" {
						cost = "0.025"
					}
					fmt.Fprintf(w, `{"job_id":"2","status":"succeeded","model":"nano-banana-3","result_media_url":"https://example.test/b.jpg","cost_usd":"%s"}`, cost)
				default:
					t.Errorf("extra endpoint %s", r.URL.Path)
					http.NotFound(w, r)
				}
			}))
			defer gateway.Close()
			c := NewClientWithMediaLimit(gateway.URL, "", 1)
			c.ImagePrimary, c.ImageFallback = primaryRoute, backupRoute
			c.pollInterval = time.Millisecond
			if tc.name == "disabled" {
				c.ImageFallback = "off"
			}
			if tc.name == "bm blocked" {
				c.AllowModel = func(ctx context.Context, key, role, model string) error {
					if model == backupRoute {
						return fmt.Errorf("blocked")
					}
					return nil
				}
			}
			parent, cancel := context.WithTimeout(context.Background(), 4*time.Second)
			defer cancel()
			ctx, stop, release := WithJobStop(parent)
			defer release()
			var ids []string
			ctx = WithJobObserver(ctx, func(id string) { ids = append(ids, id) })
			result, err := c.GenerateImage(ctx, "bm-test", req, func(s string) {
				if strings.Contains(s, "Nano Banana 3") && tc.name == "stop" {
					stop()
				}
			})
			if calls.Load() != tc.posts || (err == nil) != tc.success {
				t.Fatalf("submits=%d err=%v", calls.Load(), err)
			}
			if tc.posts == 2 && !reflect.DeepEqual(ids, []string{"1", "2"}) {
				t.Fatalf("missing job ids %v", ids)
			}
			if tc.success {
				if result.BillableUSD() != .015 || len(result.URLs) != 1 {
					t.Fatalf("unexpected charge/result %+v", result)
				}
				if tc.posts == 2 && (result.Model != "nano-banana-3" || result.JobID != "2" || result.CostUSD < .02 || result.ConfirmedFree()) {
					t.Fatalf("wrong settlement %+v", result)
				}
			}
			if len(c.CachedModels()) > 0 {
				t.Fatal("private catalog leaked into global cache")
			}
		})
	}
}

func TestImagePolicyCatalog(t *testing.T) {
	c := NewClient("https://example.test", "")
	c.ImagePrimary, c.ImageFallback = primaryRoute, backupRoute
	list := []ModelInfo{
		{ID: "gpt-image-2.6-sunburst", Code: "openai-image", Modality: "image", PriceSource: "account", IsDefault: true},
		{ID: "nano-banana-3", Code: backupRoute, Modality: "image", PriceSource: "account"},
		{ID: "gpt-image-2.6-sunburst", Code: primaryRoute, Modality: "image", PriceSource: "account"},
	}
	c.setImageDefault(list)
	if list[0].IsDefault || list[1].IsDefault || !list[2].IsDefault {
		t.Fatal("default must match by route")
	}
	list[2].Deprecated = true
	c.setImageDefault(list)
	if list[0].IsDefault || !list[1].IsDefault || list[2].IsDefault {
		t.Fatal("wrong alternate when primary offline")
	}
	list[1].MediaTool = "upscale"
	c.setImageDefault(list)
	if list[0].IsDefault || list[1].IsDefault || list[2].IsDefault {
		t.Fatal("should fail closed")
	}
	list[0].Code = list[0].ID
	list[0].PriceSource = "public"
	c.setImageDefault(list)
	if !list[0].IsDefault {
		t.Fatal("missing public default")
	}
}

func TestImageBatchRetriesOnlyRefundedShot(t *testing.T) {
	var main, backup atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			fmt.Fprint(w, imageCatalog)
		case "/v1/images/generations":
			var req ImageRequest
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				t.Error(err)
			}
			if req.N != 1 {
				t.Error("each shot should be independent")
			}
			switch req.Model {
			case primaryRoute:
				n := main.Add(1)
				if n == 1 {
					fmt.Fprint(w, `{"job_id":"1"}`)
					return
				}
				fmt.Fprint(w, `{"model":"gpt-image-2.6-sunburst","cost_usd":"0.015","data":[{"url":"https://example.test/main.png"}]}`)
			case backupRoute:
				backup.Add(1)
				fmt.Fprint(w, `{"model":"nano-banana-3","cost_usd":"0.020","data":[{"url":"https://example.test/alternate.png"}]}`)
			default:
				t.Error("unexpected third model")
			}
		case "/v1/jobs/1":
			fmt.Fprint(w, noOutput)
		default:
			t.Errorf("unexpected %s", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	c := NewClientWithMediaLimit(server.URL, "", 1)
	c.ImagePrimary, c.ImageFallback = primaryRoute, backupRoute
	c.pollInterval = time.Millisecond
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	result, err := c.GenerateImage(ctx, "bm-test", ImageRequest{N: 2, Model: "auto", Prompt: "two photos", Resolution: "2k"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if main.Load() != 2 || backup.Load() != 1 || len(result.URLs) != 2 || result.CostUSD != .035 || result.BillableUSD() != .03 {
		t.Fatalf("main=%d backup=%d result=%+v", main.Load(), backup.Load(), result)
	}
	user, err := c.GenerateImage(ctx, "bm-test", ImageRequest{N: 1, Model: backupRoute, Prompt: "explicit", Resolution: "2K"}, nil)
	if err != nil || user.BillableUSD() != .02 || main.Load() != 2 || backup.Load() != 2 {
		t.Fatalf("explicit backup got discount: %+v, %v", user, err)
	}
}

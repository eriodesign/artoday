package rustai

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

// ErrUserStop is only attached to an explicit stop command, never to losing
// an SSE reader, leaving a project, or an individual request timing out.
var ErrUserStop = errors.New("用户主动停止")

type jobObserverKey struct{}
type stopControlKey struct{}
type stopControl struct {
	mu        sync.Mutex
	submitted bool
	stop      chan struct{}
}

// WithJobStop lets a canvas stop work that has not been submitted. Once a
// media POST starts, stop must go through the gateway so an already running
// job can still be saved and settled instead of being incorrectly refunded.
func WithJobStop(parent context.Context) (ctx context.Context, stop func(), release func()) {
	control := &stopControl{stop: make(chan struct{})}
	ctx, cancel := context.WithCancelCause(context.WithValue(parent, stopControlKey{}, control))
	return ctx, sync.OnceFunc(func() {
		control.mu.Lock()
		defer control.mu.Unlock()
		close(control.stop)
		if !control.submitted {
			cancel(ErrUserStop)
		}
	}), func() { cancel(nil) }
}

func mediaStopSignal(ctx context.Context) <-chan struct{} {
	if ctl, ok := ctx.Value(stopControlKey{}).(*stopControl); ok {
		return ctl.stop
	}
	return nil
}

func beginSubmission(ctx context.Context) error {
	if ctl, ok := ctx.Value(stopControlKey{}).(*stopControl); ok {
		ctl.mu.Lock()
		defer ctl.mu.Unlock()
		select {
		case <-ctl.stop:
			return ErrUserStop
		default:
		}
		ctl.submitted = true
	}
	return ctx.Err()
}

// WithJobObserver associates a durable gateway ID with the creator operation
// before the first poll. The observer never receives a credential or prompt.
func WithJobObserver(ctx context.Context, fn func(string)) context.Context {
	return context.WithValue(ctx, jobObserverKey{}, fn)
}

func (c *Client) mediaJobWait() time.Duration {
	if c.MediaJobWait > 0 {
		return c.MediaJobWait
	}
	return 45 * time.Minute
}

func (c *Client) jobRequest(ctx context.Context, method, apiKey, id string) (*http.Response, error) {
	if id == "." || id == ".." || id == "" {
		return nil, errors.New("无效任务编号")
	}
	req, err := http.NewRequestWithContext(ctx, method, c.BaseURL+"/v1/jobs/"+url.PathEscape(id), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+apiKey)
	return c.HTTP.Do(req)
}

// Only jobs which have not reached a provider can be withdrawn safely. A
// transport failure is never a reason to repeat the billable submission.
func (c *Client) withdrawQueued(apiKey, id string) bool {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if resp, err := c.jobRequest(ctx, http.MethodDelete, apiKey, id); err == nil {
		defer resp.Body.Close()
		if resp.StatusCode == http.StatusOK {
			var job struct {
				Status string `json:"status"`
			}
			return json.NewDecoder(resp.Body).Decode(&job) == nil && job.Status == "cancelled"
		}
	}
	return false
}

// PollJob waits for a terminal state, without treating a gateway requeue or
// temporary network/HTTP error as a second opportunity to submit a paid job.
func (c *Client) PollJob(parent context.Context, apiKey, jobID string, maxWait time.Duration, onProgress func(string)) (map[string]any, error) {
	if observe, ok := parent.Value(jobObserverKey{}).(func(string)); ok && observe != nil {
		observe(jobID)
	}
	ctx, cancel := context.WithTimeout(parent, maxWait)
	defer cancel()
	hash := sha256.Sum256([]byte(jobID))
	jitter := (time.Duration(hash[0]) - 128) * 2 * time.Millisecond
	interval := 2*time.Second + jitter
	peak, failures := 0, 0
	requeued := false
	last := ""
	progress := func(msg string) {
		if onProgress != nil && msg != last {
			onProgress(msg)
			last = msg
		}
	}
	stop := mediaStopSignal(parent)
	for attempt := 0; ; attempt++ {
		if c.pollInterval > 0 {
			interval = c.pollInterval
		}
		select {
		case <-ctx.Done():
			if parent.Err() != nil {
				return nil, parent.Err()
			}
			return nil, fmt.Errorf("任务状态查询超时（%s），请先检查生成记录，避免重复提交", maxWait)
		case <-stop:
			stop = nil
			if c.withdrawQueued(apiKey, jobID) {
				return nil, ErrUserStop
			}
			progress("已请求停止，正在确认已提交任务的结果…")
		case <-time.After(interval):
		}
		interval = 2*time.Second + jitter
		if attempt >= 6 {
			interval = 4*time.Second + jitter
		}
		// Bound each read as well as the entire wait. Context cancellation
		// interrupts DNS, connection setup and response reads.
		read, done := context.WithTimeout(ctx, 15*time.Second)
		resp, err := c.jobRequest(read, http.MethodGet, apiKey, jobID)
		var body []byte
		retryAfter := 0
		if err == nil {
			body, err = io.ReadAll(resp.Body)
			resp.Body.Close()
			retryAfter, _ = strconv.Atoi(resp.Header.Get("Retry-After"))
		}
		done()
		if ctx.Err() != nil {
			continue
		}
		var data map[string]any
		switch {
		case err != nil, resp.StatusCode >= 500, resp.StatusCode == 429, resp.StatusCode == 408:
		case resp.StatusCode == http.StatusNotFound && attempt < 3:
		case resp.StatusCode >= 400:
			// This job was accepted. Stale credentials or a missing lookup
			// do not authorize a new billable call on another model.
			return nil, &GatewayError{Status: resp.StatusCode, Code: "job_unavailable", Message: "已提交的任务暂时无法读取"}
		case json.Unmarshal(body, &data) == nil && data != nil:

			status := strings.ToLower(extractString(data, "status"))
			job := data
			if inner := asMap(data["data"]); status == "" && inner != nil {
				job = inner
				status = strings.ToLower(extractString(inner, "status"))
			}
			if status == "" {
				if asMap(data["error"]) != nil || extractString(data, "error") != "" {
					return nil, mediaFailure(data, false)
				}
				failures++
				interval = 5 * time.Second
				continue
			}
			failures = 0
			switch status {
			case "succeeded", "completed", "done", "success":
				return data, nil
			case "failed", "error", "canceled", "cancelled":
				failure := mediaFailure(data, status == "failed" || status == "error")
				// Only trust the gateway's explicit settlement hint on this exact job.
				failure.refundedImageID = refundedImage(job, jobID, failure)
				failure.retryRefundedVideo = status == "failed" && failure.Code == "ai_provider_error" &&
					extractString(job, "model") == "seedance-2.0-mini" &&
					extractString(job, "job_id") == strings.TrimPrefix(jobID, "job_") &&
					extractFloat(job, "cost_usd", -1) == 0 && asMap(job["error"])["retry_once"] == true
				return nil, failure
			}
			stage := firstNonEmptyStr(extractString(job, "stage"), status)
			prog := int(extractFloat(job, "progress", 0))
			if peak >= 50 && (strings.EqualFold(stage, "queued") || (prog > 0 && prog <= 15)) {
				peak = prog
				requeued = true
			}
			peak = max(peak, prog)
			msg := stageLabel(stage)
			if prog > 0 {
				msg = fmt.Sprintf("%s %d%%", msg, prog)
			}
			if requeued {
				msg += "（上游重试中）"
			}
			progress(msg)
			continue
		}
		failures++
		interval = time.Duration(min(30, max(retryAfter, 1<<min(5, failures))))*time.Second + jitter
		if failures >= 2 {
			progress("连接中断，正在重新获取后台进度…")
		}
	}
}

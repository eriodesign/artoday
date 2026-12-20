package agent

import (
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// AGUIStream implements the open-source AG-UI 1.0 SSE specification
// (github.com/ag-ui-protocol/ag-ui) with Vercel AI SDK / assistant-ui style
// reasoning & generative-tool extensions.
type AGUIStream struct {
	mu      sync.Mutex
	w       http.ResponseWriter
	flusher http.Flusher
	closed  bool
	stopCh  chan struct{}
	// Background runs send events directly to the sink without HTTP or keepalives.
	sink func(event map[string]any)
}

// NewSinkStream returns a stream whose events go to sink instead of an HTTP
// response — used to run tools headless (server-side flow runs).
func NewSinkStream(sink func(event map[string]any)) *AGUIStream {
	return &AGUIStream{sink: sink, stopCh: make(chan struct{})}
}

func NewAGUIStream(w http.ResponseWriter) *AGUIStream {
	h := w.Header()
	h.Set("Content-Type", "text/event-stream; charset=utf-8")
	h.Set("Cache-Control", "no-cache, no-transform")
	h.Set("Connection", "keep-alive")
	h.Set("X-Accel-Buffering", "no")
	h.Set("X-AG-UI-Protocol", "1.0")
	w.WriteHeader(http.StatusOK)

	flusher, _ := w.(http.Flusher)
	if flusher != nil {
		flusher.Flush()
	}
	s := &AGUIStream{
		w:       w,
		flusher: flusher,
		stopCh:  make(chan struct{}),
	}
	// Periodic SSE keepalive so proxies never time out long video/image renders
	go func() {
		ticker := time.NewTicker(12 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-s.stopCh:
				return
			case <-ticker.C:
				s.Comment("keepalive")
			}
		}
	}()
	return s
}

func (s *AGUIStream) Close() {
	s.mu.Lock()
	if !s.closed {
		s.closed = true
		close(s.stopCh)
	}
	s.mu.Unlock()
}

func (s *AGUIStream) Comment(text string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || s.sink != nil {
		return
	}
	_, _ = fmt.Fprintf(s.w, ": %s\n\n", text)
	if s.flusher != nil {
		s.flusher.Flush()
	}
}

func (s *AGUIStream) Emit(event map[string]any) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return
	}
	if _, ok := event["timestamp"]; !ok {
		event["timestamp"] = time.Now().UnixMilli()
	}
	if s.sink != nil {
		s.sink(event)
		return
	}
	b, err := json.Marshal(event)
	if err != nil {
		return
	}
	_, _ = fmt.Fprintf(s.w, "data: %s\n\n", string(b))
	if s.flusher != nil {
		s.flusher.Flush()
	}
}

func (s *AGUIStream) RunStarted(threadID, runID string) {
	s.Emit(map[string]any{
		"type":            "RUN_STARTED",
		"protocolVersion": "1.0",
		"threadId":        threadID,
		"runId":           runID,
	})
}

func (s *AGUIStream) RunFinished(threadID, runID string) {
	s.Emit(map[string]any{
		"type":     "RUN_FINISHED",
		"threadId": threadID,
		"runId":    runID,
	})
}

func (s *AGUIStream) RunError(message string, code string) {
	s.Emit(map[string]any{
		"type":    "RUN_ERROR",
		"message": message,
		"code":    code,
	})
}

func (s *AGUIStream) StepStarted(name string) {
	s.Emit(map[string]any{"type": "STEP_STARTED", "stepName": name})
}

func (s *AGUIStream) StepFinished(name string) {
	s.Emit(map[string]any{"type": "STEP_FINISHED", "stepName": name})
}

func (s *AGUIStream) ReasoningStart(messageID string) {
	s.Emit(map[string]any{"type": "REASONING_START", "messageId": messageID})
}

func (s *AGUIStream) ReasoningContent(messageID, delta string) {
	if delta == "" {
		return
	}
	s.Emit(map[string]any{"type": "REASONING_CONTENT", "messageId": messageID, "delta": delta})
}

func (s *AGUIStream) ReasoningEnd(messageID string) {
	s.Emit(map[string]any{"type": "REASONING_END", "messageId": messageID})
}

func (s *AGUIStream) TextStart(messageID string) {
	s.Emit(map[string]any{"type": "TEXT_MESSAGE_START", "messageId": messageID, "role": "assistant"})
}

func (s *AGUIStream) TextContent(messageID, delta string) {
	if delta == "" {
		return
	}
	s.Emit(map[string]any{"type": "TEXT_MESSAGE_CONTENT", "messageId": messageID, "delta": delta})
}

func (s *AGUIStream) TextEnd(messageID string) {
	s.Emit(map[string]any{"type": "TEXT_MESSAGE_END", "messageId": messageID})
}

func (s *AGUIStream) ToolCallStart(toolCallID, toolName, title string) {
	s.Emit(map[string]any{
		"type":       "TOOL_CALL_START",
		"toolCallId": toolCallID,
		"toolName":   toolName,
		"title":      title,
	})
}

func (s *AGUIStream) ToolCallArgs(toolCallID, argsJSON string) {
	s.Emit(map[string]any{
		"type":       "TOOL_CALL_ARGS",
		"toolCallId": toolCallID,
		"delta":      argsJSON,
	})
}

// Gateway polling includes progress in its stage label. Keep a single value
// for both SSE and persisted job events, including the upstream retry suffix.
var stagePercent = regexp.MustCompile(`(^|[[:space:]])([0-9]{1,3})[%％]`)

func (s *AGUIStream) ToolCallProgress(toolCallID, statusText string, percent int) {
	reported := false
	if m := stagePercent.FindStringSubmatchIndex(statusText); m != nil {
		if n, err := strconv.Atoi(statusText[m[4]:m[5]]); err == nil && n <= 100 {
			reported = true
			percent = n
			statusText = strings.TrimSpace(statusText[:m[0]] + statusText[m[1]:])
		}
	}
	event := map[string]any{
		"type":       "TOOL_CALL_PROGRESS",
		"toolCallId": toolCallID,
		"statusText": statusText,
		"percent":    percent,
	}
	if reported && s.sink != nil {
		event["providerPercent"] = true
	}
	s.Emit(event)
}

func (s *AGUIStream) ToolCallResult(toolCallID, toolName string, result map[string]any, errMsg string) {
	s.toolResult(toolCallID, toolName, result, errMsg, "")
}

func (s *AGUIStream) toolResult(toolCallID, toolName string, result map[string]any, errMsg, code string) {
	event := map[string]any{
		"type":       "TOOL_CALL_RESULT",
		"toolCallId": toolCallID,
		"toolName":   toolName,
		"result":     result,
		"error":      errMsg,
	}
	if code != "" {
		event["errorCode"] = code
	}
	s.Emit(event)
}

func (s *AGUIStream) ToolCallEnd(toolCallID string) {
	s.Emit(map[string]any{
		"type":       "TOOL_CALL_END",
		"toolCallId": toolCallID,
	})
}

// StateDelta synchronizes live canvas/workflow graph mutations directly into the
// frontend ReactFlow canvas (AG-UI shared state pattern).
func (s *AGUIStream) StateDelta(ops []map[string]any) {
	if len(ops) == 0 {
		return
	}
	s.Emit(map[string]any{
		"type":  "STATE_DELTA",
		"delta": ops,
	})
}

// ConfirmationRequired pauses execution in "confirm" (100% controllable) mode
// so the user can inspect or tweak tool parameters before approving.
func (s *AGUIStream) ConfirmationRequired(toolCallID, toolName, title, description string, args map[string]any) {
	s.Emit(map[string]any{
		"type":        "CONFIRMATION_REQUIRED",
		"toolCallId":  toolCallID,
		"toolName":    toolName,
		"title":       title,
		"description": description,
		"args":        args,
	})
}

// Custom emits an AG-UI CUSTOM event, e.g. name "plan" carrying the agent's
// live task list.
func (s *AGUIStream) Custom(name string, value any) {
	s.Emit(map[string]any{
		"type":  "CUSTOM",
		"name":  name,
		"value": value,
	})
}

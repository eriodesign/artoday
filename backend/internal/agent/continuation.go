package agent

import (
	"context"
	"crypto/rand"
	"sync"
	"time"

	"creator-backend/internal/rustai"
)

// The original native assistant tool_calls message must be followed by exactly
// one tool result per call, in order. Only one approval is live per turn.
type boardTurn struct {
	uid       int64
	req       *StreamRequest
	model     string
	messages  []rustai.ChatMessage
	registry  *outputRegistry
	step      int
	results   []rustai.ChatMessage
	remaining []int
}

func (t *boardTurn) current() *rustai.ToolCall {
	return &t.messages[len(t.messages)-1].ToolCalls[t.remaining[0]]
}

type boardApprovals struct {
	sync.Mutex
	turns map[string]*boardTurn
}

func (a *boardApprovals) take(token string, uid int64, request *DirectToolRequest) *boardTurn {
	a.Lock()
	defer a.Unlock()
	t := a.turns[token]
	if t == nil || t.uid != uid || t.req.ProjectID != request.ProjectID || t.current().Function.Name != request.ToolName || request.Source == "node" {
		return nil
	}
	delete(a.turns, token)
	return t
}

func (e *Engine) pauseBoard(stream *AGUIStream, t *boardTurn) {
	a := &e.approvals
	token := rand.Text()
	a.Lock()
	if a.turns == nil {
		a.turns = make(map[string]*boardTurn)
	}
	if len(a.turns) >= 256 {
		a.Unlock()
		stream.RunError("当前待确认的任务过多，请稍后再试", "approval_limit")
		return
	}
	a.turns[token] = t
	a.Unlock()
	time.AfterFunc(15*time.Minute, func() { a.Lock(); delete(a.turns, token); a.Unlock() })
	call := t.current()
	args := parseJSONArgs(call.Function.Arguments)
	name := call.Function.Name
	stream.Emit(map[string]any{"type": "CONFIRMATION_REQUIRED", "continuation": token, "toolCallId": newID("approval"),
		"toolName": name, "title": toolCardTitle(name, args), "description": describePlannedTool(name, args), "args": args})
}

func (e *Engine) resumeBoard(ctx context.Context, stream *AGUIStream, uid int64, key string, request *DirectToolRequest) {
	t := e.approvals.take(request.Continuation, uid, request)
	if t == nil {
		stream.RunError("确认已过期或已经执行，请检查画布结果后再继续", "approval_expired")
		return
	}
	if err := e.prepareRefs(ctx, uid, t.req); err != nil {
		stream.RunError(err.Error(), "invalid_reference")
		return
	}
	call := t.current()
	call.Function.Arguments = mustJSON(request.Args)
	action := plannedCall{ID: newID("approved"), Name: call.Function.Name, Args: request.Args}
	res, err := e.runToolCard(ctx, stream, t.req, uid, key, action.ID, action.Name, action.Args, func(res map[string]any) { t.registry.label(action, res) })
	if ctx.Err() != nil || err != nil {
		return
	}
	t.results[t.remaining[0]] = toolMessage(*call, compactToolResult(res, nil))
	t.remaining = t.remaining[1:]
	if len(t.remaining) > 0 {
		e.pauseBoard(stream, t)
		return
	}
	t.registry.flush(t.req)
	e.planBoard(ctx, stream, uid, key, t.req, t.model, append(t.messages, t.results...), t.registry, t.step+1)
}

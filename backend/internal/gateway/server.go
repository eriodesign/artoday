// Package gateway is Artoday's built-in model gateway. It serves the protocol
// in docs/gateway-protocol.md and adapts it to upstream providers (mock,
// OpenAI-compatible, Gemini, fal, Replicate, or another gateway).
//
// The backend normally runs it in-process (see Transport); cmd/gateway serves
// the same handler on its own port.
package gateway

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"creator-backend/internal/gateway/catalog"
	"creator-backend/internal/gateway/jobs"
	"creator-backend/internal/gateway/provider"
	"creator-backend/internal/gateway/wire"
)

// FileSink stores produced video and audio files and returns a URL the
// backend can fetch (or read from local storage) without credentials.
type FileSink interface {
	Save(ctx context.Context, data []byte, mime string) (string, error)
}

type Options struct {
	Registry  *catalog.Registry
	Providers map[string]provider.Provider
	Jobs      jobs.Store
	Files     FileSink
	// Keys accepted as bearer tokens. Empty disables authentication.
	Keys []string
	// ImageWait is how long an image submission waits for its result before
	// answering with a job (202). Default 50s.
	ImageWait time.Duration
	// PollEvery is the interval between provider polls. Default 3s.
	PollEvery time.Duration
	// Concurrency bounds in-flight media jobs per provider. Default 16.
	Concurrency int
	// FileRoute, when set, serves GET /v1/files/{name} (standalone mode).
	FileRoute http.Handler
	Logf      func(format string, args ...any)
}

type Gateway struct {
	o       Options
	mux     *http.ServeMux
	ctx     context.Context
	stop    context.CancelFunc
	mu      sync.Mutex
	slots   map[string]chan struct{}
	cancels map[string]context.CancelFunc
}

const maxBody = 96 << 20

func New(o Options) *Gateway {
	if o.Jobs == nil {
		o.Jobs = jobs.NewMemory()
	}
	if o.ImageWait == 0 {
		o.ImageWait = 50 * time.Second
	}
	if o.PollEvery <= 0 {
		o.PollEvery = 3 * time.Second
	}
	if o.Concurrency <= 0 {
		o.Concurrency = 16
	}
	if o.Logf == nil {
		o.Logf = log.Printf
	}
	ctx, stop := context.WithCancel(context.Background())
	g := &Gateway{o: o, mux: http.NewServeMux(), ctx: ctx, stop: stop, slots: map[string]chan struct{}{}, cancels: map[string]context.CancelFunc{}}
	g.mux.HandleFunc("GET /health", g.health)
	g.mux.HandleFunc("GET /v1/health", g.health)
	g.mux.HandleFunc("GET /v1/models", g.models)
	g.mux.HandleFunc("GET /v1/public/models", g.models)
	g.mux.HandleFunc("POST /v1/chat/completions", g.chat)
	g.mux.HandleFunc("POST /v1/images/generations", g.media("image"))
	g.mux.HandleFunc("POST /v1/videos/generations", g.media("video"))
	g.mux.HandleFunc("POST /v1/audio/generations", g.media("audio"))
	g.mux.HandleFunc("GET /v1/jobs/{id}", g.getJob)
	g.mux.HandleFunc("DELETE /v1/jobs/{id}", g.deleteJob)
	g.mux.HandleFunc("GET /v1/account/balance", g.balance)
	g.mux.HandleFunc("POST /v1/data/query", func(w http.ResponseWriter, _ *http.Request) {
		writeError(w, wire.Unsupported("data query"))
	})
	if o.FileRoute != nil {
		g.mux.Handle("GET /v1/files/{name}", o.FileRoute)
	}
	return g
}

// Registry returns the catalog being served.
func (g *Gateway) Registry() *catalog.Registry { return g.o.Registry }

// Close stops running jobs.
func (g *Gateway) Close() { g.stop() }

func (g *Gateway) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if !g.authorized(r) {
		writeError(w, wire.Errorf(http.StatusUnauthorized, "unauthorized", "missing or invalid API key"))
		return
	}
	g.mux.ServeHTTP(w, r)
}

func (g *Gateway) authorized(r *http.Request) bool {
	if len(g.o.Keys) == 0 {
		return true
	}
	switch p := r.URL.Path; {
	case p == "/health", p == "/v1/health", p == "/v1/public/models", strings.HasPrefix(p, "/v1/files/"):
		return true
	}
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok {
		return false
	}
	for _, k := range g.o.Keys {
		if k != "" && subtle.ConstantTimeCompare([]byte(strings.TrimSpace(token)), []byte(k)) == 1 {
			return true
		}
	}
	return false
}

func (g *Gateway) health(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"status": "ok", "service": "artoday-gateway", "api_version": "1"})
}

func (g *Gateway) models(w http.ResponseWriter, _ *http.Request) {
	reg := g.o.Registry
	rows := make([]map[string]any, 0, reg.Len())
	for _, m := range reg.Models() {
		rows = append(rows, m.Wire(reg.IsDefault(m)))
	}
	writeJSON(w, http.StatusOK, map[string]any{"object": "list", "data": rows})
}

func (g *Gateway) balance(w http.ResponseWriter, _ *http.Request) {
	// The built-in gateway does not meter usage; upstream accounts are billed directly.
	writeJSON(w, http.StatusOK, map[string]any{"object": "account.balance", "available_usd": "1000000.00", "available_micro": int64(1e12)})
}

// ─── chat ───

func (g *Gateway) chat(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(io.LimitReader(r.Body, maxBody))
	if err != nil {
		writeError(w, wire.Errorf(http.StatusBadRequest, "invalid_request", "read body: %v", err))
		return
	}
	req, err := wire.DecodeChat(body)
	if err != nil {
		writeError(w, wire.Errorf(http.StatusBadRequest, "invalid_request", "invalid JSON: %v", err))
		return
	}
	var prefer []string
	if len(req.Tools) > 0 {
		prefer = append(prefer, "agent")
	}
	if req.HasImages() {
		prefer = append(prefer, "vision_default")
	}
	m, p, werr := g.route(req.Model, "text", prefer...)
	if werr != nil {
		writeError(w, werr)
		return
	}
	id := "chatcmpl-gw" + randomHex(12)
	if !req.Stream {
		resp, err := p.Chat(r.Context(), m, req, nil)
		if err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, chatJSON(id, m, resp))
		return
	}
	s := &sse{w: w, id: id, model: m.Code}
	resp, err := p.Chat(r.Context(), m, req, s.chunk)
	if err != nil {
		if !s.started {
			writeError(w, err)
			return
		}
		code, msg := errorParts(err)
		_ = s.raw(map[string]any{"error": map[string]any{"code": code, "message": msg}})
		_ = s.done()
		return
	}
	if !resp.Streamed {
		s.replay(resp)
	}
	final := map[string]any{"usage": usageJSON(m, resp)}
	if !resp.Streamed {
		final["choices"] = []any{map[string]any{"index": 0, "delta": map[string]any{}, "finish_reason": finishReason(resp)}}
	}
	_ = s.chunk(final)
	_ = s.done()
}

func chatJSON(id string, m catalog.Model, resp *wire.ChatResponse) map[string]any {
	if resp.Raw != nil {
		out := resp.Raw
		usage, _ := out["usage"].(map[string]any)
		if usage == nil {
			usage = map[string]any{}
			out["usage"] = usage
		}
		if _, ok := usage["cost_usd"]; !ok {
			usage["cost_usd"] = usageJSON(m, resp)["cost_usd"]
		}
		out["model"] = m.Code
		return out
	}
	msg := map[string]any{"role": "assistant", "content": nil}
	if resp.Content != "" || len(resp.ToolCalls) == 0 {
		msg["content"] = resp.Content
	}
	if resp.Reasoning != "" {
		msg["reasoning_content"] = resp.Reasoning
	}
	if len(resp.ToolCalls) > 0 {
		msg["tool_calls"] = resp.ToolCalls
	}
	return map[string]any{
		"id":      id,
		"object":  "chat.completion",
		"created": time.Now().Unix(),
		"model":   m.Code,
		"choices": []any{map[string]any{"index": 0, "message": msg, "finish_reason": finishReason(resp)}},
		"usage":   usageJSON(m, resp),
	}
}

func finishReason(resp *wire.ChatResponse) string {
	if resp.FinishReason != "" {
		return resp.FinishReason
	}
	if len(resp.ToolCalls) > 0 {
		return "tool_calls"
	}
	return "stop"
}

func usageJSON(m catalog.Model, resp *wire.ChatResponse) map[string]any {
	u := resp.Usage
	cost := u.CostUSD
	if cost <= 0 {
		cost = m.ChatCost(u.PromptTokens, u.CompletionTokens)
	}
	return map[string]any{
		"prompt_tokens":     u.PromptTokens,
		"completion_tokens": u.CompletionTokens,
		"total_tokens":      u.PromptTokens + u.CompletionTokens,
		"cost_usd":          cost,
	}
}

// sse writes an OpenAI-style event stream. Headers are only sent with the
// first chunk so an early provider error can still be a normal HTTP error.
type sse struct {
	w       http.ResponseWriter
	id      string
	model   string
	started bool
}

func (s *sse) chunk(c map[string]any) error {
	c["id"] = s.id
	c["object"] = "chat.completion.chunk"
	c["model"] = s.model
	return s.raw(c)
}

func (s *sse) raw(c map[string]any) error {
	if !s.started {
		s.started = true
		h := s.w.Header()
		h.Set("Content-Type", "text/event-stream")
		h.Set("Cache-Control", "no-cache")
		h.Set("X-Accel-Buffering", "no")
		s.w.WriteHeader(http.StatusOK)
	}
	b, err := json.Marshal(c)
	if err != nil {
		return err
	}
	if _, err := io.WriteString(s.w, "data: "+string(b)+"\n\n"); err != nil {
		return err
	}
	if f, ok := s.w.(http.Flusher); ok {
		f.Flush()
	}
	return nil
}

func (s *sse) done() error {
	if !s.started {
		_ = s.raw(map[string]any{"id": s.id, "choices": []any{}})
	}
	_, err := io.WriteString(s.w, "data: [DONE]\n\n")
	if f, ok := s.w.(http.Flusher); ok {
		f.Flush()
	}
	return err
}

func (s *sse) replay(resp *wire.ChatResponse) {
	delta := func(d map[string]any) {
		_ = s.chunk(map[string]any{"choices": []any{map[string]any{"index": 0, "delta": d}}})
	}
	delta(map[string]any{"role": "assistant"})
	if resp.Reasoning != "" {
		delta(map[string]any{"reasoning_content": resp.Reasoning})
	}
	for _, piece := range splitRunes(resp.Content, 32) {
		delta(map[string]any{"content": piece})
	}
	for i, tc := range resp.ToolCalls {
		delta(map[string]any{"tool_calls": []any{map[string]any{
			"index": i, "id": tc.ID, "type": "function",
			"function": map[string]any{"name": tc.Function.Name, "arguments": tc.Function.Arguments},
		}}})
	}
}

func splitRunes(s string, n int) []string {
	var out []string
	for len(s) > 0 {
		i, count := 0, 0
		for i < len(s) && count < n {
			_, size := utf8.DecodeRuneInString(s[i:])
			i += size
			count++
		}
		out = append(out, s[:i])
		s = s[i:]
	}
	return out
}

// ─── media ───

func (g *Gateway) route(code, kind string, prefer ...string) (catalog.Model, provider.Provider, error) {
	m, exact, ok := g.o.Registry.Resolve(code, kind, prefer...)
	if !ok {
		return m, nil, wire.Errorf(http.StatusNotFound, "model_not_found", "no %s model is configured", kind)
	}
	if !exact && code != "" && code != "auto" {
		g.o.Logf("[gateway] model %q is not in the catalog; using %s", code, m.Code)
	}
	p := g.o.Providers[m.Provider]
	if p == nil {
		return m, nil, wire.Errorf(http.StatusNotImplemented, "unsupported", "provider %q is not available", m.Provider)
	}
	return m, p, nil
}

func (g *Gateway) media(kind string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(io.LimitReader(r.Body, maxBody))
		if err != nil {
			writeError(w, wire.Errorf(http.StatusBadRequest, "invalid_request", "read body: %v", err))
			return
		}
		req, err := wire.DecodeMedia(kind, body)
		if err != nil {
			writeError(w, wire.Errorf(http.StatusBadRequest, "invalid_request", "invalid JSON: %v", err))
			return
		}
		var prefer []string
		switch {
		case kind == "image" && len(req.ReferenceImages) > 0:
			prefer = []string{"edit"}
		case kind == "video" && (req.SourceImageURL != "" || len(req.ReferenceImages) > 0):
			prefer = []string{"image_to_video"}
		case kind == "video":
			prefer = []string{"text_to_video"}
		}
		m, p, werr := g.route(req.Model, kind, prefer...)
		if werr != nil {
			writeError(w, werr)
			return
		}
		req.Duration, req.AspectRatio = m.Fit(req.Duration, req.AspectRatio)
		refs := len(req.ReferenceImages)
		quote := m.Quote(req.Resolution, req.Duration, refs)
		if req.MaxCostMicro > 0 && int64(quote*1e6+0.5) > req.MaxCostMicro {
			writeError(w, wire.Errorf(http.StatusPaymentRequired, "max_cost_exceeded", "%s costs about $%.4f, above the limit $%.4f", m.Code, quote, float64(req.MaxCostMicro)/1e6))
			return
		}
		job := g.o.Jobs.Create(kind, m.Code)
		ctx, cancel := context.WithTimeout(g.ctx, jobTimeout(kind))
		g.mu.Lock()
		g.cancels[job.ID] = cancel
		g.mu.Unlock()
		go g.run(ctx, job.ID, p, m, req, quote)

		if kind == "image" && g.o.ImageWait > 0 {
			timer := time.NewTimer(g.o.ImageWait)
			select {
			case <-g.o.Jobs.Done(job.ID):
			case <-timer.C:
			case <-r.Context().Done():
			}
			timer.Stop()
			if j, ok := g.o.Jobs.Get(job.ID); ok && j.Terminal() {
				writeJSON(w, http.StatusOK, imageJSON(j))
				return
			}
		}
		j, _ := g.o.Jobs.Get(job.ID)
		writeJSON(w, http.StatusAccepted, jobJSON(j))
	}
}

func jobTimeout(kind string) time.Duration {
	if kind == "image" {
		return 15 * time.Minute
	}
	return 45 * time.Minute
}

func (g *Gateway) slot(name string) chan struct{} {
	g.mu.Lock()
	defer g.mu.Unlock()
	s, ok := g.slots[name]
	if !ok {
		s = make(chan struct{}, g.o.Concurrency)
		g.slots[name] = s
	}
	return s
}

func (g *Gateway) run(ctx context.Context, id string, p provider.Provider, m catalog.Model, req *wire.MediaRequest, quote float64) {
	defer func() {
		g.mu.Lock()
		if cancel := g.cancels[id]; cancel != nil {
			cancel()
			delete(g.cancels, id)
		}
		g.mu.Unlock()
		if v := recover(); v != nil {
			g.o.Logf("[gateway] %s job %s panicked: %v", m.Provider, id, v)
			g.fail(id, wire.Errorf(http.StatusBadGateway, "ai_provider_error", "provider failure"))
		}
	}()
	slots := g.slot(m.Provider)
	select {
	case slots <- struct{}{}:
		defer func() { <-slots }()
	case <-ctx.Done():
		g.fail(id, ctx.Err())
		return
	}
	j, _ := g.o.Jobs.Update(id, func(j *jobs.Job) {
		if j.Status == jobs.Queued {
			j.Status, j.Stage, j.Progress, j.Submitted = jobs.Running, "generating", 10, true
		}
	})
	if j.Status != jobs.Running {
		return // cancelled while queued
	}
	h, res, err := p.Submit(ctx, m, req)
	if err == nil && res == nil && h != nil {
		g.o.Jobs.Update(id, func(j *jobs.Job) { j.Handle = h })
		res, err = g.poll(ctx, id, p, m, *h)
	}
	if err == nil && res == nil {
		err = wire.Errorf(http.StatusBadGateway, "ai_provider_error", "the provider returned no result")
	}
	if err != nil {
		if h != nil && ctx.Err() != nil {
			_ = p.Cancel(context.Background(), m, *h)
		}
		g.fail(id, err)
		return
	}
	g.finish(ctx, id, m, req, res, quote)
}

func (g *Gateway) poll(ctx context.Context, id string, p provider.Provider, m catalog.Model, h provider.Handle) (*wire.MediaResult, error) {
	for {
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(g.o.PollEvery):
		}
		res, prog, err := p.Poll(ctx, m, h)
		if err != nil || res != nil {
			return res, err
		}
		if prog != nil {
			g.o.Jobs.Update(id, func(j *jobs.Job) {
				if prog.Stage != "" {
					j.Stage = prog.Stage
				}
				if prog.Percent > j.Progress && prog.Percent < 100 {
					j.Progress = prog.Percent
				}
			})
		}
	}
}

func (g *Gateway) finish(ctx context.Context, id string, m catalog.Model, req *wire.MediaRequest, res *wire.MediaResult, quote float64) {
	var data []map[string]any
	var output map[string]any
	if req.Kind == "image" {
		for _, a := range res.Assets {
			switch {
			case len(a.Data) > 0:
				data = append(data, map[string]any{"b64_json": base64.StdEncoding.EncodeToString(a.Data)})
			case a.URL != "":
				data = append(data, map[string]any{"url": a.URL})
			}
		}
		if len(data) == 0 {
			g.fail(id, wire.Errorf(http.StatusBadGateway, "ai_provider_error", "the provider returned no image"))
			return
		}
	} else {
		if len(res.Assets) == 0 {
			g.fail(id, wire.Errorf(http.StatusBadGateway, "ai_provider_error", "the provider returned no file"))
			return
		}
		a := res.Assets[0]
		url := a.URL
		if url == "" && len(a.Data) > 0 {
			if g.o.Files == nil {
				g.fail(id, errors.New("the gateway has no file storage configured"))
				return
			}
			saved, err := g.o.Files.Save(ctx, a.Data, a.MIME)
			if err != nil {
				g.fail(id, err)
				return
			}
			url = saved
		}
		output = map[string]any{"url": url, "poster_url": nilIfEmpty(a.PosterURL)}
		if res.VoiceID != "" {
			output["voice_id"] = res.VoiceID
		}
	}
	cost := res.CostUSD
	if cost <= 0 {
		cost = quote
	}
	g.o.Jobs.Update(id, func(j *jobs.Job) {
		if res.Model != "" {
			j.Model = res.Model
		}
		j.Status, j.Stage, j.Progress = jobs.Succeeded, "done", 100
		j.Data, j.Output, j.CostUSD = data, output, cost
	})
}

func (g *Gateway) fail(id string, err error) {
	code, msg := errorParts(err)
	if errors.Is(err, context.DeadlineExceeded) {
		code, msg = "timeout", "the provider did not finish in time"
	}
	g.o.Jobs.Update(id, func(j *jobs.Job) {
		if j.Terminal() {
			return
		}
		j.Status, j.ErrCode, j.ErrMsg, j.CostUSD = jobs.Failed, code, msg, 0
	})
}

func (g *Gateway) getJob(w http.ResponseWriter, r *http.Request) {
	j, ok := g.o.Jobs.Get(r.PathValue("id"))
	if !ok {
		writeError(w, wire.Errorf(http.StatusNotFound, "job_not_found", "unknown job"))
		return
	}
	writeJSON(w, http.StatusOK, jobJSON(j))
}

func (g *Gateway) deleteJob(w http.ResponseWriter, r *http.Request) {
	j, ok := g.o.Jobs.Update(r.PathValue("id"), func(j *jobs.Job) {
		if !j.Submitted && !j.Terminal() {
			j.Status, j.Stage = jobs.Cancelled, jobs.Cancelled
		}
	})
	if !ok {
		writeError(w, wire.Errorf(http.StatusNotFound, "job_not_found", "unknown job"))
		return
	}
	if j.Status == jobs.Cancelled {
		g.mu.Lock()
		if cancel := g.cancels[j.ID]; cancel != nil {
			cancel()
		}
		g.mu.Unlock()
	}
	writeJSON(w, http.StatusOK, jobJSON(j))
}

func jobJSON(j jobs.Job) map[string]any {
	out := map[string]any{
		"id":       j.ID,
		"job_id":   strings.TrimPrefix(j.ID, "job_"),
		"object":   "job",
		"status":   j.Status,
		"stage":    j.Stage,
		"progress": j.Progress,
		"modality": j.Kind,
		"model":    j.Model,
	}
	switch j.Status {
	case jobs.Succeeded:
		out["cost_usd"] = j.CostUSD
		if j.Data != nil {
			out["data"] = j.Data
		}
		if j.Output != nil {
			out["output"] = j.Output
		}
	case jobs.Failed, jobs.Cancelled:
		out["cost_usd"] = 0
		if j.ErrCode != "" {
			out["error"] = map[string]any{"code": j.ErrCode, "message": j.ErrMsg}
		}
	}
	return out
}

func imageJSON(j jobs.Job) map[string]any {
	if j.Status != jobs.Succeeded {
		return jobJSON(j)
	}
	return map[string]any{
		"created": j.Updated.Unix(),
		"model":   j.Model,
		"data":    j.Data,
		"usage":   map[string]any{"cost_usd": j.CostUSD},
	}
}

// ─── helpers ───

func errorParts(err error) (code, msg string) {
	var we *wire.Error
	if errors.As(err, &we) {
		return we.Code, we.Message
	}
	if errors.Is(err, context.Canceled) {
		return "cancelled", "the request was cancelled"
	}
	return "ai_provider_error", err.Error()
}

func writeError(w http.ResponseWriter, err error) {
	status := http.StatusBadGateway
	var we *wire.Error
	if errors.As(err, &we) && we.Status > 0 {
		status = we.Status
	}
	code, msg := errorParts(err)
	writeJSON(w, status, map[string]any{"error": map[string]any{"code": code, "message": msg, "type": errorType(status)}})
}

func errorType(status int) string {
	switch {
	case status == http.StatusUnauthorized:
		return "authentication_error"
	case status == http.StatusTooManyRequests:
		return "rate_limit_error"
	case status < 500:
		return "invalid_request_error"
	}
	return "api_error"
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func randomHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func nilIfEmpty(s string) any {
	if s == "" {
		return nil
	}
	return s
}

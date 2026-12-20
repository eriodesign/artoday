package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"regexp"
	"strconv"
	"sync"
	"time"

	"creator-backend/internal/agent"
	"creator-backend/internal/httpx"
	"creator-backend/internal/rustai"
	"github.com/redis/go-redis/v9"
)

// A canvas stores the job ID before submitting. An attachment only reads events,
// so refreshes, lost acknowledgements and reconnects never execute a tool twice.
var nodeID = regexp.MustCompile("^[a-zA-Z0-9_-]{10,64}$")

const nodeRetention = 7 * 24 * time.Hour
const nodeLease = 2 * time.Minute

func (a *App) nodeJob(w http.ResponseWriter, r *http.Request) {
	uid, pid := httpx.UserID(r), httpx.PathInt64(r, "projectId")
	id := r.PathValue("job")
	if !nodeID.MatchString(id) || pid <= 0 {
		httpx.Error(w, "invalid_job", 400)
		return
	}
	if !a.ownsProject(r, pid, uid) {
		if _, role := a.projectMember(r, pid, uid); role != "editor" {
			httpx.Error(w, "project_not_found", 404)
			return
		}
	}
	if a.RDB == nil || a.RDB.RDB == nil {
		httpx.Error(w, "任务服务暂不可用", 503)
		return
	}
	key := fmt.Sprintf("creator:node:%d:%d:%s", uid, pid, id)
	ctx := r.Context()
	switch r.Method {
	case http.MethodPost:
		var body struct {
			Calls []agent.DirectToolRequest `json:"calls"`
		}
		if httpx.ReadJSON(r, &body) != nil || len(body.Calls) < 1 || len(body.Calls) > 100 {
			httpx.Error(w, "invalid_node_calls", 400)
			return
		}
		seen := map[string]bool{}
		for i := range body.Calls {
			c := &body.Calls[i]
			if c.Continuation != "" || c.ProjectID.Int64() != pid || c.ToolName == "" || c.ToolName != body.Calls[0].ToolName || !nodeID.MatchString(c.ToolCallID) || seen[c.ToolCallID] {
				httpx.Error(w, "invalid_node_call", 400)
				return
			}
			seen[c.ToolCallID] = true
			c.Surface, c.Source = "board", "node"
		}
		if err := a.startNodeJob(ctx, key, uid, body.Calls, a.Agent.StreamDirectTool); err != nil {
			httpx.Error(w, "后台任务提交失败", 503)
			return
		}
		httpx.OK(w, map[string]bool{"accepted": true}, 202)
	case http.MethodDelete:
		if err := a.stopNode(ctx, key); err != nil {
			httpx.Error(w, "取消失败", 503)
			return
		}
		httpx.OK(w, nil)
	case http.MethodGet:
		cursor, _ := strconv.ParseInt(r.URL.Query().Get("after"), 10, 32)
		if cursor < 0 {
			httpx.Error(w, "invalid_cursor", 400)
			return
		}
		events, found, err := a.readNode(ctx, key, cursor)
		if err != nil {
			httpx.Error(w, "任务读取失败", 503)
			return
		}
		if !found {
			httpx.OK(w, map[string]bool{"missing": true})
			return
		}
		httpx.OK(w, map[string]any{"events": events})
	}
}

// Redis 5 has no EXPIRE GT. Renew only a live, short lease. A heartbeat
// racing the last event must never shorten the replay retention window.
var renewNodeLease = redis.NewScript(`
 local t=redis.call("ttl",KEYS[1])
 if t>=0 and t<tonumber(ARGV[1]) then return redis.call("expire",KEYS[1],ARGV[1]) end
 return 0`)

var claimNodeJob = redis.NewScript(`
 if redis.call("exists",KEYS[1])==1 then return 0 end
 redis.call("rpush",KEYS[1],"accepted")
 redis.call("expire",KEYS[1],ARGV[1])
 return 1`)

// Index checks make retries safe even if Redis applied a write but the reply
// was lost. Publish the terminal marker and the replay TTL atomically.
var appendNodeEvent = redis.NewScript(`
 local n=redis.call("llen",KEYS[1])
 if n==0 or n<tonumber(ARGV[1]) then return 0 end
 if n==tonumber(ARGV[1]) then
   redis.call("rpush",KEYS[1],ARGV[2])
   redis.call("expire",KEYS[1],ARGV[3])
 end
 return 1`)

type nodeExecutor func(context.Context, *agent.AGUIStream, int64, *agent.DirectToolRequest)

func (a *App) startNodeJob(parent context.Context, key string, uid int64, calls []agent.DirectToolRequest, execute nodeExecutor) error {
	db := a.RDB.RDB
	// Once the full request has passed validation, a page unload during
	// the SQL commit must not leave an accepted job without an executor.
	claimCtx, done := context.WithTimeout(context.WithoutCancel(parent), 10*time.Second)
	claimed, err := a.claimNode(claimCtx, key, calls)
	done()
	if err != nil || !claimed {
		return err
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(parent), 2*time.Hour)
	a.jobs.Add(1)
	go func() {
		defer a.jobs.Done()
		defer cancel()
		stopSignal, requestStop := context.WithCancel(context.Background())
		defer requestStop()
		go func() {
			ticker := time.NewTicker(time.Second)
			defer ticker.Stop()
			for tick := 1; ; tick++ {
				select {
				case <-ctx.Done():
					return
				case <-ticker.C:
					if stopSignal.Err() == nil && db.Exists(ctx, key+":stop").Val() > 0 {
						requestStop()
					}
					if tick%12 != 0 {
						continue
					}
					hb, done := context.WithTimeout(ctx, 5*time.Second)
					stopped, err := a.nodeHeartbeat(hb, key)
					done()
					if err != nil && ctx.Err() == nil {
						log.Printf("canvas heartbeat %s: %v", key, err)
					}
					if stopped {
						requestStop()
					}
				}
			}
		}()
		var mu sync.Mutex
		var pending []string
		index := 1
		failures := 0
		emit := func(event map[string]any) {
			raw, err := json.Marshal(event)
			if err != nil {
				return
			}
			mu.Lock()
			defer mu.Unlock()
			if event["type"] == "TOOL_CALL_RESULT" && event["error"] != nil && event["error"] != "" {
				failures++
			}
			pending = append(pending, string(raw))
			final := event["type"] == "RUN_FINISHED"
			for tries := 0; len(pending) > 0; {
				terminal := ""
				if final && len(pending) == 1 {
					switch {
					case ctx.Err() != nil:
						terminal = "timed_out"
					case failures == 0:
						terminal = "succeeded"
					case stopSignal.Err() != nil:
						terminal = "stopped"
					case failures < len(calls):
						terminal = "partial"
					default:
						terminal = "failed"
					}
				}
				writer, done := context.WithTimeout(context.Background(), 5*time.Second)
				err := a.appendNode(writer, key, index, pending[0], terminal)
				done()
				if err != nil {
					if !final || tries >= 4 {
						log.Printf("node job event pending %s #%d: %v", key, index, err)
						return
					}
					tries++
					time.Sleep(time.Second)
					continue
				}
				pending[0] = ""
				pending = pending[1:]
				index++
			}
		}
		first := calls[0]
		attribute, _ := first.Args["attribute_spec"].(string)
		share := first.ToolName == "reference_transfer" && len(calls) > 1 && attribute == "" && first.Args["analyze"] != false
		run := func(i int) {
			c := &calls[i]
			stream := agent.NewSinkStream(func(ev map[string]any) {
				if share && i == 0 && ev["type"] == "TOOL_CALL_RESULT" {
					result, _ := ev["result"].(map[string]any)
					analysis, _ := result["analysis"].(map[string]any)
					ref, _ := first.Args["reference"].(string)
					for _, next := range calls[1:] {
						if ref == "" || next.Args["reference"] != ref || analysis["attribute_spec"] == nil {
							continue
						}
						next.Args["attribute_spec"] = analysis["attribute_spec"]
						next.Args["ignore"] = analysis["ignore"]
						next.Args["reference_crop_url"] = result["reference_crop_url"]
					}
				}
				switch ev["type"] {
				case "TOOL_CALL_START", "TOOL_CALL_ARGS", "TOOL_CALL_PROGRESS", "TOOL_CALL_RESULT", "CUSTOM":
					emit(ev)
				}
			})
			defer stream.Close()
			defer func() {
				if recover() != nil {
					log.Printf("node job panic: %s", key)
					stream.ToolCallResult(c.ToolCallID, c.ToolName, nil, "后台执行异常")
				}
			}()
			if ctx.Err() != nil {
				stream.ToolCallResult(c.ToolCallID, c.ToolName, nil, "后台任务已超过两小时，请先检查生成记录")
				return
			}
			if stopSignal.Err() != nil || db.Exists(ctx, key+":stop").Val() > 0 {
				requestStop()
				stream.ToolCallResult(c.ToolCallID, c.ToolName, nil, "已停止")
				return
			}
			if i > 0 {
				if code, _ := a.RDB.AllowAIRateLimit(ctx, uid, a.Cfg.AIRateLimitMin, a.Cfg.AIRateLimitHour); code != "" {
					stream.ToolCallResult(c.ToolCallID, c.ToolName, nil, code)
					return
				}
			}
			callCtx, stop, release := rustai.WithJobStop(ctx)
			defer release()
			detachStop := context.AfterFunc(stopSignal, stop)
			defer detachStop()
			callCtx = rustai.WithJobObserver(callCtx, func(id string) { a.attachGatewayJob(key, c.ToolCallID, id) })
			execute(callCtx, stream, uid, c)
		}
		var wg sync.WaitGroup
		slots := make(chan struct{}, 3)
		for i := range calls {
			if share && i == 0 {
				run(i)
				continue
			}
			slots <- struct{}{}
			wg.Add(1)
			go func() { defer wg.Done(); defer func() { <-slots }(); run(i) }()
		}
		wg.Wait()
		emit(map[string]any{"type": "RUN_FINISHED"})
	}()
	return nil
}

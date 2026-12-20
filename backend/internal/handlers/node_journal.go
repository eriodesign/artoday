package handlers

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"time"

	"creator-backend/internal/agent"
	"github.com/go-sql-driver/mysql"
)

// Only IDs and tool names are needed to close unfinished calls. Never persist
// a request body, API key or application context in the submission record.
type nodeCall struct {
	ID   string `json:"toolCallId"`
	Name string `json:"toolName"`
}

func (a *App) claimNode(ctx context.Context, key string, calls []agent.DirectToolRequest) (bool, error) {
	cache := a.RDB.RDB
	if a.DB == nil {
		n, err := claimNodeJob.Run(ctx, cache, []string{key}, int(nodeLease.Seconds())).Int()
		return n == 1, err
	}
	// Requests first accepted by a pre-upgrade process are still replayable.
	if n, err := cache.Exists(ctx, key).Result(); err != nil || n > 0 {
		return false, err
	}
	ids := make([]nodeCall, len(calls))
	for i, c := range calls {
		ids[i] = nodeCall{c.ToolCallID, c.ToolName}
	}
	raw, err := json.Marshal(ids)
	if err != nil {
		return false, err
	}
	_, err = a.DB.ExecContext(ctx, `INSERT INTO ai_canvas_jobs(job_key,calls,gateway_jobs,created_at,heartbeat_at)
        VALUES(?,?,JSON_ARRAY(),UTC_TIMESTAMP(6),UTC_TIMESTAMP(6))`, key, string(raw))
	var duplicate *mysql.MySQLError
	if errors.As(err, &duplicate) && duplicate.Number == 1062 {
		return false, nil
	}
	return err == nil, err
}

func (a *App) attachGatewayJob(key, callID, id string) {
	if a.DB == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	_, err := a.DB.ExecContext(ctx, `UPDATE ai_canvas_jobs SET gateway_jobs=JSON_ARRAY_APPEND(gateway_jobs,'$',JSON_OBJECT('call',?,'job',?))
        WHERE job_key=? AND status='running'`, callID, id, key)
	if err != nil {
		log.Printf("canvas gateway id %s %s %s: %v", key, callID, id, err)
	}
}

// Lock the cursor and commit the event and terminal state together. Repeating
// an acknowledged or uncertain append can never move the cursor backwards.
func (a *App) appendNode(ctx context.Context, key string, seq int, data, terminal string) error {
	if a.DB == nil {
		ttl := nodeLease
		if terminal != "" {
			ttl = nodeRetention
		}
		ok, err := appendNodeEvent.Run(ctx, a.RDB.RDB, []string{key}, seq, data, int(ttl.Seconds())).Int()
		if err != nil {
			return err
		}
		if ok != 1 {
			return errors.New("node lease lost")
		}
		return nil
	}
	tx, err := a.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var prev int
	var status string
	if err = tx.QueryRowContext(ctx, `SELECT last_event,status FROM ai_canvas_jobs WHERE job_key=? FOR UPDATE`, key).Scan(&prev, &status); err != nil {
		return err
	}
	if prev >= seq {
		return nil
	}
	if prev+1 != seq || status != "running" {
		return fmt.Errorf("invalid cursor %d (%s)", prev, status)
	}
	if _, err = tx.ExecContext(ctx, `INSERT INTO ai_canvas_job_events(job_key,seq,event_data) VALUES(?,?,?)`, key, seq, data); err != nil {
		return err
	}
	if terminal == "" {
		_, err = tx.ExecContext(ctx, `UPDATE ai_canvas_jobs SET last_event=?, heartbeat_at=UTC_TIMESTAMP(6) WHERE job_key=?`, seq, key)
	} else {
		_, err = tx.ExecContext(ctx, `UPDATE ai_canvas_jobs SET last_event=?, status=?, finished_at=UTC_TIMESTAMP(6), heartbeat_at=UTC_TIMESTAMP(6) WHERE job_key=?`, seq, terminal, key)
	}
	if err != nil {
		return err
	}
	return tx.Commit()
}

func (a *App) readNode(ctx context.Context, key string, cursor int64) ([]string, bool, error) {
	if a.DB != nil {
		// A single snapshot distinguishes no new events from a missing job.
		rows, err := a.DB.QueryContext(ctx, `SELECT e.event_data FROM ai_canvas_jobs j
            LEFT JOIN ai_canvas_job_events e ON e.job_key=j.job_key AND e.seq>?
            WHERE j.job_key=? ORDER BY e.seq LIMIT 100`, cursor, key)
		if err != nil {
			return nil, false, err
		}
		defer rows.Close()
		events := []string{}
		found := false
		for rows.Next() {
			found = true
			var val sql.NullString
			if err = rows.Scan(&val); err != nil {
				return nil, false, err
			}
			if val.Valid {
				events = append(events, val.String)
			}
		}
		if found || rows.Err() != nil {
			return events, found, rows.Err()
		}
	}
	// Redis-only records from the previous release have an "accepted" marker
	// at index zero and expire naturally after seven days.
	db := a.RDB.RDB
	events, err := db.LRange(ctx, key, cursor+1, cursor+100).Result()
	if err != nil || len(events) > 0 {
		return events, len(events) > 0, err
	}
	n, err := db.Exists(ctx, key).Result()
	return events, n > 0, err
}

func (a *App) stopNode(ctx context.Context, key string) error {
	if a.DB != nil {
		if _, err := a.DB.ExecContext(ctx, `UPDATE ai_canvas_jobs SET stop_requested_at=COALESCE(stop_requested_at,UTC_TIMESTAMP(6))
            WHERE job_key=? AND status='running'`, key); err != nil {
			return err
		}
	}
	// Also covers stop-before-POST and legacy workers.
	err := a.RDB.RDB.Set(ctx, key+":stop", 1, 2*time.Hour).Err()
	if err != nil && a.DB != nil {
		var stopped bool
		if a.DB.QueryRowContext(ctx, `SELECT stop_requested_at IS NOT NULL OR status!='running' FROM ai_canvas_jobs WHERE job_key=?`, key).Scan(&stopped) == nil && stopped {
			return nil
		}
	}
	return err
}

func (a *App) nodeHeartbeat(ctx context.Context, key string) (bool, error) {
	if a.DB == nil {
		return false, renewNodeLease.Run(ctx, a.RDB.RDB, []string{key}, int(nodeLease.Seconds())).Err()
	}
	_, err := a.DB.ExecContext(ctx, `UPDATE ai_canvas_jobs SET heartbeat_at=UTC_TIMESTAMP(6) WHERE job_key=? AND status='running'`, key)
	if err != nil {
		return false, err
	}
	var stopped bool
	err = a.DB.QueryRowContext(ctx, `SELECT stop_requested_at IS NOT NULL OR status!='running' FROM ai_canvas_jobs WHERE job_key=?`, key).Scan(&stopped)
	return stopped, err
}

// A worker that vanished must not leave the browser spinning forever. Never
// run its tool a second time: the remote job may have already been billed.
func (a *App) closeStaleNode(ctx context.Context, key string) error {
	tx, err := a.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var raw []byte
	var seq int
	var stopped bool
	err = tx.QueryRowContext(ctx, `SELECT calls,last_event,stop_requested_at IS NOT NULL FROM ai_canvas_jobs
        WHERE job_key=? AND status='running' AND heartbeat_at < UTC_TIMESTAMP(6)-INTERVAL 5 MINUTE FOR UPDATE`, key).Scan(&raw, &seq, &stopped)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	var calls []nodeCall
	if err = json.Unmarshal(raw, &calls); err != nil {
		return err
	}
	rows, err := tx.QueryContext(ctx, `SELECT JSON_UNQUOTE(JSON_EXTRACT(event_data,'$.toolCallId')) FROM ai_canvas_job_events
        WHERE job_key=? AND JSON_UNQUOTE(JSON_EXTRACT(event_data,'$.type'))='TOOL_CALL_RESULT'`, key)
	if err != nil {
		return err
	}
	done := map[string]bool{}
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		done[id] = true
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return err
	}
	appendEvent := func(event map[string]any) error {
		data, err := json.Marshal(event)
		if err != nil {
			return err
		}
		seq++
		_, err = tx.ExecContext(ctx, `INSERT INTO ai_canvas_job_events(job_key,seq,event_data) VALUES(?,?,?)`, key, seq, string(data))
		return err
	}
	status, msg := "interrupted", "后台任务进度中断，请先检查素材库和生成记录，避免重复提交"
	if stopped {
		status, msg = "stopped", "已请求停止，请检查已提交任务的生成记录"
	}
	for _, c := range calls {
		if done[c.ID] {
			continue
		}
		if err = appendEvent(map[string]any{"type": "TOOL_CALL_RESULT", "toolCallId": c.ID, "toolName": c.Name, "error": msg}); err != nil {
			return err
		}
	}
	if err = appendEvent(map[string]any{"type": "RUN_FINISHED"}); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `UPDATE ai_canvas_jobs SET status=?,last_event=?,finished_at=UTC_TIMESTAMP(6) WHERE job_key=?`, status, seq, key); err != nil {
		return err
	}
	return tx.Commit()
}

func (a *App) sweepNodes(ctx context.Context) error {
	rows, err := a.DB.QueryContext(ctx, `SELECT job_key FROM ai_canvas_jobs WHERE status='running'
        AND heartbeat_at < UTC_TIMESTAMP(6)-INTERVAL 5 MINUTE ORDER BY heartbeat_at LIMIT 100`)
	if err != nil {
		return err
	}
	var keys []string
	for rows.Next() {
		var k string
		if err = rows.Scan(&k); err != nil {
			rows.Close()
			return err
		}
		keys = append(keys, k)
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return err
	}
	for _, k := range keys {
		if err = a.closeStaleNode(ctx, k); err != nil {
			return err
		}
	}
	_, err = a.DB.ExecContext(ctx, `DELETE FROM ai_canvas_jobs WHERE finished_at < UTC_TIMESTAMP(6)-INTERVAL 7 DAY ORDER BY finished_at LIMIT 200`)
	return err
}

func (a *App) SweepCanvasJobs(ctx context.Context) {
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for {
		step, cancel := context.WithTimeout(ctx, 30*time.Second)
		err := a.sweepNodes(step)
		cancel()
		if err != nil && ctx.Err() == nil {
			log.Printf("canvas sweep: %v", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

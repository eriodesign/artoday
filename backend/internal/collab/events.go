package collab

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
	"github.com/redis/go-redis/v9"
)

func channel(team int64) string { return fmt.Sprintf("creator:team:%d", team) }
func (s *session) signal() {
	if s.Cache == nil || s.Cache.RDB == nil {
		return
	}
	ctx, cancel := context.WithTimeout(s.ctx, 180*time.Millisecond)
	defer cancel()
	kind := s.invalidation
	if kind == "" {
		kind = "refresh"
	}
	_ = s.Cache.RDB.Publish(ctx, channel(s.team), kind).Err()
}

func (s *session) event(wid int64, kind, detail string, target int64, recipients ...int64) error {
	id, err := s.insert(`INSERT INTO ai_work_events(team_id,work_id,actor_id,kind,detail,target_id,agent) VALUES(?,?,?,?,?,?,?)`, s.team, nullID(wid), nullID(s.uid), kind, shorten(detail, 500), nullID(target), s.agent)
	if err != nil {
		return err
	}
	s.changed = true
	s.invalidation = ""
	for _, uid := range recipients {
		if uid == 0 || uid == s.uid {
			continue
		}
		if err = s.exec(`INSERT IGNORE INTO ai_notifications(team_id,user_id,event_id)
    SELECT ?,?,? FROM ai_teams t WHERE t.id=? AND (t.owner_id=? OR EXISTS(SELECT 1 FROM ai_team_members WHERE team_id=t.id AND user_id=? AND role IN ('editor','viewer')))`,
			s.team, uid, id, s.team, uid, uid); err != nil {
			return err
		}
	}
	return nil
}

const eventFields = `e.id,e.work_id,e.actor_id,e.kind,e.detail,e.agent,e.target_id,e.created_at`

func (s *session) timeline(r *http.Request) (any, error) {
	limit, off := page(r)
	return s.list("SELECT "+eventFields+" FROM ai_work_events e WHERE e.team_id=? AND e.work_id=? ORDER BY e.id DESC LIMIT ? OFFSET ?", s.team, pathID(r), limit, off)
}

// Work notices remain scoped to the active team. Image conversations also
// follow their recipients into other workspaces. Recheck the original team
// and enterprise role before displaying a title, message, or unread count.
const noticeJoins = ` ai_notifications n JOIN ai_work_events e ON e.id=n.event_id AND e.team_id=n.team_id
 LEFT JOIN ai_work_items w ON w.id=e.work_id AND w.team_id=e.team_id
 LEFT JOIN ai_image_feedback i ON e.kind LIKE 'image.%' AND i.id=e.target_id AND i.team_id=e.team_id
 LEFT JOIN ai_flow_runs f ON f.id=i.run_id
 LEFT JOIN users u ON u.id=e.actor_id
 JOIN ai_teams t ON t.id=n.team_id
 JOIN ai_enterprise_accounts a ON a.user_id=n.user_id AND a.enterprise_id=t.enterprise_id AND a.removed_at IS NULL `

const noticeScope = ` WHERE n.user_id=? AND ((w.id IS NOT NULL AND n.team_id=?) OR
    (f.id IS NOT NULL AND (n.team_id=? OR ?) AND
      (t.owner_id=n.user_id OR (EXISTS(SELECT 1 FROM ai_team_members m WHERE m.team_id=t.id AND m.user_id=n.user_id AND m.role IN ('viewer','editor'))
        AND (a.role<>'manager' OR ` + NotManagerHome + `))) AND (f.user_id=n.user_id OR a.role='manager')))`

func (s *session) noticeArgs(r *http.Request) []any {
	return []any{s.uid, s.team, s.team, r.URL.Query().Get("images") == "all" && strings.TrimSpace(s.Config.WorkspaceCollab) == "*"}
}

func (s *session) notifications(r *http.Request) (any, error) {
	limit, off := page(r)
	var unread int
	args := s.noticeArgs(r)
	from := " FROM " + noticeJoins + noticeScope
	if err := s.row("SELECT COUNT(*)"+from+" AND n.read_at IS NULL", args...).Scan(&unread); err != nil {
		return nil, err
	}
	if r.URL.Query().Get("unread") == "1" {
		from += " AND n.read_at IS NULL"
	}
	list, err := s.list(`SELECT n.id,n.team_id,n.read_at,e.work_id,e.actor_id,u.name actor_name,e.kind,e.detail,e.target_id,e.created_at,
       COALESCE(w.title,f.title) title,i.run_id,i.image_key,i.image_number`+from+" ORDER BY n.id DESC LIMIT ? OFFSET ?", append(args, limit, off)...)
	return object{"unread": unread, "items": list}, err
}
func (s *session) readNotifications(r *http.Request) (any, error) {
	var in struct {
		All bool
		ID  pubid.ID
	}
	if err := body(r, &in); err != nil {
		return nil, err
	}
	if !in.All && in.ID == 0 {
		return nil, missing
	}
	err := s.exec("UPDATE "+noticeJoins+" SET n.read_at=NOW()"+noticeScope+" AND n.read_at IS NULL AND (? OR n.id=?)", append(s.noticeArgs(r), in.All, in.ID)...)
	return true, err
}

// The event stream contains invalidations only. Clients always reload data using
// normal authenticated APIs. MySQL backs replay when Redis is unavailable.
func (a *Service) stream(w http.ResponseWriter, r *http.Request) {
	s := a.request(r)
	if err := s.authenticate(); err != nil {
		WriteError(w, err)
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		httpx.Error(w, "stream_unavailable", 503)
		return
	}
	var last int64
	maxID := func() int64 {
		var id int64
		_ = s.row("SELECT COALESCE(MAX(id),0) FROM ai_work_events WHERE team_id=?", s.team).Scan(&id)
		return id
	}
	last = maxID()
	after, err := strconv.ParseInt(r.URL.Query().Get("after"), 10, 64)
	if err == nil && after > 0 && after < last {
		last = after
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	send := func(kind string) bool {
		_, err := fmt.Fprintf(w, "id: %d\ndata: %s\n\n", last, encoded(object{"cursor": strconv.FormatInt(last, 10), "kind": kind, "role": s.role}))
		flusher.Flush()
		return err == nil
	}
	if !send("snapshot") {
		return
	}
	tick := time.NewTicker(3 * time.Second)
	defer tick.Stop()
	// Bound a connection's lifetime so account and JWT checks are renewed.
	end := time.NewTimer(4 * time.Minute)
	defer end.Stop()
	wake := make(chan string, 16)
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	if a.Cache != nil && a.Cache.RDB != nil {
		sub := a.Cache.RDB.Subscribe(ctx, channel(s.team))
		defer sub.Close()
		go func() {
			for {
				msg, err := sub.ReceiveMessage(ctx)
				if err != nil {
					return
				}
				select {
				case wake <- msg.Payload:
				case <-ctx.Done():
					return
				}
			}
		}()
	}
	since := time.Now()
	for {
		forced := ""
		select {
		case <-ctx.Done():
			return
		case <-end.C:
			return
		case forced = <-wake:
		case <-tick.C:
		}
		if s.authenticate() != nil {
			send("revoked")
			return
		}
		newest := maxID()
		if newest > last || forced != "" {
			if (newest > last && forced != "membership") || len(forced) > 64 {
				forced = "refresh"
			}
			last = newest
			if !send(forced) {
				return
			}
			since = time.Now()
		} else {
			var one int
			running := s.row("SELECT 1 FROM ai_flow_runs WHERE team_id=? AND status IN ('running','queued') LIMIT 1", s.team).Scan(&one) == nil
			if running || time.Since(since) > 14*time.Second {
				kind := "heartbeat"
				if running {
					kind = "run.progress"
				}
				if !send(kind) {
					return
				}
				since = time.Now()
			}
		}
	}
}

type activityEntry struct {
	Work     pubid.ID `json:"work_id"`
	User     pubid.ID `json:"user_id"`
	Instance pubid.ID `json:"instance_id"`
	State    string   `json:"state"`
	At       int64    `json:"at"`
}

func (s *session) presence(r *http.Request) (any, error) {
	var in struct {
		State    string
		Session  string
		Instance pubid.ID `json:"instance_id"`
	}
	if err := body(r, &in); err != nil {
		return nil, err
	}
	if !requestKey.MatchString(in.Session) || in.State != "viewing" && in.State != "editing" && in.State != "away" && in.State != "offline" {
		return nil, invalid("无效的活动状态")
	}
	w, err := s.work(pathID(r))
	if err != nil {
		return nil, err
	}
	if in.State == "editing" && s.role == "viewer" {
		return nil, denied
	}
	if in.Instance > 0 {
		var one int
		if s.row("SELECT 1 FROM ai_work_instances WHERE id=? AND work_id=?", in.Instance, w.id).Scan(&one) != nil {
			return nil, missing
		}
	}
	if s.Cache == nil || s.Cache.RDB == nil {
		return false, nil
	}
	cache := s.Cache.RDB
	ctx, cancel := context.WithTimeout(s.ctx, 300*time.Millisecond)
	defer cancel()
	key := channel(s.team) + ":presence"
	field := fmt.Sprintf("%d:%s", s.uid, in.Session)
	now := time.Now().UnixMilli()
	data := activityEntry{pubid.ID(w.id), pubid.ID(s.uid), in.Instance, in.State, now}
	previous, _ := cache.HGet(ctx, key, field).Result()
	pipe := cache.TxPipeline()
	if in.State == "offline" {
		pipe.HDel(ctx, key, field)
		pipe.ZRem(ctx, key+":expiry", field)
	} else {
		pipe.HSet(ctx, key, field, encoded(data))
		pipe.Expire(ctx, key, 100*time.Second)
		pipe.ZAdd(ctx, key+":expiry", redis.Z{Score: float64(now), Member: field})
		pipe.Expire(ctx, key+":expiry", 100*time.Second)
	}
	_, err = pipe.Exec(ctx)
	var old activityEntry
	s.changed = err == nil && (json.Unmarshal([]byte(previous), &old) != nil || old.Work != data.Work || old.Instance != data.Instance || old.State != data.State)
	s.invalidation = "presence." + pubid.Encode(w.id)
	return err == nil, nil
}

func (s *session) presenceEntries() []activityEntry {
	entries := []activityEntry{}
	if s.Cache != nil && s.Cache.RDB != nil {
		ctx, cancel := context.WithTimeout(s.ctx, 400*time.Millisecond)
		defer cancel()
		cache := s.Cache.RDB
		key := channel(s.team) + ":presence"
		cutoff := time.Now().Add(-90 * time.Second).UnixMilli()
		// Remove expired tabs atomically, without racing renewed heartbeats.
		_ = cache.Eval(ctx, `local dead=redis.call('ZRANGEBYSCORE',KEYS[2],'-inf',ARGV[1],'LIMIT',0,200)
   for _,k in ipairs(dead) do redis.call('ZREM',KEYS[2],k);redis.call('HDEL',KEYS[1],k) end
   return #dead`, []string{key, key + ":expiry"}, cutoff).Err()
		values, _ := cache.HVals(ctx, key).Result()
		for _, raw := range values {
			var a activityEntry
			if json.Unmarshal([]byte(raw), &a) == nil && a.At > cutoff {
				entries = append(entries, a)
			}
		}
	}
	if len(entries) == 0 {
		return entries
	}
	// A departed member's Redis TTL is not an authorization grant.
	rows, err := s.list("SELECT user_id FROM ("+roster+") u", s.team, s.team)
	if err != nil {
		return []activityEntry{}
	}
	valid := map[int64]bool{}
	for _, m := range rows {
		valid[pubid.FromAny(m["user_id"])] = true
	}
	live := entries[:0]
	for _, v := range entries {
		if valid[v.User.Int64()] {
			live = append(live, v)
		}
	}
	return live
}

func (s *session) peers(r *http.Request) (any, error) {
	w, err := s.work(pathID(r))
	if err != nil {
		return nil, err
	}
	result := []activityEntry{}
	for _, a := range s.presenceEntries() {
		if a.Work.Int64() == w.id {
			result = append(result, a)
		}
	}
	return result, nil
}

func (s *session) activity(r *http.Request) (any, error) {
	entries := s.presenceEntries()
	// One bounded query for the recent assignment and workload of every member.
	q, args, err := s.filter(r)
	if err != nil {
		return nil, err
	}
	list, err := s.list(`WITH recent AS (SELECT w.id, w.assignee_id,
 ROW_NUMBER() OVER (PARTITION BY w.assignee_id ORDER BY w.status NOT IN ('done','archived') DESC,w.updated_at DESC,w.id DESC) AS rn,
 COUNT(IF(w.status NOT IN ('done','archived'),1,NULL)) OVER(PARTITION BY w.assignee_id) AS open_count,
 COUNT(IF(w.completed_at>=CURDATE(),1,NULL)) OVER(PARTITION BY w.assignee_id) AS today_count
 FROM ai_work_items w`+q+`)
 SELECT w.id,w.assignee_id,w.title,w.status,w.blocker,w.updated_at,w.due_at,r.open_count,r.today_count,
 f.status run_status,f.done_count,f.total,f.failed_count,i.label,
 (SELECT MAX(d.updated_at) FROM ai_work_instances a JOIN ai_work_drafts d ON d.instance_id=a.id AND d.branch_user=0 WHERE a.work_id=w.id) saved_at
 FROM recent r JOIN ai_work_items w ON w.id=r.id LEFT JOIN ai_flow_runs f ON f.id=w.latest_run_id
 LEFT JOIN ai_work_instances i ON i.id=(SELECT x.id FROM ai_work_instances x
   LEFT JOIN ai_work_drafts d ON d.instance_id=x.id AND d.branch_user=0
   WHERE x.work_id=w.id ORDER BY d.updated_at DESC,x.id LIMIT 1)
 WHERE r.rn=1 ORDER BY w.updated_at DESC`, args...)
	if err != nil {
		return nil, err
	}
	// A report may currently be assisting someone outside their reporting line.
	// Scope sessions by actor, and keep the workload counts scoped by assignee.
	actorFilter := ""
	var actors []int64
	if r.URL.Query().Get("reports") != "" {
		actors, err = s.reportFilter(r)
		if err != nil {
			return nil, err
		}
		allowed := map[int64]bool{}
		for _, id := range actors {
			allowed[id] = true
		}
		scoped := entries[:0]
		for _, entry := range entries {
			if allowed[entry.User.Int64()] {
				scoped = append(scoped, entry)
			}
		}
		entries = scoped
		copyReq := r.Clone(s.ctx)
		params := copyReq.URL.Query()
		params.Del("reports")
		copyReq.URL.RawQuery = params.Encode()
		q, args, err = s.filter(copyReq)
		if err != nil {
			return nil, err
		}
		actorFilter = " AND 0"
		if len(actors) > 0 {
			actorFilter = " AND f.user_id IN (" + placeholders(len(actors)) + ")"
		}
	}
	active, err := s.list(`SELECT f.user_id,f.work_id,f.status,f.total,f.done_count,f.failed_count,w.title,w.status AS work_status,w.blocker,i.label,
 (SELECT MAX(d.updated_at) FROM ai_work_drafts d WHERE d.instance_id=i.id AND d.branch_user=0) saved_at
 FROM ai_flow_runs f JOIN ai_work_items w ON w.id=f.work_id AND w.team_id=f.team_id
 JOIN ai_work_versions v ON v.id=f.work_version_id AND v.work_id=w.id
 JOIN ai_work_instances i ON i.id=v.instance_id AND i.work_id=w.id`+q+actorFilter+` AND f.status IN ('running','queued') ORDER BY f.id DESC LIMIT 500`, appendIDs(args, actors)...)
	if err != nil {
		return nil, err
	}
	subjects := []object{}
	if len(entries) > 0 {
		byWork := map[int64]bool{}
		for _, v := range entries {
			byWork[v.Work.Int64()] = true
		}
		ids := []int64{}
		for id := range byWork {
			ids = append(ids, id)
		}
		subjects, err = s.list(`SELECT w.id,w.title,w.status,w.blocker,i.id instance_id,i.label,
 (SELECT MAX(d.updated_at) FROM ai_work_drafts d WHERE d.instance_id=i.id AND d.branch_user=0) saved_at
 FROM ai_work_items w LEFT JOIN ai_work_instances i ON i.work_id=w.id`+q+" AND w.id IN ("+placeholders(len(ids))+")", appendIDs(args, ids)...)
	}
	allowed := map[int64]bool{}
	for _, row := range subjects {
		allowed[pubid.FromAny(row["id"])] = true
	}
	filtered := entries[:0]
	for _, v := range entries {
		if allowed[v.Work.Int64()] {
			filtered = append(filtered, v)
		}
	}
	return object{"sessions": filtered, "members": list, "active_runs": active, "subjects": subjects}, err
}

func (a *Service) dueSoon(ctx context.Context, after int64) int64 {
	const batch = 250
	rows, err := a.DB.QueryContext(ctx, `SELECT id,team_id FROM ai_work_items WHERE id>? AND due_notified_at IS NULL AND due_at IS NOT NULL AND due_at<=DATE_ADD(NOW(),INTERVAL 1 DAY) AND status NOT IN ('done','archived') ORDER BY id LIMIT ?`, after, batch)
	if err != nil {
		return after
	}
	type task struct{ id, team int64 }
	tasks := []task{}
	for rows.Next() {
		var t task
		if rows.Scan(&t.id, &t.team) == nil {
			tasks = append(tasks, t)
		}
	}
	rows.Close()
	for _, t := range tasks {
		if !Enabled(a.Config, t.team) {
			continue
		}
		func() {
			tx, err := a.DB.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelReadCommitted})
			if err != nil {
				return
			}
			defer tx.Rollback()
			s := session{Service: a, ctx: ctx, db: tx, team: t.team, write: true}
			res, err := tx.ExecContext(ctx, "UPDATE ai_work_items SET due_notified_at=NOW() WHERE id=? AND due_notified_at IS NULL AND due_at<=DATE_ADD(NOW(),INTERVAL 1 DAY) AND status NOT IN ('done','archived')", t.id)
			if err != nil {
				return
			}
			if n, _ := res.RowsAffected(); n == 0 {
				return
			}
			w, err := s.work(t.id)
			if err != nil {
				return
			}
			recipients := []int64{w.assignee}
			rows, err := tx.QueryContext(ctx, `SELECT user_id FROM ai_team_group_members WHERE group_id=? AND team_id=? AND is_lead=1
 UNION SELECT owner_id FROM ai_teams WHERE id=?
 UNION SELECT manager_id FROM ai_team_members WHERE team_id=? AND user_id=? AND manager_id IS NOT NULL`, w.group, t.team, t.team, t.team, w.assignee)
			if err != nil {
				return
			}
			for rows.Next() {
				var uid int64
				if rows.Scan(&uid) == nil {
					recipients = append(recipients, uid)
				}
			}
			rows.Close()
			if s.event(w.id, "work.due", "", 0, recipients...) == nil && tx.Commit() == nil {
				s.signal()
			}
		}()
	}
	if len(tasks) == batch {
		return tasks[batch-1].id
	}
	return 0
}

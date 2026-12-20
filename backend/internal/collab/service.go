// Package collab owns team work, independent of the execution and credit ledger.
package collab

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"creator-backend/internal/config"
	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
	"creator-backend/internal/redisx"
	"creator-backend/internal/storage"
	"github.com/go-sql-driver/mysql"
)

type Service struct {
	DB             *sql.DB
	Cache          *redisx.Client
	Files          *storage.Service
	Config         *config.Config
	TalentPreviews func(context.Context, int64, int64) []string
}

// Existing installations can enable selected workspaces before a full rollout.
func Enabled(cfg *config.Config, team int64) bool {
	if team <= 0 || cfg == nil {
		return false
	}
	value := strings.TrimSpace(cfg.WorkspaceCollab)
	if value == "" {
		switch strings.ToLower(strings.TrimSpace(cfg.AppEnv)) {
		case "local", "development", "test":
			return true
		}
		return false
	}
	if value == "*" {
		return true
	}
	for _, v := range strings.Split(value, ",") {
		if n, ok := pubid.Parse(strings.TrimSpace(v)); ok && n == team {
			return true
		}
	}
	return false
}

type database interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}
type object = map[string]any
type session struct {
	*Service
	db               database
	ctx              context.Context
	team, uid, owner int64
	role             string
	write            bool
	agent            string
	invalidation     string
	changed          bool
	lines            reportingLines
}
type apiError struct {
	code    int
	message string
	data    any
}

func (e *apiError) Error() string { return e.message }

var (
	missing = &apiError{404, "工作不存在或已失去访问权限", nil}
	denied  = &apiError{403, "没有执行此操作的权限", nil}
	stale   = &apiError{409, "内容已经更新，请刷新后再试", nil}
)

func invalid(msg string) error { return &apiError{422, msg, nil} }
func WriteError(w http.ResponseWriter, err error) {
	var e *apiError
	var my *mysql.MySQLError
	switch {
	case errors.As(err, &e):
		httpx.Error(w, e.message, e.code, e.data)
	case errors.Is(err, sql.ErrNoRows):
		httpx.Error(w, missing.message, 404)
	case errors.As(err, &my) && (my.Number == 1062 || my.Number == 1213 || my.Number == 1205):
		httpx.Error(w, "记录重复或刚被修改，请刷新后再试", 409)
	default:
		if !errors.Is(err, context.Canceled) {
			log.Printf("[collab] %T: %.160s", err, err.Error())
		}
		httpx.Error(w, "协作服务暂时不可用，请稍后重试", 500)
	}
}
func body(r *http.Request, dst any) error {
	data, err := io.ReadAll(io.LimitReader(r.Body, 4<<20+1))
	if err != nil || len(data) > 4<<20 || json.Unmarshal(data, dst) != nil {
		return invalid("请检查提交内容或缩小附件")
	}
	return nil
}
func nullID(id int64) any {
	if id > 0 {
		return id
	}
	return nil
}
func encoded(v any) string { b, _ := json.Marshal(v); return string(b) }
func validText(v string, n int) bool {
	return strings.TrimSpace(v) != "" && utf8.RuneCountInString(v) <= n
}
func shorten(v string, n int) string {
	r := []rune(v)
	if len(r) > n {
		return string(r[:n])
	}
	return v
}
func pathID(r *http.Request) int64                    { return httpx.PathInt64(r, "id") }
func (s *session) row(q string, args ...any) *sql.Row { return s.db.QueryRowContext(s.ctx, q, args...) }
func (s *session) exec(q string, args ...any) error {
	_, err := s.db.ExecContext(s.ctx, q, args...)
	return err
}
func (s *session) insert(q string, args ...any) (int64, error) {
	result, err := s.db.ExecContext(s.ctx, q, args...)
	if err != nil {
		return 0, err
	}
	return result.LastInsertId()
}
func (s *session) lock() string {
	if s.write {
		return " FOR UPDATE"
	}
	return ""
}

// Project explicit SELECT lists only. IDs always leave the service in public form.
// JSON columns have a _json suffix, numbers use their database column type.
func (s *session) list(q string, args ...any) ([]object, error) {
	rows, err := s.db.QueryContext(s.ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	cols, err := rows.ColumnTypes()
	if err != nil {
		return nil, err
	}
	result := []object{}
	for rows.Next() {
		vals := make([]sql.RawBytes, len(cols))
		ptr := make([]any, len(cols))
		for i := range cols {
			ptr[i] = &vals[i]
		}
		if err := rows.Scan(ptr...); err != nil {
			return nil, err
		}
		m := object{}
		for i, col := range cols {
			k := col.Name()
			v := vals[i]
			key := strings.TrimSuffix(k, "_json")
			if v == nil {
				m[key] = nil
				continue
			}
			switch {
			case strings.HasSuffix(k, "_json"):
				if !json.Valid(v) {
					return nil, fmt.Errorf("invalid stored %s", k)
				}
				m[key] = json.RawMessage(append([]byte(nil), v...))
			case k == "id" || strings.HasSuffix(k, "_id") && k != "app_id":
				n, err := strconv.ParseInt(string(v), 10, 64)
				if err != nil {
					return nil, err
				}
				m[key] = pubid.Of(n)
			case strings.Contains(col.DatabaseTypeName(), "INT"):
				n, err := strconv.ParseInt(string(v), 10, 64)
				if err != nil {
					return nil, err
				}
				m[key] = n
			default:
				m[key] = string(v)
			}
		}
		result = append(result, m)
	}
	return result, rows.Err()
}
func (s *session) one(q string, args ...any) (object, error) {
	x, err := s.list(q, args...)
	if err != nil {
		return nil, err
	}
	if len(x) == 0 {
		return nil, missing
	}
	return x[0], nil
}

func (s *session) authenticate() error {
	// Linking a generation reauthenticates inside its write transaction.
	// A reporting change since the estimate must take effect at that point.
	s.lines = nil
	if !Enabled(s.Config, s.team) || s.uid <= 0 {
		return missing
	}
	q := `SELECT t.owner_id,IF(t.owner_id=? OR e.role='manager','owner',m.role) FROM ai_teams t JOIN users account ON account.id=? AND NOT EXISTS(SELECT 1 FROM ai_bm_suspensions WHERE user_id=account.id)
 JOIN ai_enterprise_accounts e ON e.user_id=account.id AND e.enterprise_id <=> t.enterprise_id AND e.removed_at IS NULL
 LEFT JOIN ai_team_members m ON m.team_id=t.id AND m.user_id=?
 WHERE t.id=? AND (t.owner_id=? OR (m.role IN ('editor','viewer') AND (e.role<>'manager' OR ` + NotManagerHome + `)))`
	if s.write {
		q += " FOR SHARE"
	}
	err := s.row(q, s.uid, s.uid, s.uid, s.team, s.uid).Scan(&s.owner, &s.role)
	if errors.Is(err, sql.ErrNoRows) {
		return missing
	}
	return err
}

// Departed owners retain attribution for their projects but can no longer
// be picked as assignees, reviewers, or collaborators in those workspaces.
func (s *session) activeOwner() bool {
	var n int
	return s.row("SELECT 1 FROM ai_enterprise_accounts WHERE user_id=? AND removed_at IS NULL", s.owner).Scan(&n) == nil
}

func (s *session) isEditor(uid int64) bool {
	if uid == s.owner {
		return s.activeOwner()
	}
	var n int
	return uid > 0 && s.row("SELECT 1 FROM ai_team_members WHERE team_id=? AND user_id=? AND role='editor'", s.team, uid).Scan(&n) == nil
}
func (s *session) member(uid int64) bool {
	if uid == s.owner {
		return s.activeOwner()
	}
	var n int
	return uid > 0 && s.row("SELECT 1 FROM ai_team_members WHERE team_id=? AND user_id=? AND role IN ('editor','viewer')", s.team, uid).Scan(&n) == nil
}
func (s *session) leads(group int64) bool {
	if s.role == "owner" {
		return true
	}
	var n int
	return s.role == "editor" && group > 0 && s.row("SELECT 1 FROM ai_team_group_members WHERE team_id=? AND group_id=? AND user_id=? AND is_lead=1", s.team, group, s.uid).Scan(&n) == nil
}
func (a *Service) request(r *http.Request) *session {
	uid, _ := httpx.AuthedUserID(r)
	team, _ := pubid.Parse(r.Header.Get("X-Workspace-ID"))
	return &session{Service: a, db: a.DB, ctx: r.Context(), team: team, uid: uid}
}

type endpoint func(*session, *http.Request) (any, error)

func (a *Service) handle(fn endpoint) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		s := a.request(r)
		var tx *sql.Tx
		if r.Method != "GET" && r.Pattern != "POST /api/works/{id}/presence" {
			var err error
			tx, err = a.DB.BeginTx(s.ctx, &sql.TxOptions{Isolation: sql.LevelReadCommitted})
			if err != nil {
				WriteError(w, err)
				return
			}
			defer tx.Rollback()
			s.db = tx
			s.write = true
		}
		if err := s.authenticate(); err != nil {
			WriteError(w, err)
			return
		}
		data, err := fn(s, r)
		if err == nil && tx != nil {
			err = tx.Commit()
		}
		if err != nil {
			WriteError(w, err)
			return
		}
		if s.changed {
			s.signal()
		}
		w.Header().Set("Cache-Control", "private, no-store")
		httpx.OK(w, data)
	}
}

func (a *Service) Routes(mux *http.ServeMux) {
	for route, fn := range map[string]endpoint{
		"GET /api/team/templates":                           (*session).templates,
		"GET /api/works/{id}/instances/{instance}/template": (*session).template,
		"GET /api/team/groups":                              (*session).groups,
		"POST /api/team/groups":                             (*session).saveGroup,
		"PUT /api/team/groups/{id}/members":                 (*session).saveGroup,
		"DELETE /api/team/groups/{id}":                      (*session).deleteGroup,
		"GET /api/team/library":                             (*session).library,
		"GET /api/team/space-summary":                       (*session).spaceSummary,
		"GET /api/team/history":                             (*session).history,
		"GET /api/team/history/{id}":                        (*session).historyResult,
		"POST /api/team/history/{id}/feedback":              (*session).imageFeedback,
		"POST /api/team/history/{id}/work":                  (*session).historyWork,
		"GET /api/team/work-links":                          (*session).workLinks,
		"GET /api/campaigns":                                (*session).campaigns,
		"POST /api/campaigns":                               (*session).createCampaign,
		"GET /api/team/dashboard":                           (*session).dashboard,
		"GET /api/team/activity":                            (*session).activity,
		"GET /api/works":                                    (*session).works,
		"POST /api/works":                                   (*session).createWork,
		"GET /api/works/{id}":                               (*session).detail,
		"PATCH /api/works/{id}":                             (*session).patchWork,
		"POST /api/works/{id}/canvas-snapshots":             (*session).canvasSnapshot,
		"GET /api/works/{id}/versions/{version}/canvas":     (*session).canvasVersion,
		"POST /api/works/{id}/instances":                    (*session).addInstance,
		"GET /api/works/{id}/presence":                      (*session).peers,
		"POST /api/works/{id}/presence":                     (*session).presence,
		"GET /api/works/{id}/draft":                         (*session).draft,
		"PUT /api/works/{id}/draft":                         (*session).saveDraft,
		"GET /api/works/{id}/versions":                      (*session).versions,
		"GET /api/works/{id}/versions/{version}":            (*session).version,
		"POST /api/works/{id}/versions":                     (*session).saveVersion,
		"POST /api/works/{id}/versions/{version}/adopt":     (*session).adopt,
		"GET /api/works/{id}/comments":                      (*session).comments,
		"POST /api/works/{id}/comments":                     (*session).comment,
		"PATCH /api/works/{id}/comments/{comment}":          (*session).changeComment,
		"GET /api/works/{id}/reviews":                       (*session).reviews,
		"POST /api/works/{id}/reviews":                      (*session).submitReview,
		"POST /api/works/{id}/reviews/{review}/decisions":   (*session).decide,
		"GET /api/works/{id}/delivery":                      (*session).delivery,
		"GET /api/works/{id}/events":                        (*session).timeline,
		"GET /api/team/assets":                              (*session).assets,
		"POST /api/team/assets":                             (*session).attach,
		"GET /api/notifications":                            (*session).notifications,
		"PATCH /api/notifications/read":                     (*session).readNotifications,
	} {
		mux.HandleFunc(route, a.handle(fn))
	}
	mux.HandleFunc("GET /api/works/{id}/delivery/download", a.download)
	mux.HandleFunc("GET /api/team/events", a.stream)
	mux.HandleFunc("GET /storage/private/team/{team}/{user}/{expires}/{file}", a.file)
}

package handlers

import (
	"context"
	"net/http"
	"strings"

	"creator-backend/internal/collab"
	"creator-backend/internal/pubid"
	"creator-backend/internal/security"
	"github.com/gorilla/websocket"
)

// Browser sockets cannot set an Authorization header. Offer the session as
// a second protocol, never in the URL or as the negotiated protocol.
func (a *App) authorizeRoom(r *http.Request, room string) (int64, func(bool) bool) {
	kind, key, _ := strings.Cut(room, ":")
	id, ok := pubid.Parse(key)
	if !ok {
		return 0, nil
	}
	uid := a.Cfg.MockUserID
	var version int64
	var token string
	if a.Cfg.AuthMode != "mock" {
		for _, p := range websocket.Subprotocols(r) {
			if strings.HasPrefix(p, "auth.") {
				token = strings.TrimPrefix(p, "auth.")
			}
		}
		claims, reason := security.VerifyJWT(a.Cfg.AppKey, token)
		if reason != "" {
			return 0, nil
		}
		uid = pubid.FromAny(claims["sub"])
		ver, _ := claims["ver"].(float64)
		version = int64(ver)
	}
	if uid <= 0 {
		return 0, nil
	}
	return uid, func(write bool) bool {
		ctx := context.Background()
		if a.Cfg.AuthMode != "mock" {
			if _, reason := security.VerifyJWT(a.Cfg.AppKey, token); reason != "" {
				return false
			}
			var current int64
			if a.DB.QueryRowContext(ctx, "SELECT auth_version FROM users WHERE id=?", uid).Scan(&current) != nil || current != version || !a.accountEnabled(ctx, uid) {
				return false
			}
		}
		var one int
		if kind == "workflow" {
			// Run events are server-produced, including for personal accounts.
			return !write && a.DB.QueryRowContext(ctx, `SELECT 1 FROM ai_workflow_runs f JOIN ai_projects p ON p.id=f.project_id
              WHERE f.id=? AND p.user_id=? AND p.deleted_at IS NULL`, id, uid).Scan(&one) == nil
		}
		return a.DB.QueryRowContext(ctx, `SELECT 1 FROM ai_canvases c JOIN ai_projects p ON p.id=c.project_id
            JOIN ai_teams t ON t.id=p.team_id AND t.owner_id=p.user_id
            JOIN ai_enterprise_accounts e ON e.user_id=? AND e.enterprise_id <=> t.enterprise_id AND e.removed_at IS NULL
            LEFT JOIN ai_team_members m ON m.team_id=t.id AND m.user_id=e.user_id
            WHERE c.id=? AND p.deleted_at IS NULL AND (t.owner_id=e.user_id OR ((m.role='editor' OR (NOT ? AND m.role='viewer')) AND (e.role<>'manager' OR `+collab.NotManagerHome+`)))`, uid, id, write).Scan(&one) == nil
	}
}

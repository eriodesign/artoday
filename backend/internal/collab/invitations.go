package collab

import (
	"database/sql"
	"net/http"
	"strings"
)

func (s *session) revokeInvitations(uid int64) error {
	return s.exec(`DELETE FROM ai_team_members WHERE team_id=? AND invited_by=?
        AND role IN ('pending_viewer','pending_editor')`, s.team, uid)
}

// Invitations can be accepted from the personal inbox. Resolve the target
// workspace from that pending record, never from the accepting user's header.
func (a *Service) Invitation(r *http.Request, action string, id int64, email, role string) (sql.Result, error) {
	s := a.request(r)
	if s.uid <= 0 {
		return nil, denied
	}
	tx, err := a.DB.BeginTx(s.ctx, &sql.TxOptions{Isolation: sql.LevelReadCommitted})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	s.db, s.write = tx, true
	if action == "accept" || action == "decline" {
		if err = s.row(`SELECT team_id FROM ai_team_members WHERE id=? AND user_id=?
 AND role IN ('pending_editor','pending_viewer')`, id, s.uid).Scan(&s.team); err != nil {
			return nil, err
		}
	}
	if err = s.row("SELECT owner_id FROM ai_teams WHERE id=? FOR UPDATE", s.team).Scan(&s.owner); err != nil {
		return nil, err
	}
	var one int
	if s.row(`SELECT 1 FROM ai_enterprise_accounts e JOIN ai_teams t ON t.enterprise_id <=> e.enterprise_id
        WHERE t.id=? AND e.user_id=? AND e.removed_at IS NULL`, s.team, s.uid).Scan(&one) != nil {
		return nil, denied
	}
	var res sql.Result
	switch action {
	case "invite":
		if role != "viewer" && role != "editor" {
			return nil, denied
		}
		if s.uid != s.owner && !s.enterpriseManager() {
			var grantedRole string
			if err = s.row(`SELECT role FROM ai_team_members WHERE team_id=? AND user_id=? AND can_invite=1
 AND role IN ('viewer','editor')`, s.team, s.uid).Scan(&grantedRole); err != nil || (grantedRole == "viewer" && role != "viewer") {
				return nil, denied
			}
		}
		res, err = tx.ExecContext(s.ctx, `INSERT INTO ai_team_members(team_id,user_id,role,invited_by)
 SELECT t.id,u.id,?,? FROM users u JOIN ai_enterprise_accounts e ON e.user_id=u.id AND e.removed_at IS NULL
 JOIN ai_teams t ON t.enterprise_id=e.enterprise_id WHERE t.id=? AND u.email=? AND u.id<>? AND u.id<>?`, "pending_"+role, s.uid, s.team, strings.TrimSpace(email), s.owner, s.uid)
	case "accept":
		res, err = tx.ExecContext(s.ctx, `UPDATE ai_team_members SET role=SUBSTRING(role,9),joined_at=NOW()
 WHERE id=? AND team_id=? AND user_id=? AND role IN ('pending_editor','pending_viewer')`, id, s.team, s.uid)
	case "decline":
		res, err = tx.ExecContext(s.ctx, `DELETE FROM ai_team_members WHERE id=? AND team_id=? AND user_id=?
 AND role IN ('pending_editor','pending_viewer')`, id, s.team, s.uid)
	case "revoke":
		admin := s.uid == s.owner || s.enterpriseManager()
		res, err = tx.ExecContext(s.ctx, `DELETE FROM ai_team_members WHERE id=? AND team_id=? AND (? OR invited_by=?)
 AND role IN ('pending_editor','pending_viewer')`, id, s.team, admin, s.uid)
	default:
		return nil, denied
	}
	if err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	s.invalidation = "membership"
	s.signal()
	return res, nil
}

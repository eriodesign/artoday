package collab

import (
	"database/sql"
	"net/http"

	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
)

// One snapshot per authentication. Permission checks use the authenticated workspace
// and accepted memberships only, never invited_by or a client-supplied path.
type reportingLines map[int64]int64

func (s *session) reporting() (reportingLines, error) {
	if s.lines != nil {
		return s.lines, nil
	}
	rows, err := s.db.QueryContext(s.ctx, `SELECT user_id,role,COALESCE(manager_id,0)
 FROM ai_team_members WHERE team_id=? AND role IN ('viewer','editor')`, s.team)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	eligible := map[int64]bool{s.owner: true}
	lines := reportingLines{}
	for rows.Next() {
		var member, manager int64
		var role string
		if err := rows.Scan(&member, &role, &manager); err != nil {
			return nil, err
		}
		if member == s.owner {
			continue
		}
		eligible[member] = role == "editor"
		if manager > 0 && manager != member {
			lines[member] = manager
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for member, manager := range lines {
		if !eligible[manager] {
			delete(lines, member)
		}
	}
	s.lines = lines
	return lines, nil
}

func (lines reportingLines) manages(manager, member int64) bool {
	if manager <= 0 || member == manager {
		return false
	}
	for n := 0; member != 0 && n < len(lines); n++ {
		member = lines[member]
		if member == manager {
			return true
		}
	}
	return false
}

func (lines reportingLines) reports(manager int64, direct bool) []int64 {
	children := make(map[int64][]int64)
	for child, parent := range lines {
		children[parent] = append(children[parent], child)
	}
	result := []int64{manager}
	for i := 0; i < len(result); i++ {
		for _, id := range children[result[i]] {
			if id != manager {
				result = append(result, id)
			}
		}
		if direct {
			break
		}
	}
	return result[1:]
}

// An explicit manager is a read-only filter. It never substitutes for the
// authenticated caller when calculating work permissions.
func (s *session) reportFilter(r *http.Request) ([]int64, error) {
	scope := r.URL.Query().Get("reports")
	if scope != "all" && scope != "direct" {
		return nil, invalid("请选择直属下属或全部下属")
	}
	manager := s.uid
	if r.URL.Query().Get("manager_id") != "" {
		manager = httpx.QueryID(r, "manager_id")
		if manager <= 0 || !s.member(manager) {
			return nil, missing
		}
	}
	lines, err := s.reporting()
	if err != nil {
		return nil, err
	}
	return lines.reports(manager, scope == "direct"), nil
}

// The exclusive team lock serializes two moves (including reciprocal moves)
// against each other and against work writes, which hold a shared team lock.
func (a *Service) SetOrganization(r *http.Request, id int64, manager *pubid.ID, invite *bool) error {
	s := a.request(r)
	if s.team <= 0 || s.uid <= 0 || (manager == nil && invite == nil) {
		return invalid("请选择直属主管或邀请权限")
	}
	tx, err := a.DB.BeginTx(s.ctx, &sql.TxOptions{Isolation: sql.LevelReadCommitted})
	if err != nil {
		return err
	}
	defer tx.Rollback()
	s.db, s.write = tx, true
	if err = s.row("SELECT owner_id FROM ai_teams WHERE id=? FOR UPDATE", s.team).Scan(&s.owner); err != nil {
		return err
	}
	if s.uid != s.owner && !s.enterpriseManager() {
		return denied
	}
	var uid, parent int64
	var allowed bool
	if err = s.row(`SELECT user_id,COALESCE(manager_id,0),can_invite FROM ai_team_members
 WHERE team_id=? AND id=? AND user_id<>? AND enterprise_managed=0 AND role IN ('editor','viewer') FOR UPDATE`, s.team, id, s.owner).Scan(&uid, &parent, &allowed); err != nil {
		if err == sql.ErrNoRows {
			return invalid("只能设置已加入此空间的成员")
		}
		return err
	}
	if manager != nil && manager.Int64() != parent {
		next := manager.Int64()
		if next != 0 && !s.isEditor(next) {
			return invalid("直属主管须为本空间所有者或已加入的编辑者")
		}
		lines, err := s.reporting()
		if err != nil {
			return err
		}
		if next == uid || lines.manages(uid, next) {
			return invalid("不能将本人或下属设为直属主管")
		}
		if err = s.exec("UPDATE ai_team_members SET manager_id=? WHERE team_id=? AND id=?", nullID(next), s.team, id); err != nil {
			return err
		}
		if err = s.reassignReviews(uid, next); err != nil {
			return err
		}
		if err = s.event(0, "member.manager", "", uid); err != nil {
			return err
		}
	}
	if invite != nil && *invite != allowed {
		if err = s.exec("UPDATE ai_team_members SET can_invite=? WHERE team_id=? AND id=?", *invite, s.team, id); err != nil {
			return err
		}
		if !*invite {
			if err = s.revokeInvitations(uid); err != nil {
				return err
			}
		}
		if err = s.event(0, "member.invitation", "", uid); err != nil {
			return err
		}
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	s.invalidation = "membership"
	s.signal()
	return nil
}

// A default reviewer follows the assignee. Never silently give a new manager
// someone else's active review. Return it for resubmission and keep past votes.
func (s *session) reassignReviews(uid, next int64) error {
	rows, err := s.db.QueryContext(s.ctx, `SELECT id,status FROM ai_work_items
 WHERE team_id=? AND assignee_id=? AND reviewer_auto=1 AND status NOT IN ('done','archived')
 AND COALESCE(reviewer_id,0)<>? ORDER BY id FOR UPDATE`, s.team, uid, next)
	if err != nil {
		return err
	}
	defer rows.Close()
	var pending []int64
	for rows.Next() {
		var id int64
		var status string
		if err = rows.Scan(&id, &status); err != nil {
			return err
		}
		if status == "review" {
			pending = append(pending, id)
		}
	}
	if err = rows.Err(); err != nil {
		return err
	}
	for _, id := range pending {
		if err = s.exec("UPDATE ai_work_reviews SET status='withdrawn' WHERE work_id=? AND status='pending'", id); err != nil {
			return err
		}
		if err = s.event(id, "work.reassigned", "直属主管已变更，请重新送审", uid, uid, next); err != nil {
			return err
		}
	}
	return s.exec(`UPDATE ai_work_items SET reviewer_id=?,status=IF(status='review','active',status),revision=revision+1,updated_at=NOW(3)
 WHERE team_id=? AND assignee_id=? AND reviewer_auto=1 AND status NOT IN ('done','archived') AND COALESCE(reviewer_id,0)<>?`,
		nullID(next), s.team, uid, next)
}

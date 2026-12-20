package collab

import (
	"database/sql"
	"net/http"
)

// ChangeMember serializes the loss of edit rights with work writes. Leaving
// and later rejoining must not restore an old manager or collaborator grant.
func (a *Service) ChangeMember(r *http.Request, id int64, action, role string) (sql.Result, error) {
	s := a.request(r)
	tx, err := a.DB.BeginTx(s.ctx, &sql.TxOptions{Isolation: sql.LevelReadCommitted})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	s.db = tx
	s.write = true
	var uid, team, owner int64
	var old string
	err = s.row(`SELECT m.team_id,t.owner_id,m.user_id,m.role FROM ai_team_members m JOIN ai_teams t ON t.id=m.team_id
    WHERE m.id=? AND m.enterprise_managed=0 AND m.user_id<>t.owner_id AND m.role IN ('editor','viewer') FOR UPDATE`, id).Scan(&team, &owner, &uid, &old)
	if err != nil {
		return nil, err
	}
	if action == "leave" {
		if s.uid != uid {
			return nil, denied
		}
	} else if team != s.team || owner != s.uid && !s.enterpriseManager() {
		return nil, denied
	}
	s.team, s.owner = team, owner
	var res sql.Result
	switch action {
	case "leave", "remove":
		res, err = tx.ExecContext(s.ctx, "DELETE FROM ai_team_members WHERE id=? AND team_id=?", id, s.team)
	case "role":
		if role == old || (role != "viewer" && role != "editor") {
			return nil, denied
		}
		res, err = tx.ExecContext(s.ctx, "UPDATE ai_team_members SET role=? WHERE id=? AND team_id=?", role, id, s.team)
	default:
		return nil, denied
	}
	if err != nil {
		return nil, err
	}
	// Never reinstate delegated invites or reports on promotion or rejoin.
	if action != "role" || role == "viewer" {
		if err = s.revokeInvitations(uid); err != nil {
			return nil, err
		}
		if err = s.exec("UPDATE ai_team_members SET manager_id=NULL WHERE team_id=? AND manager_id=?", team, uid); err != nil {
			return nil, err
		}
		if action == "role" {
			if err = s.exec("UPDATE ai_team_members SET can_invite=0 WHERE team_id=? AND user_id=?", team, uid); err != nil {
				return nil, err
			}
		}
	}
	// Config may be absent for team-only embedded handlers. Also clean up
	// suspended rollout cohorts so a later rollout cannot restore grants.
	if a.Config != nil {
		if action != "role" || role == "viewer" {
			if err = s.removeGrants(uid, action != "role"); err != nil {
				return nil, err
			}
		}
		if err = s.event(0, "member."+action, "", uid); err != nil {
			return nil, err
		}
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	s.invalidation = "membership"
	s.signal()
	return res, nil
}

func (s *session) removeGrants(uid int64, leaving bool) error {
	query := "UPDATE ai_team_group_members SET is_lead=0 WHERE team_id=? AND user_id=?"
	if leaving {
		query = "DELETE FROM ai_team_group_members WHERE team_id=? AND user_id=?"
	}
	if err := s.exec(query, s.team, uid); err != nil {
		return err
	}
	if err := s.exec(`DELETE p FROM ai_work_participants p JOIN ai_work_items w ON w.id=p.work_id WHERE w.team_id=? AND p.user_id=?`, s.team, uid); err != nil {
		return err
	}
	if leaving {
		if err := s.exec("DELETE FROM ai_notifications WHERE team_id=? AND user_id=?", s.team, uid); err != nil {
			return err
		}
	}
	if err := s.exec(`UPDATE ai_work_comments c JOIN ai_work_items w ON w.id=c.work_id SET c.assigned_to=w.assignee_id
    WHERE w.team_id=? AND c.assigned_to=? AND w.assignee_id<>? AND c.status<>'resolved'`, s.team, uid, uid); err != nil {
		return err
	}
	if err := s.exec(`UPDATE ai_work_comments c JOIN ai_work_items w ON w.id=c.work_id SET c.assigned_to=?
    WHERE w.team_id=? AND c.assigned_to=? AND c.status<>'resolved'`, s.owner, s.team, uid); err != nil {
		return err
	}
	rows, err := s.db.QueryContext(s.ctx, `SELECT id,assignee_id FROM ai_work_items WHERE team_id=? AND status NOT IN ('done','archived')
    AND (assignee_id=? OR reviewer_id=?) ORDER BY id FOR UPDATE`, s.team, uid, uid)
	if err != nil {
		return err
	}
	type pair struct{ work, assignee int64 }
	var pending []pair
	for rows.Next() {
		var x pair
		if err = rows.Scan(&x.work, &x.assignee); err != nil {
			rows.Close()
			return err
		}
		pending = append(pending, x)
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return err
	}
	for _, x := range pending {
		if x.assignee == uid {
			x.assignee = s.owner
		}
		if err = s.exec("UPDATE ai_work_reviews SET status='withdrawn' WHERE work_id=? AND status='pending'", x.work); err != nil {
			return err
		}
		if err = s.exec(`UPDATE ai_work_items SET assignee_id=?,reviewer_id=IF(reviewer_id IN (?,?),NULL,reviewer_id),status=IF(status='review','active',status),
      revision=revision+1,updated_at=NOW(3) WHERE id=? AND team_id=?`, x.assignee, uid, x.assignee, x.work, s.team); err != nil {
			return err
		}
		if err = s.event(x.work, "work.reassigned", "成员权限已变更", uid, x.assignee, s.owner); err != nil {
			return err
		}
	}
	return nil
}

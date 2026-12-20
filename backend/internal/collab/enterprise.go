package collab

import (
	"context"
	"database/sql"
	"net/http"
)

// Keep the ordinary roster authoritative for group, assignment, file and
// comment lookups. These grants cannot be changed by a workspace owner.
func GrantManager(ctx context.Context, tx *sql.Tx, enterprise, user int64) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO ai_team_members(team_id,user_id,role,enterprise_managed)
        SELECT id,?,'editor',1 FROM ai_teams WHERE enterprise_id=? AND owner_id<>?
        ON DUPLICATE KEY UPDATE role='editor',enterprise_managed=1,manager_id=NULL,can_invite=0`, user, enterprise, user)
	return err
}

func (a *Service) UpdateEnterpriseMember(r *http.Request, tx *sql.Tx, enterprise, shared, user, lead int64, old, role string, remove bool) error {
	s := a.request(r)
	s.db, s.write = tx, true
	rows, err := tx.QueryContext(s.ctx, `SELECT t.id,t.owner_id,m.enterprise_managed FROM ai_team_members m JOIN ai_teams t ON t.id=m.team_id
        WHERE t.enterprise_id=? AND m.user_id=? ORDER BY t.id FOR UPDATE`, enterprise, user)
	if err != nil {
		return err
	}
	type grant struct {
		team, owner int64
		managed     bool
	}
	var grants []grant
	for rows.Next() {
		var g grant
		if err = rows.Scan(&g.team, &g.owner, &g.managed); err != nil {
			rows.Close()
			return err
		}
		grants = append(grants, g)
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return err
	}
	for _, g := range grants {
		s.team, s.owner = g.team, g.owner
		drop := remove || old == "manager" && role != "manager" && g.managed && g.team != shared
		// Promotions keep assignments, collaborators and pending reviews. A
		// demotion only invalidates the grants that actually depended on it.
		demoted := g.team == shared && (old == "manager" && role != "manager" || old == "supervisor" && role == "employee")
		if drop || demoted {
			if err = s.revokeInvitations(user); err != nil {
				return err
			}
			if err = s.detachReports(user); err != nil {
				return err
			}
			if drop {
				if err = s.removeGrants(user, true); err != nil {
					return err
				}
			} else if err = s.exec("UPDATE ai_team_group_members SET is_lead=0 WHERE team_id=? AND user_id=?", s.team, user); err != nil {
				return err
			}
		}
		if drop {
			if err = s.exec("DELETE FROM ai_team_members WHERE team_id=? AND user_id=?", s.team, user); err != nil {
				return err
			}
		} else if g.team == shared {
			if err = s.exec("UPDATE ai_team_members SET manager_id=?,can_invite=0 WHERE team_id=? AND user_id=?", nullID(lead), s.team, user); err != nil {
				return err
			}
			if err = s.reassignReviews(user, lead); err != nil {
				return err
			}
		}
		if !drop && g.team != shared {
			continue
		}
		if err = s.event(0, "member.organization", "", user); err != nil {
			return err
		}
	}
	if remove {
		return s.exec(`DELETE m FROM ai_team_members m JOIN ai_teams t ON m.team_id=t.id WHERE t.enterprise_id=? AND m.invited_by=? AND m.role IN ('pending_editor','pending_viewer')`, enterprise, user)
	}
	if role == "manager" {
		return GrantManager(s.ctx, tx, enterprise, user)
	}
	return nil
}

func (s *session) enterpriseManager() bool {
	var one int
	return s.row(`SELECT 1 FROM ai_enterprise_accounts e JOIN ai_teams t ON t.enterprise_id=e.enterprise_id
        WHERE t.id=? AND e.user_id=? AND e.role='manager' AND e.removed_at IS NULL AND (e.user_id=t.owner_id OR `+NotManagerHome+`)`, s.team, s.uid).Scan(&one) == nil
}

// Non-collaborative apps can run in the user's own managed home space.
// Its unlinked jobs belong to the operator, never to invited editors.
func (s *session) homeWorkspace() bool {
	var one int
	return s.team > 0 && s.row("SELECT 1 FROM ai_enterprise_accounts WHERE user_id=? AND home_team_id=? AND removed_at IS NULL", s.uid, s.team).Scan(&one) == nil
}

func (s *session) detachReports(user int64) error {
	lines, err := s.reporting()
	if err != nil {
		return err
	}
	for _, id := range lines.reports(user, true) {
		if err = s.reassignReviews(id, 0); err != nil {
			return err
		}
	}
	s.lines = nil
	return s.exec("UPDATE ai_team_members SET manager_id=NULL WHERE team_id=? AND manager_id=?", s.team, user)
}

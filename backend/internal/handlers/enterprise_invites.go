package handlers

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"net/http"
	"net/mail"
	"strings"

	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
)

// Transfer only this company's spaces if the departing manager still has a
// login in another company. Their original private projects stay untouched.
func moveManagedSpaces(ctx context.Context, tx *sql.Tx, company, shared, from, to int64) error {
	rows, err := tx.QueryContext(ctx, "SELECT id FROM ai_teams WHERE enterprise_id=? AND owner_id=? AND id<>? FOR UPDATE", company, from, shared)
	if err != nil {
		return err
	}
	var ids []int64
	for rows.Next() {
		var id int64
		if err = rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		ids = append(ids, id)
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return err
	}
	for _, id := range ids {
		if err = handoverShared(ctx, tx, id, from, to); err != nil {
			return err
		}
	}
	return nil
}

func createSupervisorTeam(ctx context.Context, tx *sql.Tx, company, shared, user int64, name string) error {
	workspace, err := newEnterpriseWorkspace(ctx, tx, company, user, workspaceInput{Name: name})
	if err != nil {
		return err
	}
	campaign, err := tx.ExecContext(ctx, "INSERT INTO ai_campaigns(team_id,name,created_by) VALUES(?,?,?)", workspace, name+" · 日常工作", user)
	if err != nil {
		return err
	}
	cid, err := campaign.LastInsertId()
	if err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, "INSERT INTO ai_team_default_campaigns(team_id,campaign_id) VALUES(?,?)", workspace, cid); err != nil {
		return err
	}
	result, err := tx.ExecContext(ctx, "INSERT INTO ai_team_groups(team_id,name,workspace_id) VALUES(?,?,?)", shared, name, workspace)
	if err != nil {
		return err
	}
	group, err := result.LastInsertId()
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, "INSERT INTO ai_team_group_members(team_id,group_id,user_id,is_lead,is_primary) VALUES(?,?,?,1,1)", shared, group, user)
	return err
}

const supervisorGroup = ` FROM ai_enterprise_accounts a JOIN ai_enterprises c ON c.id=a.enterprise_id
JOIN ai_team_group_members m ON m.team_id=c.shared_team_id AND m.user_id=a.user_id AND m.is_lead=1
JOIN ai_team_groups g ON g.id=m.group_id AND g.team_id=c.shared_team_id
WHERE a.user_id=? AND a.role='supervisor' AND a.removed_at IS NULL
AND NOT EXISTS (SELECT 1 FROM ai_bm_suspensions WHERE user_id=a.user_id)`

type invitationInput struct {
	Action, Email, Token string
	Group                pubid.ID `json:"group_id"`
	ID                   pubid.ID `json:"id"`
}

func (a *App) employeeInvites(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	ctx, uid := r.Context(), httpx.UserID(r)
	if r.Method == "GET" {
		var company int64
		if a.DB.QueryRowContext(ctx, "SELECT enterprise_id FROM ai_enterprise_accounts WHERE user_id=? AND role='supervisor' AND enterprise_id IS NOT NULL AND removed_at IS NULL", uid).Scan(&company) != nil {
			httpx.Error(w, "仅主管可邀请下属", 403)
			return
		}
		rows, err := a.DB.QueryContext(ctx, "SELECT g.id,g.name"+supervisorGroup+" ORDER BY g.id", uid)
		if err != nil {
			bmFail(w)
			return
		}
		groups := []map[string]any{}
		for rows.Next() {
			var id int64
			var name string
			if rows.Scan(&id, &name) != nil {
				rows.Close()
				bmFail(w)
				return
			}
			groups = append(groups, map[string]any{"id": pubid.Of(id), "name": name})
		}
		rows.Close()
		if rows.Err() != nil {
			bmFail(w)
			return
		}
		pending := []map[string]any{}
		rows, err = a.DB.QueryContext(ctx, `SELECT i.id,i.email,g.name FROM ai_enterprise_invitations i JOIN ai_team_groups g ON g.id=i.group_id
            WHERE i.supervisor_id=? AND i.enterprise_id=? AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at>NOW() ORDER BY i.id DESC`, uid, company)
		if err != nil {
			bmFail(w)
			return
		}
		defer rows.Close()
		for rows.Next() {
			var id int64
			var email, name string
			if rows.Scan(&id, &email, &name) != nil {
				bmFail(w)
				return
			}
			pending = append(pending, map[string]any{"id": pubid.Of(id), "email": email, "team": name})
		}
		if rows.Err() != nil {
			bmFail(w)
			return
		}
		httpx.OK(w, map[string]any{"groups": groups, "pending": pending})
		return
	}
	var in invitationInput
	if httpx.ReadJSON(r, &in) != nil {
		bmInvalid(w)
		return
	}
	tx, err := a.DB.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelReadCommitted})
	if err != nil {
		bmFail(w)
		return
	}
	defer tx.Rollback()
	if in.Action == "accept" || in.Action == "preview" {
		a.acceptEmployee(w, r, tx, in)
		return
	}
	var company int64
	if tx.QueryRowContext(ctx, "SELECT c.id FROM ai_enterprises c JOIN ai_enterprise_accounts a ON a.enterprise_id=c.id WHERE a.user_id=? AND a.role='supervisor' AND a.removed_at IS NULL FOR UPDATE", uid).Scan(&company) != nil {
		httpx.Error(w, "仅主管可邀请下属", 403)
		return
	}
	if in.Action == "revoke" {
		res, err := tx.ExecContext(ctx, "UPDATE ai_enterprise_invitations SET revoked_at=NOW() WHERE id=? AND enterprise_id=? AND supervisor_id=? AND revoked_at IS NULL AND accepted_at IS NULL", in.ID, company, uid)
		if err != nil {
			bmFail(w)
			return
		}
		if n, _ := res.RowsAffected(); n != 1 {
			httpx.Error(w, "邀请已失效", 409)
			return
		}
		if tx.Commit() != nil {
			bmFail(w)
			return
		}
		httpx.OK(w, map[string]bool{"ok": true})
		return
	}
	var group int64
	if in.Action != "invite" || tx.QueryRowContext(ctx, "SELECT g.id"+supervisorGroup+" AND g.id=? FOR UPDATE", uid, in.Group).Scan(&group) != nil {
		httpx.Error(w, "只能邀请员工加入自己主管的团队", 403)
		return
	}
	email := strings.ToLower(strings.TrimSpace(in.Email))
	parsed, err := mail.ParseAddress(email)
	if err != nil || parsed.Address != email || len(email) > 190 {
		httpx.Error(w, "请填写有效邮箱", 422)
		return
	}
	var secret [32]byte
	if _, err = rand.Read(secret[:]); err != nil {
		bmFail(w)
		return
	}
	token := base64.RawURLEncoding.EncodeToString(secret[:])
	hash := sha256.Sum256([]byte(token))
	if _, err = tx.ExecContext(ctx, "UPDATE ai_enterprise_invitations SET revoked_at=NOW() WHERE supervisor_id=? AND enterprise_id=? AND email=? AND revoked_at IS NULL AND accepted_at IS NULL", uid, company, email); err != nil {
		bmFail(w)
		return
	}
	if _, err = tx.ExecContext(ctx, "INSERT INTO ai_enterprise_invitations(enterprise_id,supervisor_id,group_id,email,token_hash,expires_at) VALUES(?,?,?,?,?,DATE_ADD(NOW(),INTERVAL 7 DAY))", company, uid, group, email, hash[:]); err != nil || tx.Commit() != nil {
		bmFail(w)
		return
	}
	httpx.OK(w, map[string]string{"token": token}, 201)
}

// The invitation token is shared privately by the supervisor. A matching
// signed-in address and explicit confirmation are both required to link.
func (a *App) acceptEmployee(w http.ResponseWriter, r *http.Request, tx *sql.Tx, in invitationInput) {
	ctx, uid := r.Context(), httpx.UserID(r)
	hash := sha256.Sum256([]byte(in.Token))
	var company, shared, lead, group, workspace, invite int64
	var name, team, boss, display, email string
	expired := func() { httpx.Error(w, "邀请已失效，或当前登录邮箱与邀请不符", 409) }
	if tx.QueryRowContext(ctx, `SELECT c.id,c.name,c.shared_team_id,i.id,i.supervisor_id,i.group_id,i.email
        FROM ai_enterprise_invitations i JOIN ai_enterprises c ON c.id=i.enterprise_id WHERE i.token_hash=? AND i.revoked_at IS NULL AND i.accepted_at IS NULL AND i.expires_at>NOW() FOR UPDATE`, hash[:]).Scan(&company, &name, &shared, &invite, &lead, &group, &email) != nil {
		expired()
		return
	}
	if tx.QueryRowContext(ctx, "SELECT g.name,COALESCE(g.workspace_id,0),(SELECT COALESCE(NULLIF(name,''),email) FROM users WHERE id=a.user_id)"+supervisorGroup+" AND c.id=? AND g.id=? FOR UPDATE", lead, company, group).Scan(&team, &workspace, &boss) != nil {
		expired()
		return
	}
	if tx.QueryRowContext(ctx, `SELECT COALESCE(NULLIF(name,''),SUBSTRING_INDEX(email,'@',1)) FROM users u WHERE id=? AND email=? AND NOT EXISTS (SELECT 1 FROM ai_bm_account WHERE user_id=u.id) FOR UPDATE`, uid, email).Scan(&display) != nil {
		expired()
		return
	}
	var membership int
	if tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM ai_enterprise_accounts WHERE user_id=?", uid).Scan(&membership) != nil {
		bmFail(w)
		return
	}
	if membership > 0 {
		// An unassigned employee provisioned by the manager can also join.
		var one int
		if tx.QueryRowContext(ctx, `SELECT 1 FROM ai_enterprise_accounts a JOIN ai_team_members m ON m.team_id=? AND m.user_id=a.user_id
            WHERE a.user_id=? AND a.enterprise_id=? AND a.role='employee' AND a.removed_at IS NULL AND (m.manager_id IS NULL OR m.manager_id=?)
            AND NOT EXISTS(SELECT 1 FROM ai_team_group_members WHERE team_id=? AND user_id=a.user_id AND is_primary=1) FOR UPDATE`, shared, uid, company, lead, shared).Scan(&one) != nil {
			httpx.Error(w, "该账号已有企业或团队归属，需由经理调整", 409)
			return
		}
	}
	if in.Action == "preview" {
		httpx.OK(w, map[string]string{"name": name, "team": team, "supervisor": boss})
		return
	}
	var err error
	if membership == 0 {
		err = openEnterpriseAccount(ctx, tx, company, shared, uid, enterpriseInput{Action: "accept", Name: display, Role: "employee", Lead: pubid.ID(lead)})
	} else {
		_, err = tx.ExecContext(ctx, "UPDATE ai_team_members SET manager_id=? WHERE team_id=? AND user_id=?", lead, shared, uid)
	}
	if err == nil {
		_, err = tx.ExecContext(ctx, `INSERT INTO ai_team_group_members(team_id,group_id,user_id,is_lead,is_primary) VALUES(?,?,?,0,1)
            ON DUPLICATE KEY UPDATE is_primary=1`, shared, group, uid)
	}
	if err == nil && workspace > 0 {
		_, err = tx.ExecContext(ctx, `INSERT INTO ai_team_members(team_id,user_id,role,manager_id,invited_by)
            SELECT id,?,'editor',?,? FROM ai_teams WHERE id=? AND enterprise_id=? AND owner_id=?
            ON DUPLICATE KEY UPDATE role='editor',manager_id=?,invited_by=?`, uid, lead, lead, workspace, company, lead, lead, lead)
	}
	if err == nil {
		_, err = tx.ExecContext(ctx, "UPDATE ai_enterprise_invitations SET accepted_at=NOW() WHERE id=?", invite)
	}
	if err == nil {
		_, err = tx.ExecContext(ctx, "INSERT INTO ai_bm_operations(actor_id,action,target,detail) VALUES(?,?,?,?)", uid, "接受主管邀请", pubid.Encode(company), team+" · "+pubid.Encode(lead))
	}
	if err != nil || tx.Commit() != nil {
		bmFail(w)
		return
	}
	httpx.OK(w, map[string]any{"ok": true, "team_id": pubid.Of(shared)})
}

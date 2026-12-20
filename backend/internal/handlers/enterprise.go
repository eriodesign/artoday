package handlers

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/mail"
	"strings"

	"creator-backend/internal/billing"
	"creator-backend/internal/collab"
	"creator-backend/internal/flowrun"
	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
	"creator-backend/internal/storage"
	"github.com/go-sql-driver/mysql"
	"golang.org/x/crypto/bcrypt"
)

type enterpriseInput struct {
	Action, Name, Email, Password, Role, Receipt string
	TeamName                                     string   `json:"team_name"`
	User                                         pubid.ID `json:"user_id"`
	Lead                                         pubid.ID `json:"lead_id"`
	Amount                                       int64
}

func (a *App) enterprises(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	if r.Method == "GET" {
		rows, err := a.DB.QueryContext(ctx, `SELECT e.id,e.name,COUNT(m.user_id),COALESCE(SUM(m.role='manager'),0)
         FROM ai_enterprises e LEFT JOIN ai_enterprise_accounts m ON m.enterprise_id=e.id AND m.removed_at IS NULL
         WHERE e.name LIKE ? GROUP BY e.id ORDER BY e.id DESC LIMIT 26 OFFSET ?`, bmSearch(r), bmOffset(r))
		if err != nil {
			bmFail(w)
			return
		}
		bmList(w, rows, func() (map[string]any, error) {
			var id int64
			var name string
			var members, managers int
			err := rows.Scan(&id, &name, &members, &managers)
			return map[string]any{"id": pubid.Of(id), "name": name, "members": members, "managers": managers}, err
		})
		return
	}
	var in enterpriseInput
	if httpx.ReadJSON(r, &in) != nil || !enterpriseName(in.Name) {
		bmInvalid(w)
		return
	}
	tx, err := a.DB.BeginTx(ctx, nil)
	if err != nil {
		bmFail(w)
		return
	}
	defer tx.Rollback()
	name := strings.TrimSpace(in.Name)
	res, err := tx.ExecContext(ctx, "INSERT INTO ai_enterprises(name) VALUES(?)", name)
	if err != nil {
		if duplicateEntry(err) {
			httpx.Error(w, "企业名称已使用，请更换名称", 409)
			return
		}
		bmFail(w)
		return
	}
	id, _ := res.LastInsertId()
	if _, err = tx.ExecContext(ctx, "INSERT INTO ai_bm_operations(actor_id,action,target,detail) VALUES(?,?,?,?)", httpx.UserID(r), "创建企业", pubid.Encode(id), name); err != nil || tx.Commit() != nil {
		bmFail(w)
		return
	}
	httpx.OK(w, map[string]any{"id": pubid.Of(id), "name": name}, 201)
}

func enterpriseName(name string) bool {
	return strings.TrimSpace(name) != "" && len([]rune(strings.TrimSpace(name))) <= 80
}

func (a *App) managedCompany(r *http.Request) (int64, error) {
	id := httpx.QueryID(r, "enterprise")
	if r.URL.Query().Get("enterprise") != "" && id == 0 {
		return 0, sql.ErrNoRows
	}
	var company int64
	err := a.DB.QueryRowContext(r.Context(), "SELECT enterprise_id FROM ai_enterprise_accounts WHERE user_id=? AND role='manager' AND removed_at IS NULL AND (?=0 OR enterprise_id=?) ORDER BY enterprise_id LIMIT 1", httpx.UserID(r), id, id).Scan(&company)
	return company, err
}

func (a *App) enterprise(bm bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, actor := r.Context(), httpx.UserID(r)
		w.Header().Set("Cache-Control", "private, no-store")
		id := httpx.PathInt64(r, "id")
		if !bm {
			var err error
			id, err = a.managedCompany(r)
			if err != nil {
				httpx.Error(w, "仅企业经理可管理企业", 403)
				return
			}
		}
		if id <= 0 {
			bmInvalid(w)
			return
		}
		if r.Method == "GET" {
			a.enterpriseDetail(w, r, id, bm)
			return
		}
		var in enterpriseInput
		if httpx.ReadJSON(r, &in) != nil {
			bmInvalid(w)
			return
		}
		in.Name = strings.TrimSpace(in.Name)
		if in.TeamName != "" && (in.Role != "supervisor" || len([]rune(in.TeamName)) > 40) {
			httpx.Error(w, "团队名称最多 40 字，仅适用于主管", 422)
			return
		}
		in.Email = strings.ToLower(strings.TrimSpace(in.Email))
		var hash []byte
		if in.Action == "create" {
			if !bm && a.RDB != nil && a.RDB.RDB != nil && !a.mailLimit(w, r, "provision:"+a.mailDigest(actor), 3600, 60) {
				return
			}
			addr, err := mail.ParseAddress(in.Email)
			if !enterpriseName(in.Name) || err != nil || addr.Address != in.Email || len(in.Email) > 190 || !strings.Contains(in.Email, "@") || len(in.Password) < 8 || len(in.Password) > 72 || strings.TrimSpace(in.Password) == "" {
				httpx.Error(w, "请填写姓名、有效的工作邮箱和 8 至 72 字节的密码", 422)
				return
			}
			hash, err = bcrypt.GenerateFromPassword([]byte(in.Password), bcrypt.DefaultCost)
			if err != nil {
				bmFail(w)
				return
			}
		}
		tx, err := a.DB.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelReadCommitted})
		if err != nil {
			bmFail(w)
			return
		}
		defer tx.Rollback()
		var shared int64
		// A new manager and a concurrently created workspace cannot miss each other.
		if tx.QueryRowContext(ctx, "SELECT COALESCE(shared_team_id,0) FROM ai_enterprises WHERE id=? FOR UPDATE", id).Scan(&shared) != nil {
			httpx.Error(w, "企业不存在", 404)
			return
		}
		var sender string
		if !bm && tx.QueryRowContext(ctx, `SELECT u.email FROM ai_enterprise_accounts m JOIN users u ON u.id=m.user_id
            WHERE m.enterprise_id=? AND m.user_id=? AND m.removed_at IS NULL AND m.role='manager'
            AND NOT EXISTS(SELECT 1 FROM ai_bm_suspensions WHERE user_id=u.id) FOR UPDATE`, id, actor).Scan(&sender) != nil {
			httpx.Error(w, "无管理权限", 403)
			return
		}
		var action, detail string
		var receipt any
		target := in.User.Int64()
		var old, email string
		var blocked bool
		if in.Action == "role" || in.Action == "remove" || in.Action == "transfer" {
			if target == actor || tx.QueryRowContext(ctx, `SELECT m.role,u.email,EXISTS(SELECT 1 FROM ai_bm_suspensions WHERE user_id=u.id)
                FROM ai_enterprise_accounts m JOIN users u ON u.id=m.user_id WHERE m.enterprise_id=? AND m.user_id=? AND m.removed_at IS NULL FOR UPDATE`, id, target).Scan(&old, &email, &blocked) != nil || !bm && old == "manager" {
				httpx.Error(w, "无权操作此账号", 403)
				return
			}
		}
		if in.Action == "bind" && !bm {
			httpx.Error(w, "仅 BM 可直接绑定已有账号", 403)
			return
		}
		if in.Action == "create" || in.Action == "bind" || in.Action == "role" {
			mayAssign := in.Role == "employee" || in.Role == "supervisor" || bm && in.Role == "manager" && !blocked
			if !mayAssign || shared == 0 && in.Role != "manager" {
				httpx.Error(w, "请先由 BM 分配经理，经理只能管理主管与员工", 403)
				return
			}
			if in.Lead > 0 {
				var role string
				if in.Role == "manager" || in.User == in.Lead || tx.QueryRowContext(ctx, `SELECT role FROM ai_enterprise_accounts m WHERE enterprise_id=? AND user_id=? AND removed_at IS NULL AND NOT EXISTS(SELECT 1 FROM ai_bm_suspensions WHERE user_id=m.user_id)`, id, in.Lead).Scan(&role) != nil || role != "manager" && !(role == "supervisor" && in.Role == "employee") {
					httpx.Error(w, "请选择本企业的上级经理或主管", 422)
					return
				}
			}
		}
		if old == "manager" && (in.Action == "remove" || in.Action == "role" && in.Role != "manager") {
			var successor int64
			if tx.QueryRowContext(ctx, `SELECT user_id FROM ai_enterprise_accounts m WHERE enterprise_id=? AND role='manager' AND removed_at IS NULL AND user_id<>?
                AND NOT EXISTS(SELECT 1 FROM ai_bm_suspensions WHERE user_id=m.user_id) ORDER BY user_id LIMIT 1`, id, target).Scan(&successor) != nil {
				httpx.Error(w, "请保留至少一位可用经理", 409)
				return
			}
			var other int
			if err = tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM ai_enterprise_accounts WHERE user_id=? AND enterprise_id<>? AND removed_at IS NULL", target, id).Scan(&other); err != nil {
				bmFail(w)
				return
			}
			if other > 0 && in.Action == "role" {
				httpx.Error(w, "跨企业账号仅可担任经理，请先解除该企业的绑定", 409)
				return
			}
			if other > 0 {
				if err = moveManagedSpaces(ctx, tx, id, shared, target, successor); err != nil {
					bmFail(w)
					return
				}
			}
			err = handoverShared(ctx, tx, shared, target, successor)
			if err != nil {
				collab.WriteError(w, err)
				return
			}
		}
		switch in.Action {
		case "rename":
			if !enterpriseName(in.Name) {
				bmInvalid(w)
				return
			}
			action, detail = "修改企业名称", in.Name
			_, err = tx.ExecContext(ctx, "UPDATE ai_enterprises SET name=? WHERE id=?", in.Name, id)
		case "bind":
			action, detail = "绑定企业账号", in.Email+" · "+in.Role
			if tx.QueryRowContext(ctx, "SELECT id,COALESCE(NULLIF(name,''),SUBSTRING_INDEX(email,'@',1)) FROM users u WHERE email=? AND NOT EXISTS(SELECT 1 FROM ai_bm_account WHERE user_id=u.id) AND NOT EXISTS(SELECT 1 FROM ai_bm_suspensions WHERE user_id=u.id) FOR UPDATE", in.Email).Scan(&target, &in.Name) != nil {
				httpx.Error(w, "请确认已注册的邮箱和账号状态", 422)
				return
			}
			var conflict int
			if tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM ai_enterprise_accounts WHERE user_id=? AND (enterprise_id IS NULL OR enterprise_id=? OR role<>'manager' OR ?<>'manager' OR removed_at IS NOT NULL)", target, id, in.Role).Scan(&conflict) != nil || conflict > 0 {
				httpx.Error(w, "已绑定账号或角色冲突，只有经理可以跨企业任职", 409)
				return
			}
			err = openEnterpriseAccount(ctx, tx, id, shared, target, in)
		case "create":
			action, detail = "开通企业账号", in.Email+" · "+in.Role
			var res sql.Result
			res, err = tx.ExecContext(ctx, "INSERT INTO users(email,password_hash,name,credits_balance) VALUES(?,?,?,0)", in.Email, hash, in.Name)
			if err == nil {
				target, _ = res.LastInsertId()
				err = openEnterpriseAccount(ctx, tx, id, shared, target, in)
			}
		case "role", "remove":
			action, detail = "调整企业角色", email+" · "+old+" → "+in.Role
			if in.Lead > 0 {
				detail += " · 上级 " + pubid.Encode(in.Lead.Int64())
			}
			if in.Action == "remove" {
				action, detail = "移除企业账号", email
				_, err = tx.ExecContext(ctx, "UPDATE ai_enterprise_accounts SET removed_at=NOW() WHERE user_id=? AND enterprise_id=?", target, id)
			} else {
				_, err = tx.ExecContext(ctx, "UPDATE ai_enterprise_accounts SET role=? WHERE user_id=? AND enterprise_id=?", in.Role, target, id)
				if err == nil && old != in.Role {
					// Never open the former manager's accumulated private library on demotion.
					_, err = tx.ExecContext(ctx, `UPDATE ai_member_libraries SET manager_private=?,
                     asset_after=IF(?,COALESCE((SELECT MAX(id) FROM ai_assets WHERE user_id=?),0),asset_after),
                     talent_after=IF(?,COALESCE((SELECT MAX(id) FROM ai_talents WHERE user_id=?),0),talent_after),
                     prompt_after=IF(?,COALESCE((SELECT MAX(id) FROM ai_prompts WHERE user_id=?),0),prompt_after)
                     WHERE enterprise_id=? AND user_id=?`, in.Role == "manager", old == "manager", target, old == "manager", target, old == "manager", target, id, target)
				}
			}
			if err == nil && (old != in.Role || in.Action == "remove") {
				_, err = tx.ExecContext(ctx, "UPDATE ai_enterprise_invitations SET revoked_at=NOW() WHERE enterprise_id=? AND supervisor_id=? AND revoked_at IS NULL AND accepted_at IS NULL", id, target)
			}
			if err == nil && (old != in.Role || in.Action == "remove") {
				_, err = tx.ExecContext(ctx, "UPDATE users SET auth_version=auth_version+1 WHERE id=?", target)
			}
			if err == nil {
				err = a.WorkService().UpdateEnterpriseMember(r, tx, id, shared, target, in.Lead.Int64(), old, in.Role, in.Action == "remove")
			}
		case "transfer":
			if bm || blocked || !receiptPattern.MatchString(in.Receipt) || len(in.Receipt) > 48 || in.Amount <= 0 || in.Amount > 999999 {
				bmInvalid(w)
				return
			}
			action, detail = "企业积分划拨", fmt.Sprintf("%s · %d", email, in.Amount)
			key := "et_" + in.Receipt
			receipt = key
			err = billing.Transfer(ctx, tx, actor, target, in.Amount, key, sender, email)
		default:
			bmInvalid(w)
			return
		}
		if err == nil {
			_, err = tx.ExecContext(ctx, `INSERT INTO ai_bm_operations(actor_id,action,target,detail,receipt) VALUES(?,?,?,?,?)`, actor, action, pubid.Encode(id), detail, receipt)
		}
		if err == nil {
			err = tx.Commit()
		}
		if err != nil {
			var dup *mysql.MySQLError
			if errors.As(err, &dup) && dup.Number == 1062 {
				msg := "该邮箱已注册，请使用独立的企业邮箱"
				if in.Action == "rename" {
					msg = "企业名称已使用，请更换名称"
				} else if receipt != nil {
					msg = "该笔划拨已处理，请刷新流水"
				}
				httpx.Error(w, msg, 409)
			} else if !creditErr(w, err, nil) {
				collab.WriteError(w, err)
			}
			return
		}
		httpx.OK(w, map[string]any{"ok": true, "user_id": pubid.Of(target)})
	}
}

func openEnterpriseAccount(ctx context.Context, tx *sql.Tx, id, shared, user int64, in enterpriseInput) error {
	if _, err := tx.ExecContext(ctx, "INSERT INTO ai_enterprise_accounts(enterprise_id,user_id,role) VALUES(?,?,?)", id, user, in.Role); err != nil {
		return err
	}
	if shared == 0 {
		team, err := newEnterpriseWorkspace(ctx, tx, id, user, workspaceInput{Name: "企业协作空间"})
		if err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, "UPDATE ai_enterprises SET shared_team_id=? WHERE id=?", team, id); err != nil {
			return err
		}
	} else if _, err := tx.ExecContext(ctx, `INSERT INTO ai_team_members(team_id,user_id,role,manager_id,enterprise_managed)
        VALUES(?,?,'editor',NULLIF(?,0),1)`, shared, user, in.Lead); err != nil {
		return err
	}
	home, err := newEnterpriseWorkspace(ctx, tx, id, user, workspaceInput{Name: string([]rune(in.Name)[:min(32, len([]rune(in.Name)))]) + "的工作空间"})
	if err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, "UPDATE ai_enterprise_accounts SET home_team_id=?,linked_account=? WHERE user_id=? AND enterprise_id=?", home, in.Action == "bind" || in.Action == "accept", user, id); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `INSERT INTO ai_member_libraries(home_team_id,user_id,enterprise_id,manager_private,asset_after,talent_after,prompt_after)
        SELECT ?,?,?,?,COALESCE((SELECT MAX(id) FROM ai_assets WHERE user_id=?),0),
        COALESCE((SELECT MAX(id) FROM ai_talents WHERE user_id=?),0),COALESCE((SELECT MAX(id) FROM ai_prompts WHERE user_id=?),0)`, home, user, id, in.Role == "manager", user, user, user); err != nil {
		return err
	}
	if in.Role == "supervisor" && strings.TrimSpace(in.TeamName) != "" {
		return createSupervisorTeam(ctx, tx, id, shared, user, strings.TrimSpace(in.TeamName))
	}
	if in.Role == "manager" {
		return collab.GrantManager(ctx, tx, id, user)
	}
	return nil
}

func newEnterpriseWorkspace(ctx context.Context, tx *sql.Tx, enterprise, user int64, in workspaceInput) (int64, error) {
	res, err := tx.ExecContext(ctx, `INSERT INTO ai_teams(name,slug,owner_id,description,enterprise_id) VALUES(?,UUID(),?,?,?)`, in.Name, user, in.Description, enterprise)
	if err != nil {
		return 0, err
	}
	team, _ := res.LastInsertId()
	_, err = tx.ExecContext(ctx, `INSERT INTO ai_team_members(team_id,user_id,role,enterprise_managed)
        SELECT ?,user_id,'editor',1 FROM ai_enterprise_accounts WHERE enterprise_id=? AND role='manager' AND removed_at IS NULL AND user_id<>?`, team, enterprise, user)
	return team, err
}

// Only the company-wide space moves. The former manager's own workspaces
// remain attributed to them and accessible to all remaining managers.
func handoverShared(ctx context.Context, tx *sql.Tx, team, from, to int64) error {
	res, err := tx.ExecContext(ctx, "UPDATE ai_teams SET owner_id=? WHERE id=? AND owner_id=?", to, team, from)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil
	}
	for _, q := range []string{"UPDATE ai_projects SET user_id=? WHERE team_id=?", "UPDATE ai_project_folders SET user_id=? WHERE team_id=?"} {
		if _, err = tx.ExecContext(ctx, q, to, team); err != nil {
			return err
		}
	}
	if _, err = tx.ExecContext(ctx, "DELETE FROM ai_team_members WHERE team_id=? AND user_id=?", team, to); err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, "INSERT INTO ai_team_members(team_id,user_id,role,enterprise_managed) VALUES(?,?,'editor',1)", team, from)
	return err
}

func (a *App) enterpriseDetail(w http.ResponseWriter, r *http.Request, id int64, bm bool) {
	ctx := r.Context()
	var name string
	var shared int64
	if a.DB.QueryRowContext(ctx, "SELECT name,COALESCE(shared_team_id,0) FROM ai_enterprises WHERE id=?", id).Scan(&name, &shared) != nil {
		httpx.Error(w, "企业不存在", 404)
		return
	}
	rows, err := a.DB.QueryContext(ctx, `SELECT u.id,COALESCE(u.name,''),u.email,m.role,t.manager_id,u.credits_balance,m.removed_at IS NOT NULL,s.user_id IS NOT NULL
        FROM ai_enterprise_accounts m JOIN users u ON u.id=m.user_id LEFT JOIN ai_team_members t ON t.team_id=? AND t.user_id=m.user_id
        LEFT JOIN ai_bm_suspensions s ON s.user_id=m.user_id
        WHERE m.enterprise_id=? ORDER BY m.removed_at IS NOT NULL,m.role,u.id`, shared, id)
	if err != nil {
		bmFail(w)
		return
	}
	defer rows.Close()
	members := []map[string]any{}
	for rows.Next() {
		var uid int64
		var display, email, role string
		var lead sql.NullInt64
		var balance float64
		var removed, blocked bool
		if rows.Scan(&uid, &display, &email, &role, &lead, &balance, &removed, &blocked) != nil {
			bmFail(w)
			return
		}
		item := map[string]any{"id": pubid.Of(uid), "name": display, "email": email, "role": role, "lead_id": pubid.OfNull(lead), "removed": removed, "disabled": blocked}
		if bm || role != "manager" || uid == httpx.UserID(r) {
			item["balance"] = billing.WholeCredits(balance)
		}
		members = append(members, item)
	}
	if rows.Err() != nil {
		bmFail(w)
		return
	}
	data := map[string]any{"id": pubid.Of(id), "name": name, "shared_team_id": pubid.Of(shared), "members": members}
	if !bm {
		snap, err := a.Billing.Snapshot(ctx, httpx.UserID(r))
		if err != nil {
			bmFail(w)
			return
		}
		data["available"] = snap.Available
	}
	httpx.OK(w, data)
}

// Includes projects without linked work, archived work and jobs created via
// non-work endpoints. Always derive the account boundary from the logged-in manager.
func (a *App) enterpriseActivity(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	id, err := a.managedCompany(r)
	if err != nil {
		httpx.Error(w, "仅企业经理可查看", 403)
		return
	}
	user := httpx.QueryID(r, "user")
	query := map[string]string{
		"works": `SELECT w.id,t.id,w.assignee_id,w.title,w.status,w.updated_at,w.id,NULL FROM ai_work_items w JOIN ai_teams t ON t.id=w.team_id
            WHERE t.enterprise_id=? AND (t.owner_id=? OR ` + collab.NotManagerHome + `) AND (?=0 OR w.assignee_id=? OR w.created_by=?) AND w.title LIKE ?`,
		"projects": `SELECT p.id,t.id,p.user_id,p.name,IF(p.deleted_at IS NULL,'active','trash'),p.updated_at,NULL,p.id FROM ai_projects p JOIN ai_teams t ON t.id=p.team_id
            WHERE t.enterprise_id=? AND (t.owner_id=? OR ` + collab.NotManagerHome + `) AND (?=0 OR p.user_id=? OR t.owner_id=?) AND p.name LIKE ?`,
		"runs": `SELECT f.id,COALESCE(f.team_id,p.team_id,0),f.user_id,f.title,f.status,f.created_at,f.work_id,p.id FROM ai_flow_runs f
            LEFT JOIN ai_projects p ON p.id=f.project_id LEFT JOIN ai_teams t ON t.id=COALESCE(f.team_id,p.team_id)
            LEFT JOIN ai_enterprise_runs er ON er.run_id=f.id
            WHERE COALESCE(t.enterprise_id,er.enterprise_id)=? AND (
                (t.id IS NOT NULL AND (t.owner_id=? OR ` + collab.NotManagerHome + `))
                OR (t.id IS NULL AND (f.user_id=? OR NOT EXISTS(SELECT 1 FROM ai_enterprise_accounts own WHERE own.user_id=f.user_id AND own.enterprise_id=er.enterprise_id AND own.role='manager')))
            ) AND (?=0 OR f.user_id=?) AND f.title LIKE ?`,
	}[r.URL.Query().Get("kind")]
	if query == "" {
		bmInvalid(w)
		return
	}
	viewer := httpx.UserID(r)
	args := []any{id, viewer, user, user, user}
	if r.URL.Query().Get("kind") == "runs" {
		args = []any{id, viewer, viewer, user, user}
	}
	rows, err := a.DB.QueryContext(ctx, query+" ORDER BY 6 DESC,1 DESC LIMIT 26 OFFSET ?", append(args, bmSearch(r), bmOffset(r))...)
	if err != nil {
		bmFail(w)
		return
	}
	bmList(w, rows, func() (map[string]any, error) {
		var item, team, uid int64
		var work, project sql.NullInt64
		var title, status, updated string
		err := rows.Scan(&item, &team, &uid, &title, &status, &updated, &work, &project)
		return map[string]any{"id": pubid.Of(item), "team_id": pubid.Of(team), "user_id": pubid.Of(uid), "title": title, "status": status, "updated_at": updated, "work_id": pubid.OfNull(work), "project_id": pubid.OfNull(project)}, err
	})
}

// Apps without a work version still have reviewable final outputs. Never send
// raw graph parameters, gateway jobs, private talent records or credentials.
func (a *App) enterpriseResults(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	ctx, run := r.Context(), httpx.PathInt64(r, "id")
	var one int
	if a.DB.QueryRowContext(ctx, `SELECT 1 FROM ai_flow_runs f LEFT JOIN ai_projects p ON p.id=f.project_id
        LEFT JOIN ai_teams t ON t.id=COALESCE(f.team_id,p.team_id)
        LEFT JOIN ai_enterprise_runs er ON er.run_id=f.id
        JOIN ai_enterprise_accounts viewer ON viewer.enterprise_id=COALESCE(t.enterprise_id,er.enterprise_id) AND viewer.role='manager'
        WHERE f.id=? AND viewer.user_id=? AND viewer.removed_at IS NULL AND f.work_id IS NULL
        AND ((t.id IS NOT NULL AND (t.owner_id=viewer.user_id OR `+collab.NotManagerHome+`))
          OR (t.id IS NULL AND (f.user_id=viewer.user_id OR NOT EXISTS(SELECT 1 FROM ai_enterprise_accounts own WHERE own.user_id=f.user_id AND own.enterprise_id=er.enterprise_id AND own.role='manager'))))`, run, httpx.UserID(r)).Scan(&one) != nil {
		httpx.Error(w, "记录不存在或无权查看", 404)
		return
	}
	rows, err := a.DB.QueryContext(ctx, `SELECT item_index,status,final_json FROM ai_flow_run_items WHERE run_id=? ORDER BY item_index LIMIT 26 OFFSET ?`, run, bmOffset(r))
	if err != nil {
		bmFail(w)
		return
	}
	bmList(w, rows, func() (map[string]any, error) {
		var idx int
		var status string
		var raw []byte
		if err := rows.Scan(&idx, &status, &raw); err != nil {
			return nil, err
		}
		var values []flowrun.Value
		if len(raw) > 0 {
			if err := json.Unmarshal(raw, &values); err != nil {
				return nil, err
			}
		}
		outputs := []flowrun.Value{}
		for _, v := range values {
			out := flowrun.Value{Kind: v.Kind, Text: v.Text}
			if strings.HasPrefix(v.URL, "/storage/") && !strings.HasPrefix(v.URL, "/storage/private/") && !strings.Contains(v.URL, "..") || storage.IsImageCDN(v.URL) {
				out.URL = v.URL
			}
			if out.URL != "" || out.Text != "" {
				outputs = append(outputs, out)
			}
		}
		return map[string]any{"index": idx, "status": status, "outputs": outputs}, nil
	})
}

package handlers

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"

	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
	"creator-backend/internal/security"
	"github.com/go-sql-driver/mysql"
	"golang.org/x/crypto/bcrypt"
)

const signupCredits = 20

type registration struct {
	Email, Password, Name, Code string
	AccountType                 string `json:"account_type"`
	EnterpriseName              string `json:"enterprise_name"`
	InviteCode                  string `json:"invite_code"`
	EmployeeInvite              string `json:"employee_invite"`
}

func (a *App) checkInviteCode(w http.ResponseWriter, given string) bool {
	code := a.Cfg.RegisterInviteCode
	if code == "" {
		return true
	}
	given = strings.TrimSpace(given)
	if given == "" {
		httpx.Error(w, "invite_required", 403)
		return false
	}
	if subtle.ConstantTimeCompare([]byte(given), []byte(code)) != 1 {
		httpx.Error(w, "invalid_invite_code", 403)
		return false
	}
	return true
}

// Used for throttling and rewards only. The exact address receives the OTP and
// remains the login identity. Keep the migration's historical keys in sync.
func signupMailbox(email string) string {
	local, domain, _ := strings.Cut(strings.ToLower(strings.TrimSpace(email)), "@")
	local, _, _ = strings.Cut(local, "+")
	if domain == "gmail.com" || domain == "googlemail.com" {
		domain = "gmail.com"
		local = strings.ReplaceAll(local, ".", "")
	}
	return local + "@" + domain
}

func duplicateEntry(err error) bool {
	var dup *mysql.MySQLError
	return errors.As(err, &dup) && dup.Number == 1062
}

func (a *App) Register(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	var in registration
	if httpx.ReadJSON(r, &in) != nil {
		httpx.Error(w, "请求格式错误", 400)
		return
	}
	if !a.checkInviteCode(w, in.InviteCode) {
		return
	}
	in.Email = strings.ToLower(strings.TrimSpace(in.Email))
	in.EnterpriseName = strings.TrimSpace(in.EnterpriseName)
	in.Name = strings.TrimSpace(in.Name)
	if !validMailbox(in.Email) {
		httpx.Error(w, "invalid_email", 422)
		return
	}
	if in.Name == "" {
		in.Name, _, _ = strings.Cut(in.Email, "@")
	}
	if utf8.RuneCountInString(in.Name) > 120 || utf8.RuneCountInString(in.Password) < 8 || len(in.Password) > 72 || strings.TrimSpace(in.Password) == "" {
		httpx.Error(w, "昵称最多 120 字，密码至少 8 个字符且不超过 72 字节", 422)
		return
	}
	switch in.AccountType {
	case "personal":
		if in.EnterpriseName != "" {
			httpx.Error(w, "个人版无需填写企业名称", 422)
			return
		}
	case "enterprise":
		if !enterpriseName(in.EnterpriseName) || in.EmployeeInvite != "" {
			httpx.Error(w, "请填写新企业名称，最多 80 字。受邀员工请从邀请链接加入", 422)
			return
		}
	default:
		httpx.Error(w, "请选择个人版或企业版", 422)
		return
	}
	if !a.mailReady() {
		httpx.Error(w, "注册验证暂不可用，请稍后再试", 503)
		return
	}
	if len(in.Code) != 6 || strings.Trim(in.Code, "0123456789") != "" {
		httpx.Error(w, "请输入 6 位邮箱验证码", 422)
		return
	}
	ip := a.mailDigest(mailSource(r))
	if !a.mailLimit(w, r, "register:verify:"+ip, 600, 40) ||
		!a.mailLimit(w, r, "register:attempt:"+a.mailDigest(signupMailbox(in.Email)), 600, 15) {
		return
	}
	ctx := r.Context()
	if !a.verifyMail(w, r, mailInput{Email: in.Email, Purpose: "register", Code: in.Code}, mailAccount{}) {
		return
	}
	// Only verified self-service registrations consume this quota. An office
	// onboarding a team through valid invitations does not use it up.
	if in.EmployeeInvite == "" && !a.mailLimit(w, r, "register:verified:"+ip, 86400, 5) {
		return
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(in.Password), bcrypt.DefaultCost)
	if err != nil {
		httpx.Error(w, "无法设置密码", 500)
		return
	}
	fail := func() { httpx.Error(w, "注册失败，请重新获取验证码后再试", 500) }
	tx, err := a.DB.BeginTx(ctx, nil)
	if err != nil {
		fail()
		return
	}
	defer tx.Rollback()
	if in.EmployeeInvite != "" {
		// Registration never attaches an existing account. The employee still
		// reviews the supervisor and confirms membership on the join page.
		digest := sha256.Sum256([]byte(in.EmployeeInvite))
		var email string
		if tx.QueryRowContext(ctx, `SELECT email FROM ai_enterprise_invitations WHERE token_hash=?
            AND revoked_at IS NULL AND accepted_at IS NULL AND expires_at>NOW() FOR UPDATE`, digest[:]).Scan(&email) != nil || !strings.EqualFold(email, in.Email) {
			httpx.Error(w, "邀请已失效或邮箱与邀请不符，请核对后重新获取验证码", 409)
			return
		}
	}
	result, err := tx.ExecContext(ctx, "INSERT INTO users(email,password_hash,name,credits_balance) VALUES(?,?,?,0)", in.Email, hash, in.Name)
	if duplicateEntry(err) {
		httpx.Error(w, "email_taken", 409)
		return
	}
	if err != nil {
		fail()
		return
	}
	uid, _ := result.LastInsertId()
	if in.AccountType == "enterprise" {
		res, err := tx.ExecContext(ctx, "INSERT INTO ai_enterprises(name) VALUES(?)", in.EnterpriseName)
		if duplicateEntry(err) {
			httpx.Error(w, "企业名称已使用，请更换名称后重新获取验证码", 409)
			return
		}
		if err != nil {
			fail()
			return
		}
		company, _ := res.LastInsertId()
		if openEnterpriseAccount(ctx, tx, company, 0, uid, enterpriseInput{Action: "create", Role: "manager", Name: in.Name}) != nil {
			fail()
			return
		}
	}
	if recordSignup(ctx, tx, uid, in.Email, in.EmployeeInvite == "") != nil {
		fail()
		return
	}
	token, err := security.SignJWT(a.Cfg.AppKey, map[string]any{"sub": pubid.Encode(uid)}, a.Cfg.JWTTTLSeconds)
	if err != nil || tx.Commit() != nil {
		fail()
		return
	}
	httpx.OK(w, map[string]any{"token": token, "user": a.loadUser(r, uid)}, http.StatusCreated)
}

func recordSignup(ctx context.Context, tx *sql.Tx, uid int64, email string, eligible bool) error {
	key := sha256.Sum256([]byte(signupMailbox(email)))
	credits := 0
	if eligible {
		credits = signupCredits
	}
	_, err := tx.ExecContext(ctx, "INSERT INTO ai_signup_claims(mailbox_hash,user_id,credits) VALUES(?,?,?)", key[:], uid, credits)
	if duplicateEntry(err) {
		return nil
	}
	if err != nil || credits == 0 {
		return err
	}
	if _, err = tx.ExecContext(ctx, "UPDATE users SET credits_balance=? WHERE id=?", credits, uid); err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO ai_credit_transactions
        (user_id,delta,credits,balance_after,available_after,reason,label,ref_type,ref_id)
        VALUES(?,?,?,?,?,'grant','首次注册赠送','signup',?)`, uid, credits, credits, credits, credits, uid)
	return err
}

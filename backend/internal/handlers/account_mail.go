package handlers

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"fmt"
	"log"
	"math/big"
	"net"
	"net/http"
	"net/mail"
	"strings"
	"time"

	"creator-backend/internal/httpx"
	"golang.org/x/crypto/bcrypt"
)

type mailInput struct {
	Email      string
	Purpose    string
	Code       string
	Password   string
	InviteCode string `json:"invite_code"`
}

type mailAccount struct {
	id, version int64
	email, hash string
}

func (a *App) mailReady() bool {
	return a.RDB != nil && a.RDB.RDB != nil && a.Cfg.AuthMode == "jwt" && strings.HasPrefix(a.Cfg.AccountMailURL, "https://") && len(a.Cfg.AccountMailKey) >= 32
}

func (a *App) mailDigest(parts ...any) string {
	mac := hmac.New(sha256.New, []byte(a.Cfg.AccountMailKey))
	for _, v := range parts {
		fmt.Fprint(mac, v, "\x00")
	}
	return fmt.Sprintf("%x", mac.Sum(nil))
}

func (a *App) mailScope(in mailInput, u mailAccount) string {
	return "account:otp:" + a.mailDigest(in.Purpose, in.Email, u.id, u.version)
}

func validMailbox(email string) bool {
	addr, err := mail.ParseAddress(email)
	_, domain, ok := strings.Cut(email, "@")
	return err == nil && addr.Address == email && ok && len(email) <= 190 &&
		strings.Contains(domain, ".") && !strings.ContainsAny(email, " ;,<>\r\n\"")
}

// Only the local reverse proxy overwrites X-Real-IP. Group IPv6 privacy addresses.
func mailSource(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	ip := net.ParseIP(host)
	if ip.IsLoopback() {
		if forwarded := net.ParseIP(r.Header.Get("X-Real-IP")); forwarded != nil {
			ip = forwarded
		}
	}
	if ip.To4() == nil {
		ip = ip.Mask(net.CIDRMask(64, 128))
	}
	return ip.String()
}

func (a *App) readMail(w http.ResponseWriter, r *http.Request) (mailInput, bool) {
	var in mailInput
	if !a.mailReady() {
		httpx.Error(w, "邮件服务暂不可用", 503)
		return in, false
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	if httpx.ReadJSON(r, &in) != nil {
		httpx.Error(w, "请求格式错误", 400)
		return in, false
	}
	in.Email = strings.ToLower(strings.TrimSpace(in.Email))
	if !validMailbox(in.Email) {
		httpx.Error(w, "请输入有效邮箱", 422)
		return in, false
	}
	if in.Purpose != "reset" && in.Purpose != "change" && in.Purpose != "register" {
		httpx.Error(w, "无效的验证用途", 400)
		return in, false
	}
	if in.Purpose == "change" {
		if _, ok := httpx.AuthedUserID(r); !ok {
			httpx.Error(w, "请先登录", 401)
			return in, false
		}
	}
	return in, true
}

// Use the stored address only for recovery. Never rely on a case/accent-insensitive SQL match for delivery.
func (a *App) mailUser(r *http.Request, in mailInput) (mailAccount, error) {
	var u mailAccount
	query := "SELECT id,auth_version,email,password_hash FROM users WHERE email=?"
	var value any = in.Email
	if in.Purpose == "change" {
		query = "SELECT id,auth_version,email,password_hash FROM users WHERE id=?"
		value = httpx.UserID(r)
	}
	err := a.DB.QueryRowContext(r.Context(), query, value).Scan(&u.id, &u.version, &u.email, &u.hash)
	if err != nil {
		return u, err
	}
	if in.Purpose == "reset" && !strings.EqualFold(u.email, in.Email) {
		return u, sql.ErrNoRows
	}
	if in.Purpose == "change" && (u.version != httpx.SessionVersion(r) || bcrypt.CompareHashAndPassword([]byte(u.hash), []byte(in.Password)) != nil) {
		return u, sql.ErrNoRows
	}
	return u, nil
}

const throttleMail = `
local n=redis.call('INCR',KEYS[1])
if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end
return n`

func (a *App) mailLimit(w http.ResponseWriter, r *http.Request, key string, seconds, limit int) bool {
	n, err := a.RDB.RDB.Eval(r.Context(), throttleMail, []string{"account:limit:" + key}, seconds).Int()
	if err != nil {
		httpx.Error(w, "验证服务暂不可用", 503)
		return false
	}
	if n > limit {
		httpx.Error(w, "操作过于频繁，请稍后再试", 429)
		return false
	}
	return true
}

func (a *App) MailCode(w http.ResponseWriter, r *http.Request) {
	in, ok := a.readMail(w, r)
	if !ok {
		return
	}
	ip := a.mailDigest(mailSource(r))
	if !a.mailLimit(w, r, "ip:"+ip, 600, 60) {
		return
	}
	if in.Purpose == "change" && !a.mailLimit(w, r, "user:"+a.mailDigest(httpx.UserID(r)), 600, 6) {
		return
	}
	target := a.mailDigest(in.Email)
	signup := in.Purpose == "register"
	if signup {
		if !a.checkInviteCode(w, in.InviteCode) ||
			!a.mailLimit(w, r, "register:send:"+ip, 600, 8) ||
			!a.mailLimit(w, r, "register:day:"+ip, 86400, 30) {
			return
		}
		target = a.mailDigest("register", signupMailbox(in.Email))
	}
	if !a.mailLimit(w, r, "minute:"+target, 60, 1) || !a.mailLimit(w, r, "hour:"+target, 3600, 6) {
		return
	}
	u, err := a.mailUser(r, in)
	if err != nil && err != sql.ErrNoRows {
		httpx.Error(w, "验证服务暂不可用", 503)
		return
	}
	if in.Purpose == "change" {
		if err != nil {
			httpx.Error(w, "当前密码不正确", 422)
			return
		}
		var taken bool
		if a.DB.QueryRowContext(r.Context(), "SELECT EXISTS(SELECT 1 FROM users WHERE email=?)", in.Email).Scan(&taken) != nil || taken {
			httpx.Error(w, "该邮箱不可用", 409)
			return
		}
	}
	// Public flows return the same acceptance response for an ineligible address.
	if (signup && err == sql.ErrNoRows) || (!signup && err == nil) {
		if signup && !a.mailLimit(w, r, "register:outbound", 3600, 300) {
			return
		}
		n, err := rand.Int(rand.Reader, big.NewInt(1000000))
		if err != nil {
			httpx.Error(w, "验证服务暂不可用", 503)
			return
		}
		code := fmt.Sprintf("%06d", n)
		scope := a.mailScope(in, u)
		digest := a.mailDigest(scope, code)
		if a.RDB.RDB.Eval(r.Context(), `redis.call('DEL',KEYS[2]);return redis.call('SET',KEYS[1],ARGV[1],'EX',600)`, []string{scope, scope + ":attempts"}, digest).Err() != nil {
			httpx.Error(w, "验证服务暂不可用", 503)
			return
		}
		to := in.Email
		if in.Purpose == "reset" {
			to = u.email
		}
		deliver := func() bool {
			ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
			defer cancel()
			if a.sendMailCode(ctx, to, in.Purpose, code) {
				return true
			}
			log.Print("account mail delivery unavailable")
			a.RDB.RDB.Eval(context.Background(), `if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end return 0`, []string{scope}, digest)
			return false
		}
		if in.Purpose == "reset" {
			go deliver()
		} else if !deliver() {
			httpx.Error(w, "邮件发送失败，请稍后重试", 502)
			return
		}
	}
	httpx.OK(w, map[string]bool{"accepted": true})
}

var accountMailHTTP = &http.Client{Timeout: 10 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

func (a *App) sendMailCode(ctx context.Context, to, purpose, code string) bool {
	body, _ := json.Marshal(map[string]string{"to": to, "code": code, "purpose": purpose})
	req, err := http.NewRequestWithContext(ctx, "POST", strings.TrimRight(a.Cfg.AccountMailURL, "/")+"/code", bytes.NewReader(body))
	if err != nil {
		return false
	}
	req.Header.Set("Authorization", "Bearer "+a.Cfg.AccountMailKey)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "Artoday-Account-Service/1.0")
	res, err := accountMailHTTP.Do(req)
	if err != nil {
		return false
	}
	defer res.Body.Close()
	return res.StatusCode == 204
}

const redeemMail = `
local digest=redis.call('GET',KEYS[1])
if not digest then return 0 end
if digest==ARGV[1] then redis.call('DEL',KEYS[1],KEYS[2]);return 1 end
local attempts=redis.call('INCR',KEYS[2])
if attempts==1 then redis.call('EXPIRE',KEYS[2],600) end
if attempts>=5 then redis.call('DEL',KEYS[1]) end
return 0`

func (a *App) verifyMail(w http.ResponseWriter, r *http.Request, in mailInput, u mailAccount) bool {
	scope := a.mailScope(in, u)
	valid, err := a.RDB.RDB.Eval(r.Context(), redeemMail, []string{scope, scope + ":attempts"}, a.mailDigest(scope, in.Code)).Int()
	if err != nil {
		httpx.Error(w, "验证服务暂不可用", 503)
		return false
	}
	if valid != 1 {
		httpx.Error(w, "验证信息有误或已过期", 422)
		return false
	}
	return true
}

func (a *App) FinishMail(w http.ResponseWriter, r *http.Request) {
	in, ok := a.readMail(w, r)
	if !ok {
		return
	}
	change := r.URL.Path == "/api/auth/change-email"
	if in.Purpose == "register" || change != (in.Purpose == "change") || len(in.Code) != 6 || (!change && (len(in.Password) < 8 || len(in.Password) > 72)) {
		httpx.Error(w, "请检查验证码和密码长度", 422)
		return
	}
	if !a.mailLimit(w, r, "verify:"+a.mailDigest(in.Email), 600, 15) {
		return
	}
	if change && !a.mailLimit(w, r, "user:"+a.mailDigest(httpx.UserID(r)), 600, 6) {
		return
	}
	u, err := a.mailUser(r, in)
	if err != nil {
		httpx.Error(w, "验证信息有误或已过期", 422)
		return
	}
	if !a.verifyMail(w, r, in, u) {
		return
	}
	query := "UPDATE users SET email=?,auth_version=auth_version+1 WHERE id=? AND auth_version=?"
	value := in.Email
	if !change {
		hash, err := bcrypt.GenerateFromPassword([]byte(in.Password), bcrypt.DefaultCost)
		if err != nil {
			httpx.Error(w, "无法重设密码", 500)
			return
		}
		query = "UPDATE users SET password_hash=?,auth_version=auth_version+1 WHERE id=? AND auth_version=?"
		value = string(hash)
	}
	result, err := a.DB.ExecContext(r.Context(), query, value, u.id, u.version)
	if err != nil {
		httpx.Error(w, "更新失败，请检查邮箱或重新验证", 409)
		return
	}
	if n, _ := result.RowsAffected(); n != 1 {
		httpx.Error(w, "账号已变更，请重新验证", 409)
		return
	}
	httpx.OK(w, map[string]bool{"ok": true})
}

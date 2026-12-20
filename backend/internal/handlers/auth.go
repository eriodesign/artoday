package handlers

import (
	"database/sql"
	"net/http"
	"strings"

	"creator-backend/internal/db"
	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
	"creator-backend/internal/security"

	"golang.org/x/crypto/bcrypt"
)

// AuthConfig handles GET /api/auth/config (public): what the sign-up form needs to show.
func (a *App) AuthConfig(w http.ResponseWriter, r *http.Request) {
	httpx.OK(w, map[string]any{"account_mail": a.mailReady(), "signup_credits": signupCredits, "invite_required": a.Cfg.RegisterInviteCode != ""})
}

func (a *App) Login(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Email    string `json:"email"`
		Password string `json:"password"`
	}
	if err := httpx.ReadJSON(r, &body); err != nil {
		httpx.Error(w, "invalid_json", http.StatusBadRequest)
		return
	}
	email := strings.ToLower(strings.TrimSpace(body.Email))
	if email == "" || body.Password == "" {
		httpx.Error(w, "invalid_credentials", http.StatusUnauthorized)
		return
	}

	var uid int64
	var version int64
	var hash string
	var err error
	if email == "bm" {
		err = a.DB.QueryRowContext(r.Context(), "SELECT u.id,u.password_hash,u.auth_version FROM users u JOIN ai_bm_account b ON b.user_id=u.id WHERE b.singleton=1").Scan(&uid, &hash, &version)
	} else {
		err = a.DB.QueryRowContext(r.Context(), "SELECT id, password_hash, auth_version FROM users WHERE email = ?", email).Scan(&uid, &hash, &version)
	}
	if err != nil {
		httpx.Error(w, "invalid_credentials", http.StatusUnauthorized)
		return
	}
	if err := bcrypt.CompareHashAndPassword([]byte(hash), []byte(body.Password)); err != nil {
		httpx.Error(w, "invalid_credentials", http.StatusUnauthorized)
		return
	}

	if !a.accountEnabled(r.Context(), uid) {
		httpx.Error(w, "account_disabled", 403)
		return
	}
	token, err := security.SignJWT(a.Cfg.AppKey, map[string]any{"sub": pubid.Encode(uid), "ver": version}, a.Cfg.JWTTTLSeconds)
	if err != nil {
		httpx.Error(w, "jwt_sign_failed", http.StatusInternalServerError)
		return
	}
	httpx.OK(w, map[string]any{
		"token": token,
		"user":  a.loadUser(r, uid),
	})
}

func (a *App) Me(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	u := a.loadUser(r, uid)
	if u == nil {
		httpx.Error(w, "user_not_found", http.StatusNotFound)
		return
	}
	httpx.OK(w, u)
}

func (a *App) Logout(w http.ResponseWriter, r *http.Request) {
	httpx.OK(w, map[string]any{"ok": true})
}

func (a *App) loadUser(r *http.Request, uid int64) map[string]any {
	var id int64
	var email, createdAt string
	var name, avatar, occupation, bio sql.NullString
	var credits float64
	var kind, enterprise, role string
	var company, home, shared sql.NullInt64
	err := a.DB.QueryRowContext(r.Context(),
		`SELECT u.id,u.email,u.name,u.avatar_url,u.credits_balance,u.created_at,u.occupation,u.bio,
    IF(m.user_id IS NULL,'personal','enterprise'),m.enterprise_id,COALESCE(e.name,'原协作空间'),COALESCE(m.role,''),m.home_team_id,e.shared_team_id
    FROM users u LEFT JOIN ai_enterprise_accounts m ON m.user_id=u.id LEFT JOIN ai_enterprises e ON e.id=m.enterprise_id WHERE u.id=? AND m.removed_at IS NULL ORDER BY m.enterprise_id LIMIT 1`, uid,
	).Scan(&id, &email, &name, &avatar, &credits, &createdAt, &occupation, &bio, &kind, &company, &enterprise, &role, &home, &shared)
	if err != nil {
		return nil
	}
	super := a.isSuperAdmin(r.Context(), id)
	if super {
		kind = "bm"
	}
	if kind != "enterprise" {
		enterprise = ""
	}
	return map[string]any{
		"account_type": kind, "enterprise_id": pubid.OfNull(company), "enterprise_name": enterprise, "enterprise_role": role,
		"home_workspace_id": pubid.OfNull(home), "shared_workspace_id": pubid.OfNull(shared),
		"creation_defaults": a.creationSettings(r.Context(), id),
		"is_super_admin":    super,
		"demo_mode":         a.Cfg.DemoOnly && !a.Billing.Enabled(),
		"admin_studio":      super && a.Cfg.AdminStudio,
		"id":                pubid.Of(id),
		"email":             email,
		"name":              db.NullStr(name),
		"avatar_url":        db.NullStr(avatar),
		"occupation":        db.NullStr(occupation),
		"bio":               db.NullStr(bio),
		"credits_balance":   credits,
		"credits_per_usd":   a.Cfg.CreditsPerUSD,
		"is_admin":          super || a.isListedAdmin(id),
		"created_at":        createdAt,
	}
}

// UpdateProfile keeps email and authentication settings outside display preferences.
func (a *App) UpdateProfile(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	var body struct {
		Name       string `json:"name"`
		Occupation string `json:"occupation"`
		Bio        string `json:"bio"`
		AvatarID   string `json:"avatar_id"`
	}
	if err := httpx.ReadJSON(r, &body); err != nil {
		httpx.Error(w, "invalid_json", http.StatusBadRequest)
		return
	}
	body.Name = strings.TrimSpace(body.Name)
	if body.Name == "" || len([]rune(body.Name)) > 120 || len([]rune(body.Occupation)) > 80 || len([]rune(body.Bio)) > 500 {
		httpx.Error(w, "invalid_profile", http.StatusUnprocessableEntity)
		return
	}
	var avatar sql.NullString
	if body.AvatarID != "" {
		err := a.DB.QueryRowContext(r.Context(), "SELECT url FROM ai_assets WHERE user_id = ? AND id = ? AND type = 'image' AND source = 'upload'", uid, pubid.FromAny(body.AvatarID)).Scan(&avatar)
		if err != nil || !avatar.Valid || len(avatar.String) > 500 {
			httpx.Error(w, "invalid_avatar", http.StatusUnprocessableEntity)
			return
		}
	}
	if _, err := a.DB.ExecContext(r.Context(), "UPDATE users SET name=?, occupation=?, bio=?, avatar_url=COALESCE(?,avatar_url) WHERE id=?", body.Name, strings.TrimSpace(body.Occupation), strings.TrimSpace(body.Bio), avatar, uid); err != nil {
		httpx.Error(w, "profile_update_failed", http.StatusInternalServerError)
		return
	}
	a.Me(w, r)
}

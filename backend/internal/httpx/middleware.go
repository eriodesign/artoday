package httpx

import (
	"context"
	"log"
	"net/http"
	"runtime/debug"
	"strconv"
	"strings"

	"creator-backend/internal/config"
	"creator-backend/internal/pubid"
	"creator-backend/internal/redisx"
	"creator-backend/internal/security"
)

var publicPaths = map[string]bool{
	"/api/viral-share":                     true,
	"/api/viral-share/media":               true,
	"/api/health":                          true,
	"/api/review":                          true,
	"/api/auth/mail-code":                  true,
	"/api/auth/reset-password":             true,
	"/api/auth/register":                   true,
	"/api/auth/config":                     true,
	"/api/auth/login":                      true,
	"/api/rust-ai/status":                  true,
	"/api/rust-ai/models":                  true,
	"/api/internal/workflow/node-done":     true,
	"/api/internal/workflow/node-progress": true,
	"/api/internal/storage/upload-b64":     true,
	"/api/internal/metrics/provider-call":  true,
	"/api/billing/webhook":                 true,
}

func Recover(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if rec := recover(); rec != nil {
				log.Printf("[panic] %s %s: %v\n%s", r.Method, r.URL.Path, rec, string(debug.Stack()))
				Error(w, "internal_server_error", http.StatusInternalServerError)
			}
		}()
		next.ServeHTTP(w, r)
	})
}

func Cors(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin == "" {
			origin = "*"
		}
		h := w.Header()
		h.Set("Access-Control-Allow-Origin", origin)
		h.Set("Access-Control-Allow-Credentials", "true")
		h.Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS, PATCH")
		h.Set("Access-Control-Allow-Headers", "Content-Type, Authorization, If-Match, X-Requested-With, X-User-Id, X-Worker-Token, X-Workspace-ID, X-Preview-Source")
		h.Set("Access-Control-Max-Age", "86400")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func JwtAuth(cfg *config.Config) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			path := r.URL.Path
			// Static storage files and non-API paths pass through without auth.
			if !strings.HasPrefix(path, "/api/") {
				next.ServeHTTP(w, r)
				return
			}

			// Mock auth mode
			if cfg.AuthMode == "mock" {
				uid := cfg.MockUserID
				if raw := strings.TrimSpace(r.Header.Get("X-User-Id")); raw != "" {
					if parsed, ok := pubid.Parse(raw); ok {
						uid = parsed
					}
				}
				if uid <= 0 {
					uid = 1
				}
				ctx := WithUserID(r.Context(), uid)
				next.ServeHTTP(w, r.WithContext(ctx))
				return
			}

			// Extract optional Bearer token even on public paths (e.g. /api/rust-ai/status)
			// so authenticated users can see personal balance while unauthenticated callers still succeed.
			token := extractBearer(r)
			if token != "" {
				if payload, reason := security.VerifyJWT(cfg.AppKey, token); reason == "" {
					if uid := parseSub(payload["sub"]); uid > 0 {
						version, _ := payload["ver"].(float64)
						ctx := WithUserID(WithAuthToken(r.Context(), token), uid)
						ctx = context.WithValue(ctx, sessionVersion{}, int64(version))
						r = r.WithContext(ctx)
						next.ServeHTTP(w, r)
						return
					}
				}
			}

			if publicPaths[path] {
				next.ServeHTTP(w, r)
				return
			}
			// Personal ck_ keys apply only to /api/v1/*. Leave authentication and the database lookup to handlers.apiAuth.
			if strings.HasPrefix(path, "/api/v1/") && strings.HasPrefix(token, "ck_") {
				next.ServeHTTP(w, r)
				return
			}
			// Long-lived MCP tokens (atm_dev_ and atm_prod_) only access /api/mcp/resolve. handlers.ResolveMCPAgent checks the environment and owner.
			if path == "/api/mcp/resolve" && (strings.HasPrefix(token, "atm_dev_") || strings.HasPrefix(token, "atm_prod_")) {
				next.ServeHTTP(w, r)
				return
			}

			if token == "" {
				Error(w, "unauthenticated", http.StatusUnauthorized)
				return
			}
			_, reason := security.VerifyJWT(cfg.AppKey, token)
			if reason == "" {
				reason = "invalid_subject"
			}
			Error(w, reason, http.StatusUnauthorized)
		})
	}
}

func AIRateLimit(cfg *config.Config, rdb *redisx.Client, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		uid := UserID(r)
		if errCode, retryAfter := rdb.AllowAIRateLimit(r.Context(), uid, cfg.AIRateLimitMin, cfg.AIRateLimitHour); errCode != "" {
			w.Header().Set("Retry-After", strconv.Itoa(retryAfter))
			Error(w, errCode, http.StatusTooManyRequests, map[string]any{"retry_after": retryAfter})
			return
		}
		next(w, r)
	}
}

func extractBearer(r *http.Request) string {
	auth := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(auth) > 7 && strings.EqualFold(auth[:7], "Bearer ") {
		return strings.TrimSpace(auth[7:])
	}
	return ""
}

// parseSub reads the user id from the JWT subject: a public id (current
// tokens) or a number (tokens issued before public ids).
func parseSub(v any) int64 {
	return pubid.FromAny(v)
}

type sessionVersion struct{}

func SessionVersion(r *http.Request) int64 {
	v, _ := r.Context().Value(sessionVersion{}).(int64)
	return v
}

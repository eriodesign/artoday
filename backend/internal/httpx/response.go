package httpx

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"

	"creator-backend/internal/pubid"
)

type ctxKey string

const (
	ctxUserID    ctxKey = "user_id"
	ctxAuthToken ctxKey = "auth_token"
)

func WithUserID(ctx context.Context, uid int64) context.Context {
	return context.WithValue(ctx, ctxUserID, uid)
}

// AuthedUserID returns only a verified JWT, mock or API key identity from context. UserID can fall back to 1.
func AuthedUserID(r *http.Request) (int64, bool) {
	v, ok := r.Context().Value(ctxUserID).(int64)
	return v, ok && v > 0
}

func UserID(r *http.Request) int64 {
	if v, ok := r.Context().Value(ctxUserID).(int64); ok && v > 0 {
		return v
	}
	return 1
}

func WithAuthToken(ctx context.Context, tok string) context.Context {
	return context.WithValue(ctx, ctxAuthToken, tok)
}

func AuthToken(r *http.Request) string {
	if v, ok := r.Context().Value(ctxAuthToken).(string); ok {
		return v
	}
	return ""
}

// OK writes standard envelope { code: 0, message: "ok", data: ... }.
func OK(w http.ResponseWriter, data any, status ...int) {
	code := http.StatusOK
	if len(status) > 0 && status[0] > 0 {
		code = status[0]
	}
	WriteJSON(w, code, map[string]any{
		"code":    0,
		"message": "ok",
		"data":    data,
	})
}

// Error writes standard error envelope { code: httpStatus, message: msg, data: data }.
func Error(w http.ResponseWriter, msg string, status int, data ...any) {
	if status <= 0 {
		status = http.StatusBadRequest
	}
	var d any
	if len(data) > 0 {
		d = data[0]
	}
	WriteJSON(w, status, map[string]any{
		"code":    status,
		"message": msg,
		"data":    d,
	})
}

func WriteJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(payload)
}

func ReadJSON(r *http.Request, dst any) error {
	if r.Body == nil {
		return nil
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, 50*1024*1024))
	if err != nil {
		return err
	}
	trimmed := strings.TrimSpace(string(body))
	if trimmed == "" {
		return nil
	}
	return json.Unmarshal([]byte(trimmed), dst)
}

func ReadJSONMap(r *http.Request) map[string]any {
	out := map[string]any{}
	_ = ReadJSON(r, &out)
	return out
}

// PathInt64 reads a database id from a path segment: a public id (pubid) or,
// for old links, a plain number. Invalid ids are 0.
func PathInt64(r *http.Request, name string) int64 {
	n, _ := pubid.Parse(r.PathValue(name))
	return n
}

// QueryID reads a database id from a query parameter (public id or legacy
// number); missing or invalid ids are 0.
func QueryID(r *http.Request, name string) int64 {
	n, _ := pubid.Parse(r.URL.Query().Get(name))
	return n
}

func QueryInt(r *http.Request, name string, def int) int {
	v := strings.TrimSpace(r.URL.Query().Get(name))
	if v == "" {
		return def
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		return def
	}
	return n
}

func QueryInt64(r *http.Request, name string, def int64) int64 {
	v := strings.TrimSpace(r.URL.Query().Get(name))
	if v == "" {
		return def
	}
	n, err := strconv.ParseInt(v, 10, 64)
	if err != nil {
		return def
	}
	return n
}

package httpx

import (
	"fmt"
	"net/http"
	"strconv"
	"sync"
	"time"

	"creator-backend/internal/redisx"
)

// UserRateLimit limits next to max calls per window per user, in a named
// bucket (`ratelimit:<bucket>:<uid>`). It uses the Redis sliding window when
// Redis is reachable and an in-process window otherwise — unlike AIRateLimit it
// never fails open, because the routes using it make outbound requests.
func UserRateLimit(rdb *redisx.Client, bucket string, max int, window time.Duration, next http.HandlerFunc) http.HandlerFunc {
	mem := &memWindow{hits: map[int64][]time.Time{}}
	return func(w http.ResponseWriter, r *http.Request) {
		uid := UserID(r)
		key := fmt.Sprintf("ratelimit:%s:%d", bucket, uid)
		ok, retry, err := rdb.AllowRate(r.Context(), key, int64(max), window)
		if err != nil {
			ok, retry = mem.allow(uid, max, window)
		}
		if !ok {
			w.Header().Set("Retry-After", strconv.Itoa(retry))
			Error(w, "操作太频繁，请稍后再试", http.StatusTooManyRequests, map[string]any{"error": "rate_limited", "retry_after": retry})
			return
		}
		next(w, r)
	}
}

type memWindow struct {
	mu   sync.Mutex
	hits map[int64][]time.Time
}

func (m *memWindow) allow(uid int64, max int, window time.Duration) (bool, int) {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := time.Now()
	list := m.hits[uid][:0]
	for _, t := range m.hits[uid] {
		if now.Sub(t) < window {
			list = append(list, t)
		}
	}
	if len(list) >= max {
		m.hits[uid] = list
		return false, int(window-now.Sub(list[0]))/int(time.Second) + 1
	}
	m.hits[uid] = append(list, now)
	if len(m.hits) > 10000 { // Remove expired entries to bound map growth in long-running processes.
		for k, v := range m.hits {
			if len(v) == 0 || now.Sub(v[len(v)-1]) >= window {
				delete(m.hits, k)
			}
		}
	}
	return true, 0
}

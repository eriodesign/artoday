package redisx

import (
	"context"
	"errors"
	"fmt"
	"math/rand"
	"time"

	"github.com/redis/go-redis/v9"
)

// ErrNoRedis is returned when no Redis client is configured.
var ErrNoRedis = errors.New("redis client nil")

// AllowRate is a generic sliding-window limiter on ZSET `key`: at most max calls
// per window. Returns (true, 0, nil) when allowed, (false, retryAfterSec, nil)
// when limited, and an error when Redis is unavailable (callers decide whether
// to fail open or fall back).
func (c *Client) AllowRate(ctx context.Context, key string, max int64, window time.Duration) (bool, int, error) {
	if c == nil || c.RDB == nil {
		return false, 0, ErrNoRedis
	}
	if max <= 0 {
		return true, 0, nil
	}
	now := time.Now()
	nowF := float64(now.UnixNano()) / 1e9
	cutoff := fmt.Sprintf("%f", nowF-window.Seconds())
	if err := c.RDB.ZRemRangeByScore(ctx, key, "-inf", "("+cutoff).Err(); err != nil {
		return false, 0, err
	}
	count, err := c.RDB.ZCard(ctx, key).Result()
	if err != nil {
		return false, 0, err
	}
	if count >= max {
		retry := int(window.Seconds())
		if oldest, err := c.RDB.ZRangeWithScores(ctx, key, 0, 0).Result(); err == nil && len(oldest) == 1 {
			if r := int(oldest[0].Score+window.Seconds()-nowF) + 1; r > 0 && r < retry {
				retry = r
			}
		}
		return false, retry, nil
	}
	member := fmt.Sprintf("%.6f-%d", nowF, rand.Intn(999999))
	if err := c.RDB.ZAdd(ctx, key, redis.Z{Score: nowF, Member: member}).Err(); err != nil {
		return false, 0, err
	}
	_ = c.RDB.Expire(ctx, key, window+time.Minute).Err()
	return true, 0, nil
}

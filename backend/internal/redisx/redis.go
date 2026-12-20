package redisx

import (
	"context"
	"encoding/json"
	"fmt"
	"math/rand"
	"time"

	"creator-backend/internal/config"

	"github.com/redis/go-redis/v9"
)

type Client struct {
	RDB *redis.Client
}

func New(cfg *config.Config) *Client {
	rdb := redis.NewClient(&redis.Options{
		Addr:         fmt.Sprintf("%s:%d", cfg.RedisHost, cfg.RedisPort),
		Password:     cfg.RedisPassword,
		DB:           cfg.RedisDB,
		DialTimeout:  2 * time.Second,
		ReadTimeout:  3 * time.Second,
		WriteTimeout: 3 * time.Second,
	})
	return &Client{RDB: rdb}
}

func (c *Client) Ping(ctx context.Context) error {
	if c == nil || c.RDB == nil {
		return fmt.Errorf("redis client nil")
	}
	return c.RDB.Ping(ctx).Err()
}

func (c *Client) PushTask(ctx context.Context, queue string, payload any) error {
	if c == nil || c.RDB == nil {
		return fmt.Errorf("redis client nil")
	}
	b, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	return c.RDB.LPush(ctx, queue, string(b)).Err()
}

func (c *Client) RPop(ctx context.Context, queue string) (string, error) {
	if c == nil || c.RDB == nil {
		return "", redis.Nil
	}
	return c.RDB.RPop(ctx, queue).Result()
}

// AllowAIRateLimit enforces sliding-window per-minute and per-hour limits on
// key `ratelimit:ai:<uid>`. Returns ("", 0) if allowed, or (errorCode, retryAfterSec).
// A configured limiter must authorize the entire operation atomically.
func (c *Client) AllowAIRateLimit(ctx context.Context, userID int64, maxMin, maxHour int64) (string, int) {
	return c.allowRateLimit(ctx, "ai", userID, maxMin, maxHour)
}

// Automatic form estimates must not consume the budget for actual model calls.
func (c *Client) AllowEstimateRateLimit(ctx context.Context, userID int64, maxMin, maxHour int64) (string, int) {
	return c.allowRateLimit(ctx, "estimate", userID, maxMin, maxHour)
}

var slidingLimit = redis.NewScript(`local now = tonumber(ARGV[1])
local perMinute, perHour = tonumber(ARGV[2]), tonumber(ARGV[3])
redis.call('ZREMRANGEBYSCORE',KEYS[1],'-inf',now-3600)
if perMinute>0 and redis.call('ZCOUNT',KEYS[1],now-60,'+inf')>=perMinute then return 1 end
if perHour>0 and redis.call('ZCARD',KEYS[1])>=perHour then return 2 end
redis.call('ZADD',KEYS[1],now,ARGV[4])
redis.call('EXPIRE',KEYS[1],3700)
return 0`)

func (c *Client) allowRateLimit(ctx context.Context, bucket string, userID, maxMin, maxHour int64) (string, int) {
	if maxMin <= 0 && maxHour <= 0 {
		return "", 0
	}
	if c == nil || c.RDB == nil || userID <= 0 {
		return "rate_limit_unavailable", 5
	}
	now := time.Now().UnixMicro()
	key := fmt.Sprintf("ratelimit:%s:%d", bucket, userID)
	member := fmt.Sprintf("%d-%d", now, rand.Uint64())
	n, err := slidingLimit.Run(ctx, c.RDB, []string{key}, float64(now)/1e6, maxMin, maxHour, member).Int()
	if err != nil {
		return "rate_limit_unavailable", 5
	}
	switch n {
	case 0:
		return "", 0
	case 1:
		return "rate_limited_minute", 60
	case 2:
		return "rate_limited_hour", 3600
	default:
		return "rate_limit_unavailable", 5
	}
}

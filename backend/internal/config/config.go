package config

import (
	"bufio"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

const DefaultMediaConcurrency = 400
const DefaultEngineDisplayName = "模型服务"

// Gateway modes.
const (
	GatewayInproc = "inproc"
	GatewayRemote = "remote"
)

func engineDisplayName(name string) string {
	name = strings.TrimSpace(name)
	switch name {
	case "", "星核引擎", "星河引擎":
		return DefaultEngineDisplayName
	default:
		return name
	}
}

type Config struct {
	AppName         string
	AppEnv          string
	WorkspaceCollab string
	AppDebug        bool
	AppVersion      string
	AppPort         int
	AppURL          string
	AppKey          string

	CollabWSPort int
	// BindHost defaults HTTP and collaboration sockets to loopback. Containers set the address explicitly.
	BindHost string

	AdminStudio   bool
	DemoOnly      bool // Resolved at startup from the active provider set.
	AuthMode      string
	MockUserID    int64
	JWTTTLSeconds int64

	DBHost     string
	DBPort     int
	DBDatabase string
	DBUsername string
	DBPassword string

	RedisHost     string
	RedisPort     int
	RedisPassword string
	RedisDB       int

	AIProvider      string
	AIDefaultModel  string
	AIAsync         bool
	AIRateLimitMin  int64
	AIRateLimitHour int64

	// User-facing name of the AI compute engine (never expose the upstream vendor).
	EngineDisplayName string

	// SuanXi endpoint (default https://api.suanxi.app)
	AIMediaConcurrency int
	RustAIBaseURL      string
	// GatewayMode is GatewayInproc or GatewayRemote (see Load). GatewayModeSet
	// is false when it was inferred rather than configured.
	GatewayMode          string
	GatewayModeSet       bool
	GatewayModelsFile    string
	GatewayRoles         string
	GatewayMock          string
	RustAIAPIKey         string
	RustAICatalogKey     string
	RustAIImageAsync     bool
	RustAIJobWaitMinutes int
	RustAITextModel      string
	RustAIVisionModel    string
	RustAIImageModel     string
	RustAIImagePrimary   string
	RustAIImageFallback  string
	RustAIVideoModel     string

	WorkerCallbackToken string
	// RegisterInviteCode restricts registration to users who provide the configured code.
	RegisterInviteCode string
	AccountMailURL     string
	AccountMailKey     string
	UploadMaxSize      int64
	StorageDir         string
	R2S3Endpoint       string
	R2Bucket           string
	R2AccessKeyID      string
	R2SecretAccessKey  string
	R2PublicBase       string
	// CDNHosts lists extra hosts (comma-separated) whose links count as this
	// server's own published files, besides R2_PUBLIC_BASE.
	CDNHosts         string
	R2KeyPrefix      string
	MigrationsDir    string
	NodeAdminUserIDs map[int64]bool

	StripeSecretKey     string
	StripeWebhookSecret string

	// Reserve credits before hosted calls. CreditsPerUSD converts the engine's dollar costs to credits.
	CreditsMode   string
	CreditsPerUSD float64
}

// Load reads .env files (backend/.env, then repo root .env without overwriting
// already-set OS env vars) and populates Config.
func Load() *Config {
	loadDotEnv(".env")
	loadDotEnv("../.env")
	loadDotEnv("../../.env")

	appPort := envInt("APP_PORT", 8788)
	appURL := envStr("APP_URL", "")
	if appURL == "" {
		appURL = "http://127.0.0.1:" + strconv.Itoa(appPort)
	}

	storageDir := envStr("STORAGE_DIR", "public/storage")
	if !filepath.IsAbs(storageDir) {
		if abs, err := filepath.Abs(storageDir); err == nil {
			storageDir = abs
		}
	}
	migrationsDir := envStr("MIGRATIONS_DIR", "database/migrations")
	if !filepath.IsAbs(migrationsDir) {
		if abs, err := filepath.Abs(migrationsDir); err == nil {
			migrationsDir = abs
		}
	}

	admins := map[int64]bool{}
	if raw := strings.TrimSpace(envStr("NODE_ADMIN_USER_IDS", "")); raw != "" {
		for _, part := range strings.Split(raw, ",") {
			if id, err := strconv.ParseInt(strings.TrimSpace(part), 10, 64); err == nil && id > 0 {
				admins[id] = true
			}
		}
	}

	rustBase := strings.TrimSpace(envStr("RUST_AI_BASE_URL", ""))
	rustBase = strings.TrimRight(rustBase, "/")
	rustBase = strings.TrimSuffix(rustBase, "/v1")
	// inproc: the built-in gateway (internal/gateway) serves models from the
	// provider keys in this environment. remote: RUST_AI_BASE_URL is a hosted gateway.
	gatewayMode := strings.ToLower(strings.TrimSpace(envStr("GATEWAY_MODE", "")))
	if gatewayMode != GatewayInproc && gatewayMode != GatewayRemote {
		gatewayMode = GatewayInproc
		if rustBase != "" {
			gatewayMode = GatewayRemote
		}
	}
	// A server spending a platform's hosted-gateway credentials must never
	// start in tracking mode. Self-hosted servers (built-in gateway, or the
	// owner's own SUANXI_API_KEY) choose with CREDITS_MODE.
	defaultCreditsMode := "enforce"
	if gatewayMode == GatewayInproc || strings.TrimSpace(os.Getenv("SUANXI_API_KEY")) != "" {
		defaultCreditsMode = strings.ToLower(strings.TrimSpace(envStr("CREDITS_MODE", "off")))
	}

	return &Config{
		AdminStudio:          os.Getenv("CREATOR_CURRENT") == "" && envBool("ADMIN_STUDIO", false),
		WorkspaceCollab:      envStr("WORKSPACE_COLLAB", ""),
		AppName:              envStr("APP_NAME", "creator-backend-go"),
		AppEnv:               strings.ToLower(envStr("APP_ENV", "local")),
		AppDebug:             envBool("APP_DEBUG", true),
		AppVersion:           envStr("APP_VERSION", "2.0.0-go"),
		AppPort:              appPort,
		AppURL:               strings.TrimRight(appURL, "/"),
		AppKey:               envStr("APP_KEY", ""),
		CollabWSPort:         envInt("COLLAB_WS_PORT", 8789),
		BindHost:             strings.TrimSpace(envStr("APP_BIND_HOST", "127.0.0.1")),
		AuthMode:             strings.ToLower(envStr("AUTH_MODE", "jwt")),
		MockUserID:           envInt64("MOCK_USER_ID", 1),
		JWTTTLSeconds:        envInt64("JWT_TTL_SECONDS", 7*24*3600),
		DBHost:               envStr("DB_HOST", "127.0.0.1"),
		DBPort:               envInt("DB_PORT", 3306),
		DBDatabase:           envStr("DB_DATABASE", "creator"),
		DBUsername:           envStr("DB_USERNAME", "root"),
		DBPassword:           envStr("DB_PASSWORD", ""),
		RedisHost:            envStr("REDIS_HOST", "127.0.0.1"),
		RedisPort:            envInt("REDIS_PORT", 6379),
		RedisPassword:        envStr("REDIS_PASSWORD", ""),
		RedisDB:              envInt("REDIS_DB", 0),
		AIProvider:           strings.ToLower(envStr("AI_PROVIDER", "ifashop_rust_ai")),
		AIDefaultModel:       envStr("AI_DEFAULT_MODEL", "auto"),
		AIAsync:              envBool("AI_ASYNC", false),
		AIRateLimitMin:       envInt64("AI_RATE_LIMIT_PER_MIN", 30),
		AIRateLimitHour:      envInt64("AI_RATE_LIMIT_PER_HOUR", 300),
		EngineDisplayName:    engineDisplayName(os.Getenv("ENGINE_DISPLAY_NAME")),
		AIMediaConcurrency:   envInt("AI_MEDIA_CONCURRENCY", DefaultMediaConcurrency),
		RustAIBaseURL:        rustBase,
		GatewayMode:          gatewayMode,
		GatewayModeSet:       strings.TrimSpace(os.Getenv("GATEWAY_MODE")) != "",
		GatewayModelsFile:    strings.TrimSpace(envStr("GATEWAY_MODELS_FILE", "")),
		GatewayRoles:         strings.TrimSpace(envStr("GATEWAY_ROLES", "")),
		GatewayMock:          strings.ToLower(strings.TrimSpace(envStr("GATEWAY_MOCK", "auto"))),
		RustAIAPIKey:         strings.TrimSpace(envStr("SUANXI_API_KEY", envStr("RUST_AI_API_KEY", envStr("IFASHOP_AI_API_KEY", "")))),
		RustAICatalogKey:     strings.TrimSpace(envStr("RUST_AI_CATALOG_KEY", "")),
		RustAIImageAsync:     envBool("RUST_AI_IMAGE_ASYNC", true),
		RustAIJobWaitMinutes: envInt("RUST_AI_JOB_WAIT_MINUTES", 45),
		RustAITextModel:      envStr("RUST_AI_TEXT_MODEL", "auto"),
		RustAIVisionModel:    envStr("RUST_AI_VISION_MODEL", "vision/default"),
		RustAIImageModel:     envStr("RUST_AI_IMAGE_MODEL", "image/default"),
		RustAIImagePrimary:   strings.TrimSpace(envStr("RUST_AI_IMAGE_PRIMARY", "")),
		RustAIImageFallback:  strings.TrimSpace(envStr("RUST_AI_IMAGE_FALLBACK", "")),
		RustAIVideoModel:     envStr("RUST_AI_VIDEO_MODEL", "video/default"),
		WorkerCallbackToken:  envStr("WORKER_CALLBACK_TOKEN", ""),
		AccountMailURL:       envStr("ACCOUNT_MAIL_URL", ""),
		AccountMailKey:       envStr("ACCOUNT_MAIL_KEY", ""),
		RegisterInviteCode:   envStr("REGISTER_INVITE_CODE", ""),
		UploadMaxSize:        envInt64("UPLOAD_MAX_SIZE", 20*1024*1024),
		StorageDir:           storageDir,
		R2S3Endpoint:         strings.TrimSpace(envStr("R2_S3_ENDPOINT", "")),
		R2Bucket:             strings.TrimSpace(envStr("R2_BUCKET", "")),
		R2AccessKeyID:        strings.TrimSpace(envStr("R2_ACCESS_KEY_ID", "")),
		R2SecretAccessKey:    strings.TrimSpace(envStr("R2_SECRET_ACCESS_KEY", "")),
		R2PublicBase:         strings.TrimSpace(envStr("R2_PUBLIC_BASE", "")),
		CDNHosts:             strings.TrimSpace(envStr("CDN_HOSTS", "")),
		R2KeyPrefix:          strings.TrimSpace(envStr("R2_KEY_PREFIX", "assets/creator/storage")),
		MigrationsDir:        migrationsDir,
		NodeAdminUserIDs:     admins,
		StripeSecretKey:      envStr("STRIPE_SECRET_KEY", ""),
		StripeWebhookSecret:  envStr("STRIPE_WEBHOOK_SECRET", ""),
		CreditsMode:          defaultCreditsMode,
		CreditsPerUSD:        envFloat("CREDITS_PER_USD", 100),
	}
}

func loadDotEnv(path string) {
	f, err := os.Open(path)
	if err != nil {
		return
	}
	defer f.Close()

	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		eq := strings.IndexByte(line, '=')
		if eq <= 0 {
			continue
		}
		k := strings.TrimSpace(line[:eq])
		v := strings.TrimSpace(line[eq+1:])
		if len(v) >= 2 && ((v[0] == '"' && v[len(v)-1] == '"') || (v[0] == '\'' && v[len(v)-1] == '\'')) {
			v = v[1 : len(v)-1]
		}
		if _, exists := os.LookupEnv(k); !exists {
			_ = os.Setenv(k, v)
		}
	}
}

func envStr(k, def string) string {
	if v, ok := os.LookupEnv(k); ok && v != "" {
		return v
	}
	return def
}

func envInt(k string, def int) int {
	v := strings.TrimSpace(os.Getenv(k))
	if v == "" {
		return def
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		return def
	}
	return n
}

func envInt64(k string, def int64) int64 {
	v := strings.TrimSpace(os.Getenv(k))
	if v == "" {
		return def
	}
	n, err := strconv.ParseInt(v, 10, 64)
	if err != nil {
		return def
	}
	return n
}

func envBool(k string, def bool) bool {
	v := strings.ToLower(strings.TrimSpace(os.Getenv(k)))
	if v == "" {
		return def
	}
	switch v {
	case "1", "true", "yes", "on":
		return true
	case "0", "false", "no", "off":
		return false
	default:
		return def
	}
}

func envFloat(k string, def float64) float64 {
	v := strings.TrimSpace(os.Getenv(k))
	if v == "" {
		return def
	}
	f, err := strconv.ParseFloat(v, 64)
	if err != nil || f <= 0 {
		return def
	}
	return f
}

package main

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"fmt"
	"log"
	"net/url"
	"os"
	"strings"

	"creator-backend/internal/config"
	"creator-backend/internal/gateway"
	"creator-backend/internal/gateway/builtin"
	"creator-backend/internal/storage"
)

// A managed rolling slot must never serve demo data or unmetered generations,
// even if the new release has been pointed at an empty database.
func validateSlot(cfg *config.Config) error {
	if os.Getenv("CREATOR_CURRENT") == "" {
		return nil
	}
	if cfg.GatewayMode != config.GatewayRemote || cfg.RustAIBaseURL == "" ||
		cfg.CreditsMode != "enforce" || cfg.AuthMode != "jwt" || strings.TrimSpace(os.Getenv("SUANXI_API_KEY")) != "" {
		return fmt.Errorf("managed slot requires remote gateway URL, platform credentials, JWT and enforced billing")
	}
	return nil
}

// resolveGatewayMode keeps existing deployments on their hosted gateway: when
// GATEWAY_MODE is not set but a hosted-gateway key is configured (in the
// environment or stored by an admin), the server stays in remote mode.
func resolveGatewayMode(ctx context.Context, cfg *config.Config, db *sql.DB) {
	defer func() {
		if cfg.GatewayMode != config.GatewayRemote {
			return
		}
		// Its tested automatic image routes apply only when talking to it.
		if sameOrigin(cfg.RustAIBaseURL, builtin.HostedBaseURL()) {
			// Empty means "use the default", as before; "off" disables a route.
			primary, fallback := builtin.HostedImageRoutes()
			if cfg.RustAIImagePrimary == "" {
				cfg.RustAIImagePrimary = primary
			}
			if cfg.RustAIImageFallback == "" {
				cfg.RustAIImageFallback = fallback
			}
		}
	}()
	if cfg.GatewayModeSet || cfg.GatewayMode != config.GatewayInproc {
		return
	}
	if cfg.RustAIAPIKey == "" && !hostedKeyStored(ctx, db) {
		return
	}
	cfg.GatewayMode = config.GatewayRemote
	cfg.RustAIBaseURL = builtin.HostedBaseURL()
	if strings.TrimSpace(os.Getenv("SUANXI_API_KEY")) == "" {
		// A platform key (stored by an admin or RUST_AI_API_KEY) is always metered.
		// An owner's own SUANXI_API_KEY keeps CREDITS_MODE (see config.Load).
		cfg.CreditsMode = "enforce"
	}
	log.Printf("[creator-go] a hosted gateway key is configured: using remote mode (%s). Set GATEWAY_MODE to choose explicitly.", cfg.RustAIBaseURL)
}

func sameOrigin(a, b string) bool {
	ua, errA := url.Parse(strings.TrimSpace(a))
	ub, errB := url.Parse(strings.TrimSpace(b))
	return errA == nil && errB == nil && ua.Host != "" && strings.EqualFold(ua.Scheme, ub.Scheme) && strings.EqualFold(ua.Host, ub.Host)
}

func hostedKeyStored(ctx context.Context, db *sql.DB) bool {
	var n int
	err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM ai_provider_credentials c JOIN ai_providers p ON p.id=c.provider_id
 WHERE p.name='ifashop_rust_ai' AND c.status='active' AND c.kind='api_key' AND c.team_id IS NULL AND c.owner_id IS NULL`).Scan(&n)
	return err == nil && n > 0
}

// startBuiltinGateway starts the in-process gateway and points the engine
// configuration at it with a per-process token.
func startBuiltinGateway(cfg *config.Config, store *storage.Service) *gateway.Gateway {
	token := make([]byte, 24)
	if _, err := rand.Read(token); err != nil {
		log.Fatal(err)
	}
	cfg.RustAIAPIKey = "gw_" + hex.EncodeToString(token)
	cfg.RustAIBaseURL = gateway.InprocBaseURL
	gw, enabled, err := builtin.New(builtin.Options{
		ModelsFile: cfg.GatewayModelsFile,
		Roles:      cfg.GatewayRoles,
		Mock:       cfg.GatewayMock,
		Files:      storageFiles{store},
		Keys:       []string{cfg.RustAIAPIKey},
	})
	if err != nil {
		log.Fatalf("[creator-go] gateway: %v", err)
	}
	cfg.DemoOnly = len(enabled) == 1 && enabled[0] == "mock"
	// Image route preferences name hosted-gateway models; drop unknown ones.
	if _, ok := gw.Registry().Get(cfg.RustAIImagePrimary); !ok {
		cfg.RustAIImagePrimary = ""
	}
	if _, ok := gw.Registry().Get(cfg.RustAIImageFallback); !ok {
		cfg.RustAIImageFallback = ""
	}
	return gw
}

// storageFiles saves gateway outputs (videos, audio) into local storage.
type storageFiles struct{ s *storage.Service }

func (f storageFiles) Save(_ context.Context, data []byte, mimeType string) (string, error) {
	ext := "bin"
	switch strings.ToLower(strings.TrimSpace(strings.Split(mimeType, ";")[0])) {
	case "video/mp4":
		ext = "mp4"
	case "video/webm":
		ext = "webm"
	case "audio/wav", "audio/x-wav", "audio/wave":
		ext = "wav"
	case "audio/mpeg":
		ext = "mp3"
	case "image/png":
		ext = "png"
	case "image/jpeg":
		ext = "jpg"
	}
	file, err := f.s.SaveBytes(data, ext, mimeType, "", "generated")
	if err != nil {
		return "", fmt.Errorf("save gateway output: %w", err)
	}
	return file.URL, nil
}

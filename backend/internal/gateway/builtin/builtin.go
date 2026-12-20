// Package builtin assembles the gateway from the environment: the model
// registry, the providers whose keys are set, and the mock provider.
package builtin

import (
	"fmt"
	"log"
	"slices"
	"strings"
	"time"

	"creator-backend/internal/gateway"
	"creator-backend/internal/gateway/catalog"
	"creator-backend/internal/gateway/provider"
	"creator-backend/internal/gateway/providers/fal"
	"creator-backend/internal/gateway/providers/gemini"
	"creator-backend/internal/gateway/providers/mock"
	"creator-backend/internal/gateway/providers/openai"
	"creator-backend/internal/gateway/providers/replicate"
)

// Adapter builds a provider from its configured key and base URL.
type Adapter func(key, baseURL string) provider.Provider

// adapters lists the real providers this build knows. The mock provider is
// handled separately because it is enabled by GATEWAY_MOCK, not by a key.
var adapters = map[string]Adapter{
	"openai":    openai.New,
	"gemini":    gemini.New,
	"fal":       fal.New,
	"replicate": replicate.New,
}

type Options struct {
	ModelsFile string // GATEWAY_MODELS_FILE
	Roles      string // GATEWAY_ROLES
	Mock       string // GATEWAY_MOCK: auto (only when no provider has a key) | on | off
	Files      gateway.FileSink
	Keys       []string
	PollEvery  time.Duration // default: the gateway's
	Logf       func(format string, args ...any)
}

// New builds the gateway and reports which providers are enabled.
func New(o Options) (*gateway.Gateway, []string, error) {
	if o.Logf == nil {
		o.Logf = log.Printf
	}
	file, err := catalog.Load(o.ModelsFile)
	if err != nil {
		return nil, nil, err
	}
	providers := map[string]provider.Provider{}
	var enabled []string
	for name, adapter := range adapters {
		key, base, ok := file.ProviderKey(name)
		if !ok {
			continue
		}
		providers[name] = adapter(key, base)
		enabled = append(enabled, name)
	}
	switch strings.ToLower(strings.TrimSpace(o.Mock)) {
	case "on", "true", "1":
		providers["mock"] = mock.New()
	case "off", "false", "0":
	default:
		if len(providers) == 0 {
			providers["mock"] = mock.New()
		}
	}
	if providers["mock"] != nil {
		enabled = append(enabled, "mock")
	}
	slices.Sort(enabled)
	reg := catalog.NewRegistry(file.Models, func(p string) bool { return providers[p] != nil }, catalog.ParseRoles(o.Roles))
	if reg.Len() == 0 {
		return nil, enabled, fmt.Errorf("no models are enabled: set a provider key (see docs/providers.md) or GATEWAY_MOCK=on")
	}
	g := gateway.New(gateway.Options{Registry: reg, Providers: providers, Files: o.Files, Keys: o.Keys, PollEvery: o.PollEvery, Logf: o.Logf})
	var roles []string
	for _, role := range []string{"agent", "text_default", "vision_default", "image_default", "edit", "video_default", "audio_default"} {
		if m, ok := reg.ByRole(role); ok {
			roles = append(roles, role+"="+m.Code)
		}
	}
	o.Logf("[gateway] built-in gateway: providers=%s, %d models, %s", strings.Join(enabled, ","), reg.Len(), strings.Join(roles, " "))
	return g, enabled, nil
}

// HostedBaseURL is the default base URL of the hosted gateway that the
// passthrough provider (and remote mode) talk to.
func HostedBaseURL() string { return hosted().BaseURL }

// HostedDisplayName is the user-facing name of that hosted gateway.
func HostedDisplayName() string { return hosted().DisplayName }

// HostedImageRoutes are the default automatic image routes on that gateway.
func HostedImageRoutes() (primary, fallback string) {
	h := hosted()
	return h.ImagePrimary, h.ImageFallback
}

func hosted() catalog.Provider {
	file, err := catalog.Load("")
	if err != nil {
		return catalog.Provider{}
	}
	return file.Providers["passthrough"]
}

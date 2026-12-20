package main

import (
	"strings"
	"testing"

	"creator-backend/internal/config"
	"creator-backend/internal/gateway/builtin"
)

func TestManagedSlot(t *testing.T) {
	t.Setenv("CREATOR_CURRENT", "/srv/example/current")
	t.Setenv("SUANXI_API_KEY", "")
	c := config.Config{GatewayMode: config.GatewayRemote, RustAIBaseURL: "https://gateway.example.com", CreditsMode: "enforce", AuthMode: "jwt"}
	if err := validateSlot(&c); err != nil {
		t.Fatal(err)
	}
	for _, change := range []func(*config.Config){
		func(c *config.Config) { c.GatewayMode = config.GatewayInproc },
		func(c *config.Config) { c.RustAIBaseURL = "" },
		func(c *config.Config) { c.CreditsMode = "off" },
		func(c *config.Config) { c.AuthMode = "dev" },
		func(c *config.Config) { t.Setenv("SUANXI_API_KEY", "personal-key") },
	} {
		bad := c
		change(&bad)
		if validateSlot(&bad) == nil {
			t.Fatal("unsafe slot accepted")
		}
	}
	t.Setenv("CREATOR_CURRENT", "")
	if err := validateSlot(&config.Config{}); err != nil {
		t.Fatal(err)
	}
}

func TestSetupSummaryLines(t *testing.T) {
	demo := strings.Join(setupSummaryLines(&config.Config{DemoOnly: true, AuthMode: "jwt"}, nil, false, false, false), "\n")
	if !strings.Contains(demo, "DEMO MODE") || !strings.Contains(demo, "SUANXI_API_KEY") || !strings.Contains(demo, "public email signup") || !strings.Contains(demo, "cloud R2 storage") {
		t.Fatalf("unexpected demo summary: %s", demo)
	}

	t.Setenv("OPENAI_API_KEY", "test-openai-placeholder")
	t.Setenv("GEMINI_API_KEY", "")
	t.Setenv("FAL_KEY", "")
	t.Setenv("REPLICATE_API_TOKEN", "")
	gw, _, err := builtin.New(builtin.Options{Mock: "off"})
	if err != nil {
		t.Fatalf("builtin gateway: %v", err)
	}
	defer gw.Close()
	partial := strings.Join(setupSummaryLines(&config.Config{AuthMode: "jwt"}, gw, false, false, false), "\n")
	if !strings.Contains(partial, "video (set GEMINI_API_KEY") {
		t.Fatalf("expected missing video hint for OpenAI-only config, got: %s", partial)
	}
	if strings.Contains(partial, "agent/text") || strings.Contains(partial, "test-openai-placeholder") {
		t.Fatalf("unexpected agent missing or secret leak: %s", partial)
	}

	remote := strings.Join(setupSummaryLines(&config.Config{
		AuthMode:       "jwt",
		AccountMailURL: "https://mail.example.com",
		AccountMailKey: strings.Repeat("a", 32),
	}, nil, true, false, false), "\n")
	if !strings.Contains(remote, "remote AI gateway active") || strings.Contains(remote, "optional features not configured") {
		t.Fatalf("unexpected full remote summary: %s", remote)
	}
}

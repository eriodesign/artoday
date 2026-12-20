package main

import (
	"testing"

	"creator-backend/internal/config"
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

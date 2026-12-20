// Package provider defines the interface every gateway adapter implements.
package provider

import (
	"context"

	"creator-backend/internal/gateway/catalog"
	"creator-backend/internal/gateway/wire"
)

// Handle identifies work running at a provider (a fal request id, a
// Replicate prediction, a Veo operation). It must survive JSON encoding so
// a job store can resume polling after a restart.
type Handle struct {
	ID   string         `json:"id"`
	Data map[string]any `json:"data,omitempty"`
}

// Provider adapts the gateway protocol to one upstream service.
//
// Chat may stream through w (when non-nil) and then returns a response with
// Streamed set; otherwise the gateway turns the full response into chunks.
//
// Submit either finishes at once (result non-nil) or returns a handle that the
// gateway polls with Poll until it yields a result or an error.
type Provider interface {
	Name() string
	Chat(ctx context.Context, m catalog.Model, req *wire.ChatRequest, w wire.ChunkWriter) (*wire.ChatResponse, error)
	Submit(ctx context.Context, m catalog.Model, req *wire.MediaRequest) (*Handle, *wire.MediaResult, error)
	Poll(ctx context.Context, m catalog.Model, h Handle) (*wire.MediaResult, *wire.Progress, error)
	Cancel(ctx context.Context, m catalog.Model, h Handle) error
}

// Base answers "unsupported" for every operation; adapters embed it and
// override what they implement.
type Base struct{}

func (Base) Chat(context.Context, catalog.Model, *wire.ChatRequest, wire.ChunkWriter) (*wire.ChatResponse, error) {
	return nil, wire.Unsupported("chat")
}

func (Base) Submit(_ context.Context, _ catalog.Model, req *wire.MediaRequest) (*Handle, *wire.MediaResult, error) {
	return nil, nil, wire.Unsupported(req.Kind + " generation")
}

func (Base) Poll(context.Context, catalog.Model, Handle) (*wire.MediaResult, *wire.Progress, error) {
	return nil, nil, wire.Unsupported("job polling")
}

func (Base) Cancel(context.Context, catalog.Model, Handle) error { return nil }

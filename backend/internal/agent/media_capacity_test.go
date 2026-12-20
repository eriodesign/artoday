package agent

import (
	"context"
	"errors"
	"testing"

	"creator-backend/internal/storage"
)

func TestInlineReferencesAvoidHoldingPixelsAndAllowURLCalls(t *testing.T) {
	store := storage.New(t.TempDir(), 20<<20)
	e := &Engine{Storage: store}
	file, err := store.SaveBytes([]byte("test"), "png", "image/png", "a.png", "uploads")
	if err != nil {
		t.Fatal(err)
	}
	remote := Reference{Kind: "image", URL: "https://cdn.example.com/item.png"}
	if e.inlineWeight(&StreamRequest{References: []Reference{remote}}) != 0 {
		t.Fatal("a remote URL should not consume an inline reservation")
	}
	req := &StreamRequest{References: []Reference{remote, {Kind: "image", URL: file.URL}}}
	if got := e.inlineWeight(req); got != 8 {
		t.Fatalf("file must reserve its Base64 length, got %d", got)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err = e.ExecuteTool(ctx, nil, req, 1, "", "tc", "generate_image", nil)
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled input preparation: %v", err)
	}
	if !inlineBytes.TryAcquire(inlineBudget) {
		t.Fatal("inline capacity leaked")
	}
	inlineBytes.Release(inlineBudget)
	if _, err := acquirePixels(ctx); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled pixel job: %v", err)
	}
}

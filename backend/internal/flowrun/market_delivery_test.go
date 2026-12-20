package flowrun

import (
	"context"
	"errors"
	"strings"
	"testing"

	"creator-backend/internal/agent"
)

func TestCDNReferenceRequiresExactOwnedAsset(t *testing.T) {
	env := newEnv(t)
	const u = "https://cdn.example.com/storage/generated/Case.png?sign=Case"
	if _, err := env.db.Exec(`INSERT INTO ai_assets (user_id, type, source, filename, mime_type, file_size, width, height, url) VALUES (?, 'image', 'ai_generated', 'Case.png', 'image/png', 0, 0, 0, ?)`, env.uid, u); err != nil {
		t.Fatal(err)
	}
	if err := env.svc.checkRef(env.root, env.uid, u); err != nil {
		t.Fatal(err)
	}
	for _, other := range []string{strings.ToLower(u), u + "&extra=1", strings.Split(u, "?")[0], strings.Replace(u, ".com/", ".com.example/", 1)} {
		if env.svc.checkRef(env.root, env.uid, other) == nil {
			t.Fatal("unregistered reference accepted", other)
		}
	}
	if env.svc.checkRef(env.root, env.uid+1, u) == nil {
		t.Fatal("foreign reference accepted")
	}
}

func TestPolicyFailureSkipsGraphRetry(t *testing.T) {
	calls := 0
	graph := &Graph{Version: 1, Nodes: []Node{{Ref: "image", Tool: "generate_image", Args: map[string]any{"prompt": "test"}, Retry: &Retry{From: "image", Max: 2}}}}
	runner := Runner{Tool: func(context.Context, string, map[string]any, []agent.Reference, func(string, int)) (map[string]any, error) {
		calls++
		return nil, errors.New("原图或提示词未通过内容审核，请检查素材和描述后再提交")
	}}
	res := runner.RunItem(context.Background(), graph, nil, nil, nil, Hooks{})
	if calls != 1 || res.Status != "failed" {
		t.Fatal(calls, res.Status, res.Error)
	}
}

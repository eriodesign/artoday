package rustai

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"testing"
)

func TestVideoCatalogPreservesZeroReferenceCapacity(t *testing.T) {
	v, _ := parseV1Model(map[string]any{
		"id": "kling-4.0", "code": "image-only", "modality": "video",
		"capabilities": map[string]any{"max_reference_videos": float64(0)},
	})
	data, err := json.Marshal(v)
	if err != nil || !strings.Contains(string(data), `"max_reference_videos":0`) {
		t.Fatalf("missing explicit reference capacity: %s (%v)", data, err)
	}
}

func TestFriendlyError(t *testing.T) {
	cases := []struct {
		err  error
		want string
	}{
		{parseGatewayError(402, []byte(`{"error":{"message":"balance too low","type":"insufficient_quota","code":"insufficient_quota"}}`)), "平台引擎额度不足，请联系管理员"},
		{parseGatewayError(400, []byte(`{"error":{"message":"over limit","type":"invalid_request_error","code":"credit_limit_exceeded"}}`)), "平台引擎额度不足，请联系管理员"},
		{parseGatewayError(401, []byte(`{"error":{"message":"bad key","type":"authentication_error"}}`)), "平台引擎暂不可用，请联系管理员核对授权"},
		{parseGatewayError(403, []byte(`{"error":{"message":"nope"}}`)), "平台引擎暂不可用，请联系管理员核对授权"},
		{parseGatewayError(429, []byte(`{"error":{"message":"slow down","code":"rate_limit_exceeded"}}`)), "请求过于频繁，请稍后再试"},
		{parseGatewayError(502, []byte(`{"error":{"message":"upstream exploded","type":"upstream_error"}}`)), "模型服务暂时不可用（upstream exploded）"},
		{parseGatewayError(400, []byte(`{"error":{"message":"prompt is required"}}`)), "模型服务：prompt is required"},
		{parseGatewayError(500, []byte(`not json`)), "模型服务暂时不可用（not json）"},
		{ErrMissingKey, ErrMissingKey.Error()},
		{fmt.Errorf("wrapped: %w", context.Canceled), "已取消"},
		{&url.Error{Op: "Post", URL: "https://gateway.example.com/v1/chat/completions", Err: errors.New("dial tcp: no such host")}, "无法连接到模型服务，请稍后重试"},
	}
	for _, c := range cases {
		if got := FriendlyError(c.err, ""); got != c.want {
			t.Errorf("FriendlyError(%v) = %q, want %q", c.err, got, c.want)
		}
		if strings.Contains(FriendlyError(c.err, ""), "ifashop") {
			t.Errorf("vendor host leaked for %v", c.err)
		}
	}

	var c *Client
	if got := c.FriendlyError(ErrMissingKey); got != ErrMissingKey.Error() {
		t.Errorf("nil client FriendlyError = %q", got)
	}
}

func TestParseV1Model(t *testing.T) {
	m, ok := parseV1Model(map[string]any{
		"id": "nano-banana-pro", "code": "argolink-image-nano-banana-pro", "name": "Nano Banana Pro",
		"owned_by": "google", "modality": "image", "is_default": true,
		"capabilities": map[string]any{"vision": false, "max_reference_images": float64(16)},
		"pricing":      map[string]any{"per_request_usd": 0.045},
	})
	if !ok || m.Code != "argolink-image-nano-banana-pro" || m.EstimatedUSD != 0.045 || m.MaxRefs != 16 || !m.IsDefault || m.Vendor != "google" {
		t.Fatalf("unexpected model: %+v", m)
	}
	has := func(caps []string, c string) bool {
		for _, x := range caps {
			if x == c {
				return true
			}
		}
		return false
	}
	if !has(m.Capabilities, "multi_ref") || !has(m.Capabilities, "edit") {
		t.Fatalf("caps: %v", m.Capabilities)
	}
	v, _ := parseV1Model(map[string]any{"id": "kling-4.0", "code": "argolink-video-kling-40", "modality": "video"})
	if !has(v.Capabilities, "first_last_frame") {
		t.Fatalf("video caps: %v", v.Capabilities)
	}
	tx, _ := parseV1Model(map[string]any{"id": "x", "code": "wavespeed-text-any-llm", "modality": "text"})
	if has(tx.Capabilities, "tools") {
		t.Fatalf("wavespeed text should not claim tools: %v", tx.Capabilities)
	}
}

func TestFriendlyErrorScrubsVendor(t *testing.T) {
	err := &GatewayError{Status: 502, Message: `服务商异常 (HTTP 400): {"code":400,"message":"Insufficient credits. Please top up your account to continue (https://wavespeed.ai/top-up)"}`}
	got := FriendlyError(err, DefaultDisplayName)
	for _, bad := range []string{"wavespeed", "WaveSpeed", "http", "top-up"} {
		if strings.Contains(got, bad) {
			t.Fatalf("leaked %q: %s", bad, got)
		}
	}
	if !Retryable(err) {
		t.Fatal("upstream out-of-credit line should be retryable on another line")
	}
	got = FriendlyError(&GatewayError{Status: 400, Message: "argolink upstream rejected the image"}, DefaultDisplayName)
	if strings.Contains(strings.ToLower(got), "argolink") {
		t.Fatalf("leaked vendor: %s", got)
	}
	if Retryable(&GatewayError{Status: 401, Message: "bad key"}) {
		t.Fatal("auth errors are not line-specific")
	}
}

func TestMaintenanceAndContentErrorsStayDistinct(t *testing.T) {
	outage := &GatewayError{Status: 503, Code: "ai_image_service_unavailable", Terminal: true}
	if Retryable(outage) || FriendlyError(outage, "") != "生图服务暂时不可用（503），请稍后再试" {
		t.Fatal(outage)
	}
	maintenance := parseGatewayError(503, []byte(`{"error":{"code":"model_maintenance","message":"This model is under maintenance right now."}}`))
	for _, err := range []error{maintenance, &GatewayError{Code: "model_maintenance", Status: 502, Terminal: true}} {
		if Retryable(err) || FriendlyError(err, "") != "该模型正在维护，请换用其他模型或稍后再试" {
			t.Fatal(err)
		}
	}
	rejection := &GatewayError{Status: 502, Code: "ai_provider_error", Message: "Your request did not pass content safety review."}
	if Retryable(rejection) || FriendlyError(rejection, "") != contentRejectionMessage {
		t.Fatal(rejection)
	}
}

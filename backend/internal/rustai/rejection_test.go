package rustai

import (
	"fmt"
	"strings"
	"testing"
)

func TestContentRejectionIsFinal(t *testing.T) {
	for _, e := range []*GatewayError{{Status: 502, Code: "upstream_error", Message: "Prompt or image unsafe"}, {Status: 400, Code: "content_policy_violation"}, {Status: 403, Code: "moderation_blocked"}} {
		err := fmt.Errorf("edit: %w", e)
		if Retryable(err) || !strings.Contains(FriendlyError(err, ""), "未通过内容审核") {
			t.Fatal(err)
		}
	}
	if !Retryable(&GatewayError{Status: 503, Message: "unavailable"}) {
		t.Fatal("ordinary upstream outages can still retry")
	}
}

func TestFirstPartyImageDoesNotAlsoDecodeInlineTwin(t *testing.T) {
	const link = "https://cdn.example.com/uploads/own.jpg?v=5"
	urls, bs := extractImages(map[string]any{"data": []any{map[string]any{"url": link, "b64_json": "duplicate"}, map[string]any{"b64_json": "different"}}})
	if len(urls) != 1 || urls[0] != link || len(bs) != 1 || bs[0] != "different" {
		t.Fatal(urls, bs)
	}
}

func TestSafetyRequiresDecisionCode(t *testing.T) {
	for _, msg := range []string{"SAFETY", "image_safety", "video_safety", "content_filter", "upstream: finish_reason=SAFETY", `{"finishReason": "SAFETY"}`, `"blockReason":"SAFETY"`} {
		if !IsContentRejection(msg) {
			t.Errorf("missed explicit rejection %q", msg)
		}
	}
	for _, msg := range []string{"safety service unavailable", "SAFETY_TIMEOUT", "image_safety unavailable", "finishReason: SAFETY_SERVICE_TIMEOUT", "content_filter_error", "discuss safety", "upstream 502", "SAFETY check passed"} {
		if IsContentRejection(msg) {
			t.Errorf("misclassified %q", msg)
		}
	}
	for _, e := range []*GatewayError{
		{Status: 502, Code: "SAFETY", Message: "no response"},
		{Status: 502, Code: "upstream_error", Message: "SAFETY"},
		{Status: 502, Code: "upstream_error", Message: `"finishReason":"SAFETY"`},
		mediaFailure(map[string]any{"status": "failed", "error_code": "SAFETY", "error_message": "generation failed"}, true),
	} {
		err := fmt.Errorf("video: %w", e)
		if Retryable(err) || FriendlyError(err, "") != contentRejectionMessage {
			t.Fatalf("expected terminal content rejection, got %v", err)
		}
	}
}

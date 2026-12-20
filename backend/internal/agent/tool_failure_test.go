package agent

import (
	"fmt"
	"strings"
	"testing"

	"creator-backend/internal/rustai"
)

func TestToolFailurePublicEvent(t *testing.T) {
	for _, tc := range []struct{ code, raw, public, fragment string }{
		{"UNSAFE", "private", "content_policy_violation", "内容审核"},
		{"upstream_error", "Your request did not pass content safety review.", "content_policy_violation", "内容审核"},
		{"model_maintenance", "private", "model_maintenance", "维护"},
		{"ai_image_service_unavailable", "private", "ai_image_service_unavailable", "503"},
		{"ai_provider_rate_limited", "private", "ai_provider_rate_limited", "上游请求过多"},
		{"ai_provider_error", "模型执行失败，请检查输入或稍后重试。", "ai_provider_error", "上游请求异常"},
		{"unsafe_detector_timeout", "safety service unavailable", "", "safety service unavailable"},
	} {
		var ev map[string]any
		stream := NewSinkStream(func(m map[string]any) { ev = m })
		err := fmt.Errorf("wrapped: %w", &rustai.GatewayError{Code: tc.code, Status: 502, Message: tc.raw})
		msg := (&Engine{}).toolFailure(stream, "tc_test", "generate_image", err)
		code, _ := ev["errorCode"].(string)
		if ev["type"] != "TOOL_CALL_RESULT" || ev["toolCallId"] != "tc_test" || ev["error"] != msg || code != tc.public || !strings.Contains(msg, tc.fragment) || strings.Contains(msg, "private") {
			t.Errorf("%s: %#v", tc.code, ev)
		}
	}
}

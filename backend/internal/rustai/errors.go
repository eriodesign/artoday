package rustai

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"regexp"
	"strings"
)

// GatewayError is a non-2xx response from the engine, decoded from its
// OpenAI-style envelope `{error:{message,type,code}}`.
type GatewayError struct {
	retryRefundedVideo bool
	refundedImageID    string
	Terminal           bool
	Status             int
	Code               string
	Message            string
}

func (e *GatewayError) Error() string {
	if e.Code != "" {
		return fmt.Sprintf("模型服务错误 (%d %s): %s", e.Status, e.Code, e.Message)
	}
	return fmt.Sprintf("模型服务错误 (%d): %s", e.Status, e.Message)
}

// ErrMissingKey is returned when the platform engine is not configured.
var ErrMissingKey = errors.New("平台引擎尚未配置，请联系管理员")

func parseGatewayError(status int, body []byte) error {
	ge := &GatewayError{Status: status}
	var m map[string]any
	if err := json.Unmarshal(body, &m); err == nil {
		if eObj := asMap(m["error"]); eObj != nil {
			ge.Message = extractString(eObj, "message")
			ge.Code = firstNonEmptyStr(extractString(eObj, "code"), extractString(eObj, "type"))
		}
		if ge.Message == "" {
			ge.Message = firstNonEmptyStr(extractString(m, "message"), extractString(m, "error"))
		}
		if ge.Code == "" {
			ge.Code = extractString(m, "code")
		}
	}
	if ge.Message == "" {
		snippet := strings.TrimSpace(string(body))
		if len(snippet) > 240 {
			snippet = snippet[:240]
		}
		ge.Message = snippet
	}
	return ge
}

const contentRejectionMessage = "原图或提示词未通过内容审核，请检查素材和描述后再提交"

// Media failures may be returned as error objects, flat fields, or nested job data.
// Prefer an explicit moderation decision to a generic wrapper. Never infer one from a 5xx alone.
func mediaFailure(data map[string]any, terminal bool) *GatewayError {
	ge := &GatewayError{Status: http.StatusBadGateway, Terminal: terminal}
	for _, job := range []map[string]any{data, asMap(data["data"])} {
		obj := asMap(job["error"])
		code := firstNonEmptyStr(extractString(obj, "code"), extractString(job, "error_code"), extractString(obj, "type"))
		msg := firstNonEmptyStr(extractString(obj, "message"), extractString(job, "error_message"), extractString(job, "error"))
		if IsContentRejection(code) || IsContentRejection(msg) {
			ge.Code, ge.Message = "content_policy_violation", contentRejectionMessage
			return ge
		}
		ge.Code = firstNonEmptyStr(ge.Code, code)
		ge.Message = firstNonEmptyStr(ge.Message, msg)
	}
	ge.Code = firstNonEmptyStr(ge.Code, "generation_failed")
	ge.Message = firstNonEmptyStr(ge.Message, "生成任务失败（"+extractString(data, "status")+"）")
	// The user only sees a friendly summary; keep the gateway's own account for diagnosis.
	if raw, err := json.Marshal(data); err == nil {
		log.Printf("[rustai] media job failed: %.1200s", raw)
	}
	return ge
}

// FriendlyError renders any engine error as short Chinese text using the
// client's display name.
func (c *Client) FriendlyError(err error) string {
	name := DefaultDisplayName
	if c != nil && strings.TrimSpace(c.DisplayName) != "" {
		name = c.DisplayName
	}
	return FriendlyError(err, name)
}

// Only a decision code counts. Mentions of a safety service, its settings
// or an outage are not evidence of a rejected request.
const safetyDecision = `(?:(?:image_|video_)?safety|content_filter|(?:image_|video_|prompt_|content_)?unsafe|unsafe_(?:prompt|content)|blocked_by_safety|prohibited_content)`

var explicitSafety = regexp.MustCompile(
	`^` + safetyDecision + `$` +
		`|\b(?:finish_?reason|block_?reason|error_code|code)["']?\s*[:=]\s*["']?` + safetyDecision + `(?:["',})]|\s*$)` +
		// GatewayError.Error() wraps a decision in the code or message field.
		`|模型服务错误 \(\d+ ` + safetyDecision + `\)` +
		`|模型服务错误 \([^)]+\): ` + safetyDecision + `$`)

// IsContentRejection also recognises older wrapped errors returned by tools.
// Policy decisions may arrive inside a 5xx upstream_error envelope.
func IsContentRejection(msg string) bool {
	msg = strings.TrimSpace(strings.ToLower(msg))
	for _, marker := range []string{"prompt or image unsafe", "did not pass content safety review", "content_policy_violation", "content_policy_rejection", "moderation_blocked", "未通过内容审核", "内容审核未通过", "内容未通过审核"} {
		if strings.Contains(msg, marker) {
			return true
		}
	}
	return explicitSafety.MatchString(msg)
}

// ToolFailure exposes only stable public categories. Never pass through an
// arbitrary provider code or assume a failed async job's synthetic 502 is real.
func ToolFailure(err error) (code, message string) {
	if err == nil || errors.Is(err, ErrUserStop) || errors.Is(err, context.Canceled) {
		return "", ""
	}
	if IsContentRejection(err.Error()) {
		return "content_policy_violation", contentRejectionMessage
	}
	var ge *GatewayError
	if !errors.As(err, &ge) {
		return "", ""
	}
	switch strings.ToLower(ge.Code) {
	case "model_maintenance":
		return "model_maintenance", "该模型正在维护，请换用其他模型或稍后再试"
	case "ai_image_service_unavailable":
		return "ai_image_service_unavailable", "生图服务暂时不可用（503），请稍后再试"
	case "ai_timeout", "upstream_timeout":
		return "upstream_timeout", "模型生成超时，请稍后再试"
	case "ai_image_no_output":
		return "ai_image_no_output", "模型没有返回图片，请稍后重试或更换模型"
	case "ai_provider_rate_limited":
		return "ai_provider_rate_limited", "上游请求过多，请稍后再试"
	case "ai_provider_error", "upstream_error":
		if ge.Message == "" || strings.Contains(ge.Message, "模型执行失败，请检查输入或稍后重试") {
			return "ai_provider_error", "上游请求异常，未返回具体原因，请稍后重试或更换模型"
		}
	}
	return "", ""
}

// FriendlyError maps engine errors to user-facing Chinese text without leaking
// upstream vendor names.
func FriendlyError(err error, displayName string) string {
	if err == nil {
		return ""
	}
	if displayName == "" {
		displayName = DefaultDisplayName
	}
	if errors.Is(err, ErrMissingKey) {
		return ErrMissingKey.Error()
	}
	if errors.Is(err, ErrUserStop) {
		return "任务已停止"
	}
	if errors.Is(err, context.Canceled) {
		return "已取消"
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return "请求超时，请稍后重试"
	}
	if _, message := ToolFailure(err); message != "" {
		return message
	}
	var ue *url.Error
	if errors.As(err, &ue) {
		if ue.Timeout() {
			return "请求超时，请稍后重试"
		}
		return fmt.Sprintf("无法连接到%s，请稍后重试", displayName)
	}
	var ge *GatewayError
	if errors.As(err, &ge) {
		code := strings.ToLower(ge.Code)
		msg := scrubVendor(ge.Message)
		switch {
		case code == "user_cancelled":
			return "任务已停止"
		case code == "client_disconnected" || ge.Status == 499:
			return "生成请求的连接提前中断，请先检查生成记录，避免重复提交"
		case code == "lease_exhausted":
			return "后台任务执行中断，请先检查生成记录"
		case code == "ai_media_upload_error":
			return "生成结果保存失败，请联系支持并提供任务编号"
		case code == "ai_image_unavailable":
			return "模型当前繁忙，请稍后重试"
		case code == "ai_provider_auth_error" || code == "ai_config_error":
			return "模型配置暂不可用，请联系管理员"
		case ge.Status == 524 || ge.Status == 504 || code == "gateway_timeout":
			return "网关等待响应超时，请先检查生成记录，避免重复提交"
		case code == "submission_unknown":
			return "未能确认任务是否已提交，请先检查生成记录，避免重复提交"
		case code == "job_unavailable":
			return "无法读取已提交的任务，请联系支持并提供任务编号"
		case upstreamOutOfCredits(ge.Message):
			return "这个模型线路暂时不可用（上游额度用完），请换一个模型或稍后再试"
		case ge.Status == http.StatusPaymentRequired || code == "insufficient_quota" || code == "credit_limit_exceeded":
			return "平台引擎额度不足，请联系管理员"
		case ge.Status == http.StatusUnauthorized || ge.Status == http.StatusForbidden:
			return "平台引擎暂不可用，请联系管理员核对授权"
		case ge.Status == http.StatusTooManyRequests:
			return "请求过于频繁，请稍后再试"
		case ge.Status >= 500 || strings.HasPrefix(code, "upstream"):
			return fmt.Sprintf("模型服务暂时不可用（%s）", truncateRunes(msg, 120))
		default:
			return fmt.Sprintf("%s：%s", displayName, truncateRunes(msg, 160))
		}
	}
	return fmt.Sprintf("%s：%s", displayName, truncateRunes(scrubVendor(err.Error()), 160))
}

var (
	urlRe    = regexp.MustCompile(`\(?https?://[^\s)）]+\)?`)
	vendorRe = regexp.MustCompile(`(?i)\b(wavespeed(\.ai)?|argolink(\.io)?|zhenzhen|seedance\.nz|ifashop|grsai|replicate|fal\.ai|openrouter|kie\.ai)\b|麦象|贞贞工坊`)
	innerMsg = regexp.MustCompile(`"message"\s*:\s*"([^"]+)"`)
)

// scrubVendor keeps upstream vendor names and URLs out of user-facing text
// (UI must only ever show the engine's display name).
func scrubVendor(msg string) string {
	if m := innerMsg.FindStringSubmatch(msg); m != nil {
		msg = m[1]
	}
	msg = urlRe.ReplaceAllString(msg, "")
	msg = vendorRe.ReplaceAllString(msg, "上游")
	return strings.TrimSpace(strings.Join(strings.Fields(msg), " "))
}

// upstreamOutOfCredits: the model line's own upstream account is out of credit
// (not the user's balance) — another model line will usually work.
func upstreamOutOfCredits(msg string) bool {
	l := strings.ToLower(msg)
	return strings.Contains(l, "insufficient credits") || strings.Contains(l, "top up your account") || strings.Contains(l, "insufficient balance")
}

// Retryable reports whether an engine error is specific to the model line
// (upstream failure, out-of-credit line, bad response) so trying another line
// makes sense — as opposed to the user's key, balance or rate limit.
func Retryable(err error) bool {
	var ge *GatewayError
	if !errors.As(err, &ge) || IsContentRejection(err.Error()) {
		return false
	}
	switch ge.Code {
	case "model_maintenance", "ai_image_service_unavailable", "submission_unknown", "job_unavailable", "job_not_found", "user_cancelled", "client_disconnected", "ai_timeout", "upstream_timeout", "gateway_timeout", "lease_exhausted", "ai_media_upload_error", "ai_provider_auth_error", "ai_config_error":
		return false
	}
	switch {
	case ge.Status == 499 || ge.Status == 504 || ge.Status == 524:
		return false
	case ge.Status == http.StatusUnauthorized || ge.Status == http.StatusForbidden || ge.Status == http.StatusTooManyRequests:
		return false
	case ge.Status == http.StatusPaymentRequired:
		return upstreamOutOfCredits(ge.Message)
	}
	return ge.Status >= 500 || ge.Status == http.StatusBadRequest || strings.HasPrefix(strings.ToLower(ge.Code), "upstream")
}

func truncateRunes(s string, max int) string {
	r := []rune(strings.TrimSpace(s))
	if len(r) <= max {
		return string(r)
	}
	return string(r[:max]) + "…"
}

func firstNonEmptyStr(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

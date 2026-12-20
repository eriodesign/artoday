// Package wire holds the request and response shapes of the model gateway
// protocol (docs/gateway-protocol.md) as seen by providers. It deliberately
// does not import the rustai client so the gateway can run standalone.
package wire

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
)

// Error is a protocol error. The gateway renders it as
// {"error":{"code","message"}} with Status as the HTTP status.
type Error struct {
	Status  int
	Code    string
	Message string
}

func (e *Error) Error() string { return fmt.Sprintf("%d %s: %s", e.Status, e.Code, e.Message) }

func Errorf(status int, code, format string, args ...any) *Error {
	return &Error{Status: status, Code: code, Message: fmt.Sprintf(format, args...)}
}

// Unsupported is returned by providers for operations they do not implement.
func Unsupported(what string) *Error {
	return Errorf(http.StatusNotImplemented, "unsupported", "%s is not supported by this provider", what)
}

// ContentRejected marks a provider safety refusal.
func ContentRejected(msg string) *Error {
	if msg == "" {
		msg = "the prompt or an input image was refused by the provider"
	}
	return &Error{Status: http.StatusUnprocessableEntity, Code: "content_policy_violation", Message: msg}
}

// ToolCall is an OpenAI function call.
type ToolCall struct {
	ID       string `json:"id"`
	Type     string `json:"type"`
	Function struct {
		Name      string `json:"name"`
		Arguments string `json:"arguments"`
	} `json:"function"`
}

// Message is one chat message. Content is a string or a list of parts.
type Message struct {
	Role       string     `json:"role"`
	Content    any        `json:"content,omitempty"`
	Name       string     `json:"name,omitempty"`
	ToolCallID string     `json:"tool_call_id,omitempty"`
	ToolCalls  []ToolCall `json:"tool_calls,omitempty"`
}

// Text joins the text parts of the message.
func (m Message) Text() string {
	switch c := m.Content.(type) {
	case string:
		return c
	case []any:
		var b strings.Builder
		for _, p := range c {
			part, _ := p.(map[string]any)
			if s, ok := part["text"].(string); ok {
				if b.Len() > 0 {
					b.WriteByte(' ')
				}
				b.WriteString(s)
			}
		}
		return b.String()
	}
	return ""
}

// Images lists the image URLs (http(s) or data:) of the message.
func (m Message) Images() []string {
	parts, _ := m.Content.([]any)
	var out []string
	for _, p := range parts {
		part, _ := p.(map[string]any)
		if part["type"] != "image_url" {
			continue
		}
		switch v := part["image_url"].(type) {
		case string:
			out = append(out, v)
		case map[string]any:
			if u, ok := v["url"].(string); ok {
				out = append(out, u)
			}
		}
	}
	return out
}

// ChatRequest is an OpenAI chat completion request. Raw keeps every field of
// the original body so OpenAI-compatible adapters can forward it unchanged.
type ChatRequest struct {
	Model          string           `json:"model"`
	Messages       []Message        `json:"messages"`
	Tools          []map[string]any `json:"tools,omitempty"`
	ToolChoice     any              `json:"tool_choice,omitempty"`
	Temperature    *float64         `json:"temperature,omitempty"`
	MaxTokens      *int             `json:"max_tokens,omitempty"`
	Stream         bool             `json:"stream,omitempty"`
	ResponseFormat any              `json:"response_format,omitempty"`
	Raw            map[string]any   `json:"-"`
}

func DecodeChat(body []byte) (*ChatRequest, error) {
	var req ChatRequest
	if err := json.Unmarshal(body, &req); err != nil {
		return nil, err
	}
	if err := json.Unmarshal(body, &req.Raw); err != nil {
		return nil, err
	}
	return &req, nil
}

// ToolNames lists the function names offered in the request.
func (r *ChatRequest) ToolNames() map[string]bool {
	out := map[string]bool{}
	for _, t := range r.Tools {
		if fn, ok := t["function"].(map[string]any); ok {
			if name, ok := fn["name"].(string); ok {
				out[name] = true
			}
		}
	}
	return out
}

// WantsJSON reports whether response_format asks for a JSON object.
func (r *ChatRequest) WantsJSON() bool {
	m, _ := r.ResponseFormat.(map[string]any)
	t, _ := m["type"].(string)
	return strings.HasPrefix(t, "json")
}

// HasImages reports whether any message carries an image part.
func (r *ChatRequest) HasImages() bool {
	for _, m := range r.Messages {
		if len(m.Images()) > 0 {
			return true
		}
	}
	return false
}

// Usage is the accounting attached to a chat response.
type Usage struct {
	PromptTokens     int
	CompletionTokens int
	CostUSD          float64
}

// ChatResponse is what a provider returns for one chat call. When Raw is set
// the gateway returns it verbatim (adding usage.cost_usd when missing).
// Streamed means the provider already sent its chunks through the ChunkWriter.
type ChatResponse struct {
	Model        string
	Content      string
	Reasoning    string
	ToolCalls    []ToolCall
	FinishReason string
	Usage        Usage
	Raw          map[string]any
	Streamed     bool
}

// ChunkWriter sends one streaming chunk ({"choices":[{"delta":…}]}).
// It is nil for non-streaming requests.
type ChunkWriter func(chunk map[string]any) error

// MediaRequest is a normalized image, video or audio generation request.
type MediaRequest struct {
	Kind            string         `json:"-"` // image | video | audio
	Model           string         `json:"model"`
	Prompt          string         `json:"prompt,omitempty"`
	NegativePrompt  string         `json:"negative_prompt,omitempty"`
	AspectRatio     string         `json:"aspect_ratio,omitempty"`
	Resolution      string         `json:"resolution,omitempty"`
	VideoResolution string         `json:"video_resolution,omitempty"`
	N               int            `json:"n,omitempty"`
	ReferenceImages []string       `json:"reference_images,omitempty"`
	ImageURL        string         `json:"image_url,omitempty"`
	ImageURLs       []string       `json:"image_urls,omitempty"`
	SourceImageURL  string         `json:"source_image_url,omitempty"`
	EndImageURL     string         `json:"end_image_url,omitempty"`
	ReferenceVideos []string       `json:"reference_videos,omitempty"`
	ReferenceAudios []string       `json:"reference_audios,omitempty"`
	Duration        int            `json:"duration,omitempty"`
	GenerateAudio   *bool          `json:"generate_audio,omitempty"`
	EditOperation   string         `json:"edit_operation,omitempty"`
	TargetLanguage  string         `json:"target_language,omitempty"`
	TargetLang      string         `json:"target_lang,omitempty"`
	Text            string         `json:"text,omitempty"`
	VoiceID         string         `json:"voice_id,omitempty"`
	Audio           string         `json:"audio,omitempty"`
	Emotion         string         `json:"emotion,omitempty"`
	MaxCostMicro    int64          `json:"max_cost_micro,omitempty"`
	Async           bool           `json:"async,omitempty"`
	Raw             map[string]any `json:"-"`
}

func DecodeMedia(kind string, body []byte) (*MediaRequest, error) {
	var req MediaRequest
	if err := json.Unmarshal(body, &req); err != nil {
		return nil, err
	}
	if err := json.Unmarshal(body, &req.Raw); err != nil {
		return nil, err
	}
	req.Kind = kind
	if len(req.ReferenceImages) == 0 {
		if len(req.ImageURLs) > 0 {
			req.ReferenceImages = req.ImageURLs
		} else if req.ImageURL != "" {
			req.ReferenceImages = []string{req.ImageURL}
		}
	}
	if req.Resolution == "" {
		req.Resolution = req.VideoResolution
	}
	if req.TargetLanguage == "" {
		req.TargetLanguage = req.TargetLang
	}
	req.Resolution = strings.ToLower(strings.TrimSpace(req.Resolution))
	return &req, nil
}

// Asset is one produced file: either inline bytes or a URL the backend can
// fetch without credentials.
type Asset struct {
	URL       string
	Data      []byte
	MIME      string
	PosterURL string
}

// MediaResult is a finished generation. CostUSD is optional: when zero the
// gateway charges the catalog quote.
type MediaResult struct {
	Assets  []Asset
	CostUSD float64
	VoiceID string
	Model   string
}

// Progress is reported while a provider job runs.
type Progress struct {
	Stage   string
	Percent int
}

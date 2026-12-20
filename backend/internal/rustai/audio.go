package rustai

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"
)

// AudioRequest mirrors POST /v1/audio/generations on Suanxi Compute Hub:
// supports MiniMax Speech 2.8 Turbo/HD, ElevenLabs V4 Turbo/V4/V3,
// MiniMax Voice Clone, MiniMax Voice Design, and ElevenLabs Audio Dubbing.
type AudioRequest struct {
	MaxCostMicro  int64  `json:"max_cost_micro,omitempty"`
	Model         string `json:"model"`
	Text          string `json:"text,omitempty"`
	VoiceID       string `json:"voice_id,omitempty"`
	CustomVoiceID string `json:"custom_voice_id,omitempty"`
	Consent       *bool  `json:"consent,omitempty"`
	Prompt        string `json:"prompt,omitempty"`
	Audio         string `json:"audio,omitempty"`
	TargetLang    string `json:"target_lang,omitempty"`
	Emotion       string `json:"emotion,omitempty"`
}

type AudioResult struct {
	URL       string
	RemoteURL string
	VoiceID   string
	Model     string
	JobID     string
	CostUSD   float64
	Raw       map[string]any
}

// GenerateAudio invokes POST /v1/audio/generations and polls /v1/jobs/{id} until ready.
func (c *Client) GenerateAudio(ctx context.Context, apiKey string, reqBody AudioRequest, onProgress func(status string)) (*AudioResult, error) {
	key := c.effectiveKey(apiKey)
	if err := c.checkPolicy(ctx, key, "audio", reqBody.Model); err != nil {
		return nil, err
	}
	if key == "" {
		return nil, ErrMissingKey
	}
	if strings.TrimSpace(reqBody.Model) == "" {
		reqBody.Model = "minimax/speech-2.8-turbo"
	}
	release, err := c.acquireMedia(ctx)
	if err != nil {
		return nil, err
	}
	defer release()
	if err := beginSubmission(ctx); err != nil {
		return nil, err
	}

	rawBody, err := json.Marshal(reqBody)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.BaseURL+"/v1/audio/generations", bytes.NewReader(rawBody))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+key)
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return nil, err
	}
	body, err := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 400 {
		return nil, parseGatewayError(resp.StatusCode, body)
	}
	var data map[string]any
	if err := json.Unmarshal(body, &data); err != nil {
		return nil, err
	}

	audioURL := extractAudioURL(data)
	voiceID := extractVoiceID(data)
	jobID := extractJobID(data)
	if audioURL == "" && voiceID == "" && jobID != "" {
		if onProgress != nil {
			onProgress("音频任务已提交，正在处理…")
		}
		finalData, err := c.PollJob(ctx, key, jobID, 6*time.Minute, onProgress)
		if err != nil {
			return nil, err
		}
		data = finalData
		audioURL = extractAudioURL(data)
		voiceID = extractVoiceID(data)
	}
	if audioURL == "" && voiceID == "" {
		return nil, errors.New("音频任务已完成，但未返回音频地址或音色 ID")
	}
	return &AudioResult{
		URL:       audioURL,
		RemoteURL: audioURL,
		VoiceID:   voiceID,
		Model:     firstNonEmptyStr(extractString(data, "model"), reqBody.Model),
		JobID:     jobID,
		CostUSD:   billed(data, 0),
		Raw:       data,
	}, nil
}

func extractAudioURL(data map[string]any) string {
	for _, container := range []map[string]any{
		data,
		asMap(data["output"]),
		asMap(data["result"]),
		asMap(data["data"]),
	} {
		if container == nil {
			continue
		}
		for _, k := range []string{"audio_url", "trial_audio_url", "url", "media_url", "output_url"} {
			if u := extractString(container, k); u != "" {
				return u
			}
		}
		if a := asMap(container["audio"]); a != nil {
			if u := extractString(a, "url"); u != "" {
				return u
			}
		}
		if arr, ok := container["audios"].([]any); ok && len(arr) > 0 {
			if s, ok := arr[0].(string); ok && s != "" {
				return s
			}
			if m, ok := arr[0].(map[string]any); ok {
				if u := extractString(m, "url"); u != "" {
					return u
				}
			}
		}
		if arr, ok := container["outputs"].([]any); ok && len(arr) > 0 {
			if s, ok := arr[0].(string); ok && s != "" {
				return s
			}
			if m, ok := arr[0].(map[string]any); ok {
				if u := extractString(m, "url"); u != "" {
					return u
				}
			}
		}
	}
	return ""
}

func extractVoiceID(data map[string]any) string {
	for _, container := range []map[string]any{
		data,
		asMap(data["output"]),
		asMap(data["result"]),
		asMap(data["data"]),
	} {
		if container == nil {
			continue
		}
		for _, k := range []string{"voice_id", "custom_voice_id"} {
			if v := extractString(container, k); v != "" {
				return v
			}
		}
	}
	return ""
}

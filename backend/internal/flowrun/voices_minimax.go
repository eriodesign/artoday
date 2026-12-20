package flowrun

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

const minimaxPrefix = "minimax:"
const minimaxCustomPrefix = "minimax:custom:"

var validCustomVoiceID = regexp.MustCompile(`^[A-Za-z0-9_-]{3,80}$`)

// Curated MiniMax Speech persona voices with clear character traits.
// Users may also register custom designed/cloned IDs under minimax:custom:<id>.
var minimaxPresets = map[string]struct {
	rawID string
	label string
	langs []string
}{
	"minimax:female-yujie":     {rawID: "female-yujie", label: "MiniMax · 清冷御姐", langs: []string{"zh", "en", "ja", "ko", "fr", "de", "es"}},
	"minimax:female-chengshu":  {rawID: "female-chengshu", label: "MiniMax · 知性成熟女", langs: []string{"zh", "en", "ja", "ko", "fr", "de", "es"}},
	"minimax:female-tianmei":   {rawID: "female-tianmei", label: "MiniMax · 甜美轻快女", langs: []string{"zh", "en", "ja", "ko", "fr", "de", "es"}},
	"minimax:female-shaonv":    {rawID: "female-shaonv", label: "MiniMax · 清澈少女", langs: []string{"zh", "en", "ja", "ko", "fr", "de", "es"}},
	"minimax:presenter_female": {rawID: "presenter_female", label: "MiniMax · 沉稳女旁白", langs: []string{"zh", "en", "ja", "ko", "fr", "de", "es"}},
	"minimax:male-qn-jingying": {rawID: "male-qn-jingying", label: "MiniMax · 低沉精英男", langs: []string{"zh", "en", "ja", "ko", "fr", "de", "es"}},
	"minimax:male-qn-chengshu": {rawID: "male-qn-chengshu", label: "MiniMax · 浑厚成熟男", langs: []string{"zh", "en", "ja", "ko", "fr", "de", "es"}},
	"minimax:male-qn-badao":    {rawID: "male-qn-badao", label: "MiniMax · 冷峻低音男", langs: []string{"zh", "en", "ja", "ko", "fr", "de", "es"}},
	"minimax:male-qn-qingse":   {rawID: "male-qn-qingse", label: "MiniMax · 清朗少年", langs: []string{"zh", "en", "ja", "ko", "fr", "de", "es"}},
	"minimax:presenter_male":   {rawID: "presenter_male", label: "MiniMax · 沉稳男旁白", langs: []string{"zh", "en", "ja", "ko", "fr", "de", "es"}},
}

var minimaxHTTP = &http.Client{Timeout: 60 * time.Second}

func minimaxConfig() (apiKey, groupID, baseURL, model string) {
	apiKey = strings.TrimSpace(os.Getenv("MINIMAX_API_KEY"))
	groupID = strings.TrimSpace(os.Getenv("MINIMAX_GROUP_ID"))
	baseURL = strings.TrimRight(strings.TrimSpace(os.Getenv("MINIMAX_SPEECH_BASE_URL")), "/")
	if baseURL == "" {
		baseURL = "https://api.minimaxi.com"
	}
	model = strings.TrimSpace(os.Getenv("MINIMAX_SPEECH_MODEL"))
	if model == "" {
		model = "speech-02-hd"
	}
	return
}

// MiniMaxAvailable reports whether cloud MiniMax Speech synthesis & voice design are configured.
func MiniMaxAvailable() bool {
	key, _, _, _ := minimaxConfig()
	return key != "" && CanJoinVideo()
}

func isMiniMaxVoiceID(id string) bool {
	if _, ok := minimaxPresets[id]; ok {
		return true
	}
	if raw, ok := strings.CutPrefix(id, minimaxCustomPrefix); ok {
		return validCustomVoiceID.MatchString(raw)
	}
	return false
}

func minimaxRawVoiceID(id string) string {
	if p, ok := minimaxPresets[id]; ok {
		return p.rawID
	}
	return strings.TrimPrefix(id, minimaxCustomPrefix)
}

func minimaxVoiceList(lang string) []string {
	var out []string
	for id, meta := range minimaxPresets {
		for _, l := range meta.langs {
			if l == lang {
				out = append(out, id)
				break
			}
		}
	}
	sort.Strings(out)
	return out
}

func VoiceLabels() map[string]string {
	out := map[string]string{}
	for id, meta := range minimaxPresets {
		out[id] = meta.label
	}
	return out
}

func inferMiniMaxEmotion(delivery string) string {
	d := strings.ToLower(strings.TrimSpace(delivery))
	if d == "" {
		return ""
	}
	switch {
	case strings.ContainsAny(d, "怒吼骂怒") || strings.Contains(d, "angry") || strings.Contains(d, "furious") || strings.Contains(d, "shout"):
		return "angry"
	case strings.ContainsAny(d, "哭悲伤泣痛") || strings.Contains(d, "哽咽") || strings.Contains(d, "低落") || strings.Contains(d, "sad") || strings.Contains(d, "cry"):
		return "sad"
	case strings.ContainsAny(d, "怕惊恐慌抖") || strings.Contains(d, "紧张") || strings.Contains(d, "fear") || strings.Contains(d, "scared"):
		return "fearful"
	case strings.ContainsAny(d, "笑喜欢") || strings.Contains(d, "开心") || strings.Contains(d, "happy") || strings.Contains(d, "joy"):
		return "happy"
	case strings.Contains(d, "惊讶") || strings.Contains(d, "震惊") || strings.Contains(d, "surpris") || strings.Contains(d, "shock"):
		return "surprised"
	case strings.Contains(d, "厌恶") || strings.Contains(d, "嫌弃") || strings.Contains(d, "冷笑") || strings.Contains(d, "disgust"):
		return "disgusted"
	default:
		return ""
	}
}

func minimaxEndpoint(baseURL, path, groupID string) string {
	u := baseURL + path
	if groupID != "" {
		u += "?GroupId=" + url.QueryEscape(groupID)
	}
	return u
}

func minimaxSynthesizeLine(ctx context.Context, voiceID, text, delivery, outPath string) (float64, error) {
	apiKey, groupID, baseURL, model := minimaxConfig()
	if apiKey == "" {
		return 0, ErrVoiceUnavailable
	}
	voiceSetting := map[string]any{
		"voice_id": minimaxRawVoiceID(voiceID),
		"speed":    1.0,
		"vol":      1.0,
		"pitch":    0,
	}
	if emotion := inferMiniMaxEmotion(delivery); emotion != "" {
		voiceSetting["emotion"] = emotion
	}
	payload := map[string]any{
		"model":         model,
		"text":          text,
		"stream":        false,
		"voice_setting": voiceSetting,
		"audio_setting": map[string]any{
			"sample_rate": 48000,
			"format":      "wav",
			"channel":     1,
		},
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return 0, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, minimaxEndpoint(baseURL, "/v1/t2a_v2", groupID), bytes.NewReader(body))
	if err != nil {
		return 0, err
	}
	req.Header.Set("Authorization", "Bearer "+apiKey)
	req.Header.Set("Content-Type", "application/json")
	resp, err := minimaxHTTP.Do(req)
	if err != nil {
		return 0, ErrVoiceUnavailable
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 24<<20))
	if err != nil || resp.StatusCode >= 400 {
		return 0, ErrVoiceUnavailable
	}
	var parsed struct {
		BaseResp struct {
			StatusCode int    `json:"status_code"`
			StatusMsg  string `json:"status_msg"`
		} `json:"base_resp"`
		Data struct {
			Audio string `json:"audio"`
		} `json:"data"`
		ExtraInfo struct {
			AudioLength int `json:"audio_length"` // milliseconds
		} `json:"extra_info"`
	}
	if json.Unmarshal(raw, &parsed) != nil || parsed.BaseResp.StatusCode != 0 || parsed.Data.Audio == "" {
		return 0, ErrVoiceUnavailable
	}
	audioBytes, err := hex.DecodeString(strings.TrimSpace(parsed.Data.Audio))
	if err != nil || len(audioBytes) < 44 {
		return 0, ErrVoiceUnavailable
	}
	if err := os.WriteFile(outPath, audioBytes, 0o600); err != nil {
		return 0, err
	}
	dur := float64(parsed.ExtraInfo.AudioLength) / 1000.0
	if dur <= 0 {
		dur = probeAudioDuration(ctx, outPath, "wav")
	}
	if dur <= 0 {
		return 0, ErrVoiceUnavailable
	}
	return dur, nil
}

// VoiceDesignRequest creates a persistent persona-matched voice_id from a text
// description (e.g. "age 27, reserved, slightly breathy") using MiniMax Speech Voice Design.
type VoiceDesignRequest struct {
	Prompt      string `json:"prompt"`
	PreviewText string `json:"preview_text"`
	VoiceID     string `json:"voice_id,omitempty"`
}

type VoiceDesignResult struct {
	VoiceID string `json:"voice_id"`
	Src     string `json:"src"`
}

func DesignVoice(ctx context.Context, req VoiceDesignRequest) (*VoiceDesignResult, error) {
	apiKey, groupID, baseURL, _ := minimaxConfig()
	if apiKey == "" {
		return nil, errors.New("云端人设捏音色服务未配置")
	}
	prompt := strings.TrimSpace(req.Prompt)
	preview := strings.TrimSpace(req.PreviewText)
	if preview == "" {
		preview = "下一站，去看看明天的日出。"
	}
	if prompt == "" || utf8.RuneCountInString(prompt) > 400 || utf8.RuneCountInString(preview) > 200 {
		return nil, errors.New("请填写 400 字以内的角色声线人设描述")
	}
	payload := map[string]any{
		"prompt":       prompt,
		"preview_text": preview,
	}
	if raw := strings.TrimSpace(req.VoiceID); raw != "" {
		raw = strings.TrimPrefix(raw, minimaxCustomPrefix)
		if !validCustomVoiceID.MatchString(raw) {
			return nil, errors.New("音色 ID 仅支持 3–80 位字母、数字、下划线或短横线")
		}
		payload["voice_id"] = raw
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, minimaxEndpoint(baseURL, "/v1/voice_design", groupID), bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	httpReq.Header.Set("Authorization", "Bearer "+apiKey)
	httpReq.Header.Set("Content-Type", "application/json")
	resp, err := minimaxHTTP.Do(httpReq)
	if err != nil {
		return nil, ErrVoiceUnavailable
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 24<<20))
	if err != nil || resp.StatusCode >= 400 {
		return nil, ErrVoiceUnavailable
	}
	var parsed struct {
		VoiceID    string `json:"voice_id"`
		TrialAudio string `json:"trial_audio"`
		BaseResp   struct {
			StatusCode int    `json:"status_code"`
			StatusMsg  string `json:"status_msg"`
		} `json:"base_resp"`
	}
	if json.Unmarshal(raw, &parsed) != nil || parsed.BaseResp.StatusCode != 0 || !validCustomVoiceID.MatchString(parsed.VoiceID) {
		return nil, ErrVoiceUnavailable
	}
	audioBytes, err := hex.DecodeString(strings.TrimSpace(parsed.TrialAudio))
	if err != nil || len(audioBytes) < 44 {
		return nil, ErrVoiceUnavailable
	}
	// Detect wav vs mp3 header so the data URL plays reliably in browsers.
	mime := "audio/mpeg"
	if bytes.HasPrefix(audioBytes, []byte("RIFF")) {
		mime = "audio/wav"
	}
	return &VoiceDesignResult{
		VoiceID: minimaxCustomPrefix + parsed.VoiceID,
		Src:     fmt.Sprintf("data:%s;base64,%s", mime, base64.StdEncoding.EncodeToString(audioBytes)),
	}, nil
}

// synthesizeMiniMaxBatch synthesizes all MiniMax jobs into dir and returns durations matching jobs order.
func synthesizeMiniMaxBatch(ctx context.Context, dir string, jobs []voiceJob) ([]float64, error) {
	durs := make([]float64, len(jobs))
	for i, job := range jobs {
		out := filepath.Join(dir, fmt.Sprintf("mm-%d.wav", job.Index))
		dur, err := minimaxSynthesizeLine(ctx, job.VoiceID, job.Text, job.Delivery, out)
		if err != nil {
			return nil, err
		}
		durs[i] = dur
	}
	return durs, nil
}

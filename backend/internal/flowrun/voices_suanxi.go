package flowrun

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"creator-backend/internal/rustai"
	"creator-backend/internal/storage"
)

const elevenPrefix = "elevenlabs:"
const elevenCustomPrefix = "elevenlabs:custom:"

// Curated ElevenLabs persona voices available through Suanxi /v1/audio/generations.
var elevenPresets = map[string]struct {
	rawID string
	label string
}{
	"elevenlabs:Rachel": {rawID: "Rachel", label: "ElevenLabs · Rachel（冷静知性女）"},
	"elevenlabs:Bella":  {rawID: "Bella", label: "ElevenLabs · Bella（温柔柔和女）"},
	"elevenlabs:Domi":   {rawID: "Domi", label: "ElevenLabs · Domi（干练强势女）"},
	"elevenlabs:Elli":   {rawID: "Elli", label: "ElevenLabs · Elli（清澈年轻女）"},
	"elevenlabs:Adam":   {rawID: "Adam", label: "ElevenLabs · Adam（深沉成熟男）"},
	"elevenlabs:Antoni": {rawID: "Antoni", label: "ElevenLabs · Antoni（温润叙事男）"},
	"elevenlabs:Josh":   {rawID: "Josh", label: "ElevenLabs · Josh（低沉磁性男）"},
	"elevenlabs:Arnold": {rawID: "Arnold", label: "ElevenLabs · Arnold（浑厚威严男）"},
	"elevenlabs:Sam":    {rawID: "Sam", label: "ElevenLabs · Sam（沉稳旁白男）"},
}

var gatewayDownloadHTTP = &http.Client{Timeout: 2 * time.Minute}

// SuanxiVoiceContext carries the caller's unified Suanxi client, key and optional
// model overrides (resolved from Settings -> 模型与节点 or per-episode overrides).
type SuanxiVoiceContext struct {
	Client       *rustai.Client
	APIKey       string
	SpeechModel  string
	LipsyncModel string
	Storage      *storage.Service
}

func isElevenLabsVoiceID(id string) bool {
	if _, ok := elevenPresets[id]; ok {
		return true
	}
	if raw, ok := strings.CutPrefix(id, elevenCustomPrefix); ok {
		return validCustomVoiceID.MatchString(raw)
	}
	return false
}

func isCloudVoiceID(id string) bool {
	return isMiniMaxVoiceID(id) || isElevenLabsVoiceID(id)
}

func elevenRawVoiceID(id string) string {
	if p, ok := elevenPresets[id]; ok {
		return p.rawID
	}
	return strings.TrimPrefix(id, elevenCustomPrefix)
}

func elevenVoiceList() []string {
	out := make([]string, 0, len(elevenPresets))
	for id := range elevenPresets {
		out = append(out, id)
	}
	sort.Strings(out)
	return out
}

func CloudVoiceLabels() map[string]string {
	out := VoiceLabels()
	for id, meta := range elevenPresets {
		out[id] = meta.label
	}
	return out
}

func isCloudSpeechModel(model string) bool {
	m := strings.ToLower(strings.TrimSpace(model))
	return m != "" && (strings.Contains(m, "speech-") || strings.Contains(m, "eleven-v") || strings.HasPrefix(m, "minimax/speech") || strings.HasPrefix(m, "elevenlabs/"))
}

func isCloudLipsyncModel(model string) bool {
	m := strings.ToLower(strings.TrimSpace(model))
	return m != "" && (strings.Contains(m, "lipsync") || strings.HasPrefix(m, "sync/"))
}

func pickGatewaySpeechModel(voiceID, preferred string) string {
	pref := strings.TrimSpace(preferred)
	if isElevenLabsVoiceID(voiceID) {
		if strings.Contains(strings.ToLower(pref), "eleven") {
			return pref
		}
		return "elevenlabs/eleven-v4-turbo"
	}
	if isMiniMaxVoiceID(voiceID) {
		if strings.Contains(strings.ToLower(pref), "minimax/speech") || strings.Contains(strings.ToLower(pref), "speech-") {
			return pref
		}
		return "minimax/speech-2.8-turbo"
	}
	if pref != "" {
		return pref
	}
	return "minimax/speech-2.8-turbo"
}

func rawGatewayVoiceID(voiceID string) string {
	if isElevenLabsVoiceID(voiceID) {
		return elevenRawVoiceID(voiceID)
	}
	if isMiniMaxVoiceID(voiceID) {
		return minimaxRawVoiceID(voiceID)
	}
	return voiceID
}

// downloadOrDecodeMedia fetches an https URL or decodes a data: URI into bytes.
func downloadOrDecodeMedia(ctx context.Context, src string) ([]byte, string, error) {
	src = strings.TrimSpace(src)
	if strings.HasPrefix(src, "data:") {
		comma := strings.IndexByte(src, ',')
		if comma < 0 {
			return nil, "", errors.New("invalid data uri")
		}
		meta := src[5:comma]
		mime := strings.SplitN(meta, ";", 2)[0]
		b, err := base64.StdEncoding.DecodeString(src[comma+1:])
		return b, mime, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, src, nil)
	if err != nil {
		return nil, "", err
	}
	resp, err := gatewayDownloadHTTP.Do(req)
	if err != nil {
		return nil, "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		return nil, "", fmt.Errorf("download media status %d", resp.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, 128<<20))
	return b, resp.Header.Get("Content-Type"), err
}

func isTransientAudioErr(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "502") || strings.Contains(msg, "503") || strings.Contains(msg, "504") ||
		strings.Contains(msg, "429") || strings.Contains(msg, "ai_provider_error") || strings.Contains(msg, "timeout")
}

func synthesizeGatewayLine(ctx context.Context, gw *SuanxiVoiceContext, voiceID, text, delivery, outWav string) (float64, error) {
	if gw == nil || gw.Client == nil || gw.APIKey == "" {
		if isMiniMaxVoiceID(voiceID) && MiniMaxAvailable() {
			return minimaxSynthesizeLine(ctx, voiceID, text, delivery, outWav)
		}
		return 0, ErrVoiceUnavailable
	}
	model := pickGatewaySpeechModel(voiceID, gw.SpeechModel)
	emotion := ""
	if isMiniMaxVoiceID(voiceID) {
		emotion = inferMiniMaxEmotion(delivery)
	}
	req := rustai.AudioRequest{
		Model:   model,
		Text:    text,
		VoiceID: rawGatewayVoiceID(voiceID),
		Emotion: emotion,
	}
	var res *rustai.AudioResult
	var err error
	for attempt := 0; attempt < 3; attempt++ {
		if attempt > 0 {
			backoff := time.Duration(attempt) * 1500 * time.Millisecond
			select {
			case <-ctx.Done():
				return 0, ctx.Err()
			case <-time.After(backoff):
			}
		}
		res, err = gw.Client.GenerateAudio(ctx, gw.APIKey, req, nil)
		if err != nil && req.Emotion != "" && !isTransientAudioErr(err) {
			// Fall back cleanly if an upstream gateway route rejects the emotion field.
			req.Emotion = ""
			res, err = gw.Client.GenerateAudio(ctx, gw.APIKey, req, nil)
		}
		if err == nil && res != nil && res.URL != "" {
			break
		}
		if !isTransientAudioErr(err) {
			break
		}
	}
	if err != nil || res == nil || res.URL == "" {
		log.Printf("[voices-gateway] GenerateAudio model=%s voice=%s err=%v url_empty=%v", model, voiceID, err, res == nil || res.URL == "")
		return 0, ErrVoiceUnavailable
	}
	data, _, err := downloadOrDecodeMedia(ctx, res.URL)
	if err != nil || len(data) < 44 {
		log.Printf("[voices-gateway] download model=%s err=%v bytes=%d", model, err, len(data))
		return 0, ErrVoiceUnavailable
	}
	tmp := outWav + ".src"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return 0, err
	}
	defer os.Remove(tmp)
	if err := exec.CommandContext(ctx, "ffmpeg", "-v", "error", "-nostdin", "-y", "-i", tmp,
		"-vn", "-ar", "48000", "-ac", "1", "-c:a", "pcm_s16le", outWav).Run(); err != nil {
		log.Printf("[voices-gateway] ffmpeg transcode model=%s err=%v", model, err)
		return 0, ErrVoiceUnavailable
	}
	dur := probeAudioDuration(ctx, outWav, "wav")
	if dur <= 0 {
		return 0, ErrVoiceUnavailable
	}
	return dur, nil
}

// VoiceCloneRequest clones a user-owned audio sample into a persistent Voice ID via Suanxi minimax/voice-clone.
type VoiceCloneRequest struct {
	AudioURL      string `json:"audio_url"`
	CustomVoiceID string `json:"custom_voice_id,omitempty"`
	Model         string `json:"model,omitempty"`
	Consent       bool   `json:"consent"`
}

func DesignVoiceViaGateway(ctx context.Context, client *rustai.Client, apiKey, model string, req VoiceDesignRequest) (*VoiceDesignResult, float64, error) {
	if client == nil || apiKey == "" {
		res, err := DesignVoice(ctx, req)
		return res, 0, err
	}
	prompt := strings.TrimSpace(req.Prompt)
	preview := strings.TrimSpace(req.PreviewText)
	if preview == "" {
		preview = "下一站，去看看明天的日出。"
	}
	if prompt == "" || utf8.RuneCountInString(prompt) > 400 || utf8.RuneCountInString(preview) > 200 {
		return nil, 0, errors.New("请填写 400 字以内的角色声线人设描述")
	}
	if strings.TrimSpace(model) == "" {
		model = "minimax/voice-design"
	}
	customID := strings.TrimPrefix(strings.TrimSpace(req.VoiceID), minimaxCustomPrefix)
	if customID != "" && !validCustomVoiceID.MatchString(customID) {
		return nil, 0, errors.New("音色 ID 仅支持 3–80 位字母、数字、下划线或短横线")
	}
	res, err := client.GenerateAudio(ctx, apiKey, rustai.AudioRequest{
		Model:         model,
		Prompt:        prompt,
		Text:          preview,
		CustomVoiceID: customID,
	}, nil)
	if err != nil {
		return nil, 0, err
	}
	vid := res.VoiceID
	if vid == "" {
		vid = customID
	}
	if !validCustomVoiceID.MatchString(vid) {
		return nil, res.CostUSD, errors.New("未返回有效音色 ID")
	}
	src := res.URL
	if src != "" && !strings.HasPrefix(src, "data:") {
		if b, mime, dlErr := downloadOrDecodeMedia(ctx, src); dlErr == nil && len(b) > 44 {
			if mime == "" {
				mime = "audio/mpeg"
				if bytes.HasPrefix(b, []byte("RIFF")) {
					mime = "audio/wav"
				}
			}
			src = fmt.Sprintf("data:%s;base64,%s", strings.SplitN(mime, ";", 2)[0], base64.StdEncoding.EncodeToString(b))
		}
	}
	return &VoiceDesignResult{VoiceID: minimaxCustomPrefix + vid, Src: src}, res.CostUSD, nil
}

func CloneVoiceViaGateway(ctx context.Context, client *rustai.Client, apiKey string, store *storage.Service, req VoiceCloneRequest, localPath, format string) (*VoiceDesignResult, float64, error) {
	if client == nil || apiKey == "" {
		return nil, 0, errors.New("音色克隆服务不可用，请先配置引擎密钥")
	}
	if !req.Consent {
		return nil, 0, errors.New("克隆音色前请确认已获得声音主体授权")
	}
	customID := strings.TrimPrefix(strings.TrimSpace(req.CustomVoiceID), minimaxCustomPrefix)
	if customID != "" && !validCustomVoiceID.MatchString(customID) {
		return nil, 0, errors.New("音色 ID 仅支持 3–80 位字母、数字、下划线或短横线")
	}
	model := strings.TrimSpace(req.Model)
	if model == "" {
		model = "minimax/voice-clone"
	}
	audioRef := req.AudioURL
	if store != nil {
		if pub, err := store.EnsurePublicURL(ctx, req.AudioURL); err == nil && strings.HasPrefix(pub, "http") {
			audioRef = pub
		}
	}
	if !strings.HasPrefix(audioRef, "http") {
		raw, err := os.ReadFile(localPath)
		if err != nil || len(raw) == 0 || len(raw) > 20<<20 {
			return nil, 0, errors.New("无法读取音频样本（须小于 20 MB）")
		}
		mime := "audio/wav"
		if format == "mp3" {
			mime = "audio/mpeg"
		}
		audioRef = "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(raw)
	}
	consent := true
	res, err := client.GenerateAudio(ctx, apiKey, rustai.AudioRequest{
		Model:         model,
		Audio:         audioRef,
		CustomVoiceID: customID,
		Consent:       &consent,
	}, nil)
	if err != nil {
		return nil, 0, err
	}
	vid := res.VoiceID
	if vid == "" {
		vid = customID
	}
	if !validCustomVoiceID.MatchString(vid) {
		return nil, res.CostUSD, errors.New("音色克隆完成但未返回有效 Voice ID")
	}
	return &VoiceDesignResult{VoiceID: minimaxCustomPrefix + vid, Src: res.URL}, res.CostUSD, nil
}

// cloudLipsyncShot sends a normalized shot take + speech WAV to Suanxi Sync Lipsync
// (sync/lipsync-3, sync/lipsync-3/avatar, sync/lipsync-2-pro) and replaces the take in place.
func cloudLipsyncShot(ctx context.Context, gw *SuanxiVoiceContext, takePath, audioPath string, w, h, seconds int) error {
	if gw == nil || gw.Client == nil || gw.APIKey == "" || !isCloudLipsyncModel(gw.LipsyncModel) {
		return errors.New("云端口型服务不可用")
	}
	dir := filepath.Dir(takePath)
	vidMP4 := filepath.Join(dir, "ls-in.mp4")
	audMP3 := filepath.Join(dir, "ls-in.mp3")
	defer os.Remove(vidMP4)
	defer os.Remove(audMP3)

	if err := exec.CommandContext(ctx, "ffmpeg", "-v", "error", "-nostdin", "-y",
		"-i", takePath, "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-pix_fmt", "yuv420p", "-movflags", "+faststart", vidMP4).Run(); err != nil {
		return errors.New("口型视频预处理失败")
	}
	if err := exec.CommandContext(ctx, "ffmpeg", "-v", "error", "-nostdin", "-y",
		"-i", audioPath, "-vn", "-ar", "48000", "-ac", "1", "-c:a", "libmp3lame", "-b:a", "128k", audMP3).Run(); err != nil {
		// Fallback to wav if libmp3lame is unavailable in ffmpeg build
		audMP3 = audioPath
	}
	vBytes, err := os.ReadFile(vidMP4)
	if err != nil || len(vBytes) == 0 || len(vBytes) > 20<<20 {
		return errors.New("口型输入视频超过 20 MB 限制")
	}
	aBytes, err := os.ReadFile(audMP3)
	if err != nil || len(aBytes) == 0 {
		return errors.New("口型输入音频不可用")
	}
	aMime := "audio/mpeg"
	if strings.HasSuffix(audMP3, ".wav") {
		aMime = "audio/wav"
	}
	res, err := gw.Client.GenerateVideo(ctx, gw.APIKey, rustai.VideoRequest{
		Model: gw.LipsyncModel,
		Video: "data:video/mp4;base64," + base64.StdEncoding.EncodeToString(vBytes),
		Audio: "data:" + aMime + ";base64," + base64.StdEncoding.EncodeToString(aBytes),
	}, nil)
	if err != nil || res.URL == "" {
		return fmt.Errorf("云端口型同步失败：%v", err)
	}
	outBytes, _, err := downloadOrDecodeMedia(ctx, res.URL)
	if err != nil || len(outBytes) == 0 {
		return errors.New("口型成片下载失败")
	}
	rawOut := filepath.Join(dir, "ls-out.mp4")
	defer os.Remove(rawOut)
	if err := os.WriteFile(rawOut, outBytes, 0o600); err != nil {
		return err
	}
	// Re-normalize to exact timeline fps, dimensions, duration & PCM audio.
	fixed := filepath.Join(dir, "ls-norm.mkv")
	if err := normalizeTake(ctx, rawOut, fixed, w, h, seconds, dubTrack{path: audioPath}); err != nil {
		return err
	}
	return os.Rename(fixed, takePath)
}

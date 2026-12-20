package handlers

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"net/http"
	"strings"
	"time"

	"creator-backend/internal/billing"
	"creator-backend/internal/flowrun"
	"creator-backend/internal/httpx"
	"creator-backend/internal/rustai"
)

func (a *App) reserveAudioCharge(ctx context.Context, uid int64, kind, model, label string, fallbackUSD float64) (context.Context, func(actualUSD float64, ok bool), error) {
	if a.Billing == nil || !a.Billing.Enabled() || uid <= 0 {
		return ctx, func(float64, bool) {}, nil
	}
	prices, err := a.Billing.Prices(ctx, 0)
	if err != nil {
		return ctx, nil, err
	}
	est := fallbackUSD
	if a.RustAI != nil {
		for _, m := range a.RustAI.CachedModels() {
			if (m.Code == model || m.ID == model) && m.EstimatedUSD > 0 {
				est = m.EstimatedUSD
				break
			}
		}
	}
	factor := prices.Factor("audio", model, "")
	hold, err := a.Billing.Reserve(ctx, uid, billing.Ref{Type: kind, Key: rand.Text(), Label: label}, a.Billing.ToCredits(est*factor))
	if err != nil {
		return ctx, nil, err
	}
	return billing.WithHold(ctx, hold), func(actualUSD float64, ok bool) {
		usd := actualUSD
		if ok && usd <= 0 {
			usd = est
		}
		_, _ = a.Billing.Finish(context.WithoutCancel(ctx), uid, hold, a.Billing.ToCredits(usd*factor), ok, &billing.Usage{
			Kind:    kind,
			Details: map[string]any{"cost_usd": usd, "model": model, "factor": factor, "price_version": prices.Revision},
		})
	}, nil
}

func (a *App) voiceGateway(ctx context.Context, uid int64, speechModel, lipsyncModel string) *flowrun.SuanxiVoiceContext {
	if a.RustAI == nil || a.Executor == nil {
		return nil
	}
	key := a.Executor.ResolveRustAIKey(ctx, uid)
	if key == "" {
		return nil
	}
	return &flowrun.SuanxiVoiceContext{
		Client:       a.RustAI,
		APIKey:       key,
		SpeechModel:  speechModel,
		LipsyncModel: lipsyncModel,
		Storage:      a.Storage,
	}
}

func (a *App) resolveUserVoiceModel(ctx context.Context, uid int64, role, explicit string) string {
	if s := strings.TrimSpace(explicit); s != "" {
		return s
	}
	if a.DB != nil && uid > 0 {
		if defs := a.creationSettings(ctx, uid); defs != nil {
			if m := strings.TrimSpace(defs["personal"].Models[role]); m != "" {
				return m
			}
			if m := strings.TrimSpace(defs["platform"].Models[role]); m != "" {
				return m
			}
		}
	}
	return ""
}

func (a *App) episodeVoices(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()
	uid := httpx.UserID(r)
	var models []rustai.ModelInfo
	hasKey := false
	if a.RustAI != nil {
		var key string
		if a.Executor != nil {
			key = a.Executor.ResolveRustAIKey(ctx, uid)
			hasKey = key != ""
		}
		if hasKey {
			models, _ = a.RustAI.ListModels(ctx, key, false)
		} else {
			models, _ = a.RustAI.PublicModels(ctx)
		}
	}
	blocks, _ := a.modelBlocks(ctx)
	var speechModels, lipsyncModels, cloneModels, designModels, dubModels []string
	hasMiniMaxSpeech := flowrun.MiniMaxAvailable()
	hasElevenSpeech := false
	for _, m := range models {
		if m.Deprecated || blocks[m.Modality+":"+m.ID] {
			continue
		}
		low := strings.ToLower(m.ID + " " + m.Code)
		for _, capName := range m.Capabilities {
			switch capName {
			case "speech":
				speechModels = append(speechModels, m.Code)
				if hasKey && strings.Contains(low, "minimax") {
					hasMiniMaxSpeech = true
				}
				if hasKey && strings.Contains(low, "eleven") {
					hasElevenSpeech = true
				}
			case "lipsync":
				lipsyncModels = append(lipsyncModels, m.Code)
			case "voice_clone":
				cloneModels = append(cloneModels, m.Code)
			case "voice_design":
				designModels = append(designModels, m.Code)
			case "audio_dubbing", "video_dubbing":
				dubModels = append(dubModels, m.Code)
			}
		}
	}
	gwDesign := (hasKey && len(designModels) > 0) || flowrun.MiniMaxAvailable()
	gwClone := hasKey && len(cloneModels) > 0
	gwLipsync := hasKey && len(lipsyncModels) > 0
	httpx.OK(w, map[string]any{
		"sync":      flowrun.DialogueAvailable(),
		"available": flowrun.VoicesAvailable() || hasMiniMaxSpeech || hasElevenSpeech,
		"voices":    flowrun.VoiceCatalogFor(hasMiniMaxSpeech, hasElevenSpeech),
		"labels":    flowrun.CloudVoiceLabels(),
		"cloud": map[string]any{
			"gateway":      hasKey,
			"minimax":      hasMiniMaxSpeech,
			"elevenlabs":   hasElevenSpeech,
			"design":       gwDesign,
			"clone":        gwClone,
			"lipsync":      gwLipsync,
			"speech":       speechModels,
			"lipsync_list": lipsyncModels,
			"clone_list":   cloneModels,
			"design_list":  designModels,
			"dubbing_list": dubModels,
		},
	})
}

func (a *App) previewVoice(w http.ResponseWriter, r *http.Request) {
	var req flowrun.VoicePreview
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	if err := httpx.ReadJSON(r, &req); err != nil {
		httpx.Error(w, "invalid_json", http.StatusBadRequest)
		return
	}
	uid := httpx.UserID(r)
	speechModel := a.resolveUserVoiceModel(r.Context(), uid, "speech", req.SpeechModel)
	req.SpeechModel = speechModel
	gw := a.voiceGateway(r.Context(), uid, speechModel, "")
	audio, err := req.RenderWithGateway(r.Context(), gw)
	if err != nil {
		code := "固定配音服务不可用"
		if errors.Is(err, flowrun.ErrLongLine) {
			code = flowrun.ErrLongLine.Error()
		}
		httpx.Error(w, code, http.StatusUnprocessableEntity)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	httpx.OK(w, map[string]string{"src": "data:audio/wav;base64," + base64.StdEncoding.EncodeToString(audio)})
}

func (a *App) designVoice(w http.ResponseWriter, r *http.Request) {
	var req struct {
		flowrun.VoiceDesignRequest
		Model string `json:"model,omitempty"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	if err := httpx.ReadJSON(r, &req); err != nil {
		httpx.Error(w, "invalid_json", http.StatusBadRequest)
		return
	}
	uid := httpx.UserID(r)
	model := a.resolveUserVoiceModel(r.Context(), uid, "voice_design", req.Model)
	if model == "" {
		model = "minimax/voice-design"
	}
	gw := a.voiceGateway(r.Context(), uid, "", "")
	var client *rustai.Client
	var apiKey string
	if gw != nil {
		client, apiKey = gw.Client, gw.APIKey
	}
	chargeCtx, finishCharge, err := a.reserveAudioCharge(r.Context(), uid, "voice_design", model, "人设捏音色", 4.65)
	if err != nil {
		if creditErr(w, err, nil) {
			return
		}
		httpx.Error(w, err.Error(), http.StatusUnprocessableEntity)
		return
	}
	res, costUSD, err := flowrun.DesignVoiceViaGateway(chargeCtx, client, apiKey, model, req.VoiceDesignRequest)
	finishCharge(costUSD, err == nil && res != nil)
	if err != nil {
		httpx.Error(w, err.Error(), http.StatusUnprocessableEntity)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	httpx.OK(w, res)
}

func (a *App) cloneVoice(w http.ResponseWriter, r *http.Request) {
	var req flowrun.VoiceCloneRequest
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	if err := httpx.ReadJSON(r, &req); err != nil {
		httpx.Error(w, "invalid_json", http.StatusBadRequest)
		return
	}
	uid := httpx.UserID(r)
	if uid <= 0 || a.DB == nil || a.Storage == nil {
		httpx.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	u := strings.TrimSpace(req.AudioURL)
	var one int
	if u == "" || strings.Contains(u, "..") || strings.ContainsAny(u, "?#") || strings.HasPrefix(u, "/storage/private/") ||
		a.DB.QueryRowContext(r.Context(), "SELECT 1 FROM ai_assets WHERE user_id=? AND BINARY url=? AND type='audio' LIMIT 1", uid, u).Scan(&one) != nil {
		httpx.Error(w, "请使用本人上传的 MP3 或 WAV 音频样本", http.StatusUnprocessableEntity)
		return
	}
	format := "wav"
	if strings.HasSuffix(strings.ToLower(u), ".mp3") {
		format = "mp3"
	} else if !strings.HasSuffix(strings.ToLower(u), ".wav") {
		httpx.Error(w, "请使用本人上传的 MP3 或 WAV 音频样本", http.StatusUnprocessableEntity)
		return
	}
	localPath, _, err := a.Storage.EnsureLocalMedia(r.Context(), u)
	if err != nil {
		httpx.Error(w, "音频样本读取失败", http.StatusUnprocessableEntity)
		return
	}
	req.Model = a.resolveUserVoiceModel(r.Context(), uid, "voice_clone", req.Model)
	if req.Model == "" {
		req.Model = "minimax/voice-clone"
	}
	gw := a.voiceGateway(r.Context(), uid, "", "")
	if gw == nil {
		httpx.Error(w, "音色克隆服务不可用，请先配置引擎密钥", http.StatusUnprocessableEntity)
		return
	}
	chargeCtx, finishCharge, err := a.reserveAudioCharge(r.Context(), uid, "voice_clone", req.Model, "角色音色克隆", 2.40)
	if err != nil {
		if creditErr(w, err, nil) {
			return
		}
		httpx.Error(w, err.Error(), http.StatusUnprocessableEntity)
		return
	}
	res, costUSD, err := flowrun.CloneVoiceViaGateway(chargeCtx, gw.Client, gw.APIKey, a.Storage, req, localPath, format)
	finishCharge(costUSD, err == nil && res != nil)
	if err != nil {
		httpx.Error(w, err.Error(), http.StatusUnprocessableEntity)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	httpx.OK(w, res)
}

package handlers

import (
	"context"
	"creator-backend/internal/agent"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"log"
	"net/http"
	"strings"
	"time"

	"creator-backend/internal/billing"
	"creator-backend/internal/db"
	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
	"creator-backend/internal/rustai"
	"creator-backend/internal/storage"
)

func (a *App) AIChat(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	var body struct {
		ProjectID    pubid.ID             `json:"project_id"`
		Model        string               `json:"model"`
		Prompt       string               `json:"prompt"`
		SystemPrompt string               `json:"system_prompt"`
		Messages     []rustai.ChatMessage `json:"messages"`
	}
	if err := httpx.ReadJSON(r, &body); err != nil {
		httpx.Error(w, "invalid_json", http.StatusBadRequest)
		return
	}
	msgs := body.Messages
	if len(msgs) == 0 {
		if body.SystemPrompt != "" {
			msgs = append(msgs, rustai.ChatMessage{Role: "system", Content: body.SystemPrompt})
		}
		msgs = append(msgs, rustai.ChatMessage{Role: "user", Content: body.Prompt})
	}
	model := body.Model
	if model == "" {
		model = a.Cfg.RustAITextModel
	}
	key := a.Executor.ResolveRustAIKey(r.Context(), uid)
	res, err := agent.BilledChat(r.Context(), a.Billing, uid, "文本对话", a.RustAI, key, rustai.ChatRequest{
		Model:    model,
		Messages: msgs,
	}, nil)
	if err != nil {
		if creditErr(w, err, nil) {
			return
		}
		a.logPromptRun(r, uid, body.ProjectID.Int64(), "ifashop_rust_ai", model, "chat", body.Prompt, body.SystemPrompt, nil, "failed", err.Error())
		httpx.Error(w, a.RustAI.FriendlyError(err), http.StatusBadGateway)
		return
	}
	out := map[string]any{
		"text":          res.Text,
		"reply":         res.Text,
		"model":         res.Model,
		"provider":      "ifashop_rust_ai",
		"input_tokens":  res.InputTokens,
		"output_tokens": res.OutputTokens,
		"cost_usd":      res.CostUSD,
	}
	runID := a.logPromptRun(r, uid, body.ProjectID.Int64(), "ifashop_rust_ai", res.Model, "chat", body.Prompt, body.SystemPrompt, out, "success", "")
	out["run_id"] = pubid.Of(runID)
	httpx.OK(w, out)
}

func (a *App) AIGenerateImage(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	var body struct {
		ProjectID      pubid.ID `json:"project_id"`
		Model          string   `json:"model"`
		Prompt         string   `json:"prompt"`
		NegativePrompt string   `json:"negative_prompt"`
		AspectRatio    string   `json:"aspect_ratio"`
		Aspect         string   `json:"aspect"`
		Resolution     string   `json:"resolution"`
		N              int      `json:"n"`
		Count          int      `json:"count"`
	}
	if err := httpx.ReadJSON(r, &body); err != nil {
		httpx.Error(w, "invalid_json", http.StatusBadRequest)
		return
	}
	if strings.TrimSpace(body.Prompt) == "" {
		httpx.Error(w, "missing_prompt", http.StatusBadRequest)
		return
	}
	model := body.Model
	if model == "" {
		model = a.Cfg.RustAIImageModel
	}
	aspect := body.AspectRatio
	if aspect == "" {
		aspect = body.Aspect
	}
	n := body.N
	if n <= 0 {
		n = body.Count
	}
	if n <= 0 {
		n = 1
	}

	key := a.Executor.ResolveRustAIKey(r.Context(), uid)
	res, err := a.directImage(r.Context(), uid, key, rustai.ImageRequest{
		Model:          model,
		Prompt:         body.Prompt,
		NegativePrompt: body.NegativePrompt,
		AspectRatio:    aspect,
		Resolution:     body.Resolution,
		N:              n,
	})
	if err != nil {
		if creditErr(w, err, nil) {
			return
		}
		a.logPromptRun(r, uid, body.ProjectID.Int64(), "ifashop_rust_ai", model, "generate_image", body.Prompt, "", nil, "failed", err.Error())
		httpx.Error(w, a.RustAI.FriendlyError(err), http.StatusBadGateway)
		return
	}

	urls := a.directImageURLs(r.Context(), uid, body.ProjectID.Int64(), res)
	out := map[string]any{
		"url":      firstStr(urls),
		"images":   urls,
		"model":    res.Model,
		"provider": "ifashop_rust_ai",
		"cost_usd": res.CostUSD,
	}
	runID := a.logPromptRun(r, uid, body.ProjectID.Int64(), "ifashop_rust_ai", res.Model, "generate_image", body.Prompt, "", out, "success", "")
	out["run_id"] = pubid.Of(runID)
	httpx.OK(w, out)
}

func (a *App) AIEditImage(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	var body struct {
		ProjectID pubid.ID `json:"project_id"`
		Model     string   `json:"model"`
		Prompt    string   `json:"prompt"`
		ImageURL  string   `json:"image_url"`
		MaskURL   string   `json:"mask_url"`
	}
	if err := httpx.ReadJSON(r, &body); err != nil {
		httpx.Error(w, "invalid_json", http.StatusBadRequest)
		return
	}
	model := body.Model
	if model == "" {
		model = a.Cfg.RustAIImageModel
	}
	normImg, err := a.Storage.NormalizeImageForRustAI(body.ImageURL)
	if err != nil {
		httpx.Error(w, "invalid_image_url", http.StatusBadRequest)
		return
	}
	var normMask string
	if body.MaskURL != "" {
		normMask, _ = a.Storage.NormalizeImageForRustAI(body.MaskURL)
	}
	key := a.Executor.ResolveRustAIKey(r.Context(), uid)
	res, err := a.directImage(r.Context(), uid, key, rustai.ImageRequest{
		Model:    model,
		Prompt:   body.Prompt,
		ImageURL: normImg,
		MaskURL:  normMask,
	})
	if err != nil {
		if creditErr(w, err, nil) {
			return
		}
		httpx.Error(w, a.RustAI.FriendlyError(err), http.StatusBadGateway)
		return
	}
	urls := a.directImageURLs(r.Context(), uid, body.ProjectID.Int64(), res)
	out := map[string]any{"cost_usd": res.CostUSD, "url": firstStr(urls), "images": urls, "model": res.Model, "provider": "ifashop_rust_ai"}
	a.logPromptRun(r, uid, body.ProjectID.Int64(), "ifashop_rust_ai", res.Model, "edit_image", body.Prompt, "", out, "success", "")
	httpx.OK(w, out)
}

func (a *App) AIDesignPlan(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	var body struct {
		ProjectID pubid.ID `json:"project_id"`
		Brief     string   `json:"brief"`
		Prompt    string   `json:"prompt"`
	}
	_ = httpx.ReadJSON(r, &body)
	brief := body.Brief
	if brief == "" {
		brief = body.Prompt
	}
	key := a.Executor.ResolveRustAIKey(r.Context(), uid)
	res, err := agent.BilledChat(r.Context(), a.Billing, uid, "设计方案", a.RustAI, key, rustai.ChatRequest{
		Model: a.Cfg.RustAITextModel,
		Messages: []rustai.ChatMessage{
			{Role: "system", Content: "Return a JSON design plan with keys: title, layout, palette (array of hex), headline, subheadline, image_prompt."},
			{Role: "user", Content: brief},
		},
		ResponseFormat: map[string]any{"type": "json_object"},
	}, nil)
	if err != nil {
		if creditErr(w, err, nil) {
			return
		}
		httpx.Error(w, a.RustAI.FriendlyError(err), http.StatusBadGateway)
		return
	}
	var plan any
	if err := json.Unmarshal([]byte(res.Text), &plan); err != nil {
		plan = map[string]any{"text": res.Text}
	}
	a.logPromptRun(r, uid, body.ProjectID.Int64(), "ifashop_rust_ai", res.Model, "design_plan", brief, "", plan, "success", "")
	httpx.OK(w, plan)
}

func (a *App) ListAIRuns(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	rows, err := a.DB.QueryContext(r.Context(),
		`SELECT id, project_id, provider, model, intent, input_prompt, output_json, status, error_message, created_at
		 FROM ai_prompt_runs WHERE user_id = ? ORDER BY id DESC LIMIT 50`, uid)
	if err != nil {
		httpx.Error(w, "query_failed", http.StatusInternalServerError)
		return
	}
	defer rows.Close()
	list := []map[string]any{}
	for rows.Next() {
		var id int64
		var pid sql.NullInt64
		var prov, intent, status, ca string
		var model, ip, oj, em sql.NullString
		if rows.Scan(&id, &pid, &prov, &model, &intent, &ip, &oj, &status, &em, &ca) == nil {
			var parsed any
			if oj.Valid {
				_ = json.Unmarshal([]byte(oj.String), &parsed)
				pubid.PublicizeKeys(parsed, "asset_id", "asset_ids") // Asset ID recorded by the asynchronous worker
			}
			list = append(list, map[string]any{
				"id": pubid.Of(id), "project_id": pubid.OfNull(pid), "provider": prov, "model": db.NullStr(model),
				"intent": intent, "input_prompt": db.NullStr(ip), "output_json": parsed,
				"status": status, "error_message": db.NullStr(em), "created_at": ca,
			})
		}
	}
	httpx.OK(w, list)
}

func (a *App) GetAIRun(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	id := httpx.PathInt64(r, "id")
	var pid sql.NullInt64
	var prov, intent, status, ca string
	var model, ip, oj, em sql.NullString
	err := a.DB.QueryRowContext(r.Context(),
		`SELECT project_id, provider, model, intent, input_prompt, output_json, status, error_message, created_at
		 FROM ai_prompt_runs WHERE id = ? AND user_id = ?`, id, uid,
	).Scan(&pid, &prov, &model, &intent, &ip, &oj, &status, &em, &ca)
	if err != nil {
		httpx.Error(w, "run_not_found", http.StatusNotFound)
		return
	}
	var parsed any
	if oj.Valid {
		_ = json.Unmarshal([]byte(oj.String), &parsed)
		pubid.PublicizeKeys(parsed, "asset_id", "asset_ids")
	}
	httpx.OK(w, map[string]any{
		"id": pubid.Of(id), "project_id": pubid.OfNull(pid), "provider": prov, "model": db.NullStr(model),
		"intent": intent, "input_prompt": db.NullStr(ip), "output_json": parsed,
		"status": status, "error_message": db.NullStr(em), "created_at": ca,
	})
}

func (a *App) logPromptRun(r *http.Request, uid, pid int64, provider, model, intent, prompt, sysPrompt string, out any, status, errMsg string) int64 {
	var pidVal any
	if pid > 0 {
		pidVal = pid
	}
	var outStr any
	if out != nil {
		if b, err := json.Marshal(out); err == nil {
			outStr = string(b)
		}
	}
	res, err := a.DB.ExecContext(r.Context(),
		`INSERT INTO ai_prompt_runs (user_id, project_id, provider, model, intent, input_prompt, system_prompt, output_json, status, error_message)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		uid, pidVal, provider, model, intent, prompt, sysPrompt, outStr, status, errMsg,
	)
	if err != nil {
		return 0
	}
	id, _ := res.LastInsertId()
	return id
}

func firstStr(arr []string) string {
	if len(arr) > 0 {
		return arr[0]
	}
	return ""
}

// Legacy image endpoints bypass agent tools. Keep their reservation and
// settlement together so an edit, batch or cancelled request is booked once.
func (a *App) directImage(ctx context.Context, uid int64, key string, req rustai.ImageRequest) (result *rustai.ImageResult, err error) {
	if !a.Billing.Enabled() || billing.IsCovered(ctx) || key == "" {
		return a.RustAI.GenerateImage(ctx, key, req, nil)
	}
	count := min(4, max(1, req.N))
	price := 0.045
	read, cancel := context.WithTimeout(ctx, 5*time.Second)
	models, _ := a.RustAI.ListModels(read, key, false)
	cancel()
	label := "生成图像"
	if req.ImageURL != "" {
		label = "编辑图像"
	}
	for _, m := range models {
		if m.Modality == "image" && (m.ID == req.Model || m.Code == req.Model || ((req.Model == "" || req.Model == "auto" || req.Model == "image/default") && m.IsDefault)) {
			if usd := m.Quote(req.Resolution, 0); usd > 0 {
				price = usd
			}
			if req.ImageURL != "" {
				price += m.Pricing.PerRef
			}
			break
		}
	}
	prices, err := a.Billing.Prices(ctx, 0)
	if err != nil {
		return nil, err
	}
	factor := prices.Factor("image", req.Model, "")
	hold, err := a.Billing.Reserve(ctx, uid, billing.Ref{Type: "direct_image", Key: rand.Text(), Label: label}, a.Billing.ToCredits(price*float64(count)*factor))
	if err != nil {
		return nil, err
	}
	defer func() {
		ok := err == nil && result != nil
		var usd float64
		if ok {
			usd = result.BillableUSD()
			result.CostUSD = a.Billing.BillableUSD(usd * factor)
		}
		if _, e := a.Billing.Finish(context.WithoutCancel(ctx), uid, hold, a.Billing.ToCredits(usd*factor), ok, &billing.Usage{Kind: "image_gen", Details: map[string]any{"cost_usd": usd, "model": req.Model, "factor": factor, "price_version": prices.Revision}}); e != nil {
			log.Printf("[credits] direct image settlement failed: %v", e)
		}
	}()
	return a.RustAI.GenerateImage(billing.WithHold(ctx, hold), key, req, nil)
}

func (a *App) directImageURLs(ctx context.Context, uid, projectID int64, res *rustai.ImageResult) []string {
	urls := []string{}
	for _, b64 := range res.B64s {
		if sf, err := a.Storage.SaveBase64(b64, "png", "generated"); err == nil {
			urls = append(urls, sf.URL)
		}
	}
	for _, u := range res.URLs {
		if sf, err := a.Storage.GeneratedImage(u, "png"); err == nil {
			if storage.IsImageCDN(u) && a.DB != nil {
				_, err := a.DB.ExecContext(ctx, `INSERT INTO ai_assets (user_id,project_id,type,source,filename,mime_type,file_size,width,height,url)
                  VALUES (?,NULLIF(?,0),'image','ai_generated',?,?,0,0,0,?)`, uid, projectID, sf.Filename, sf.MimeType, u)
				if err != nil {
					log.Printf("[direct-image] cannot register asset: %v", err)
				}
			}
			urls = append(urls, sf.URL)
		} else {
			urls = append(urls, u)
		}
	}
	return urls
}

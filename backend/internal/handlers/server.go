package handlers

import (
	"context"
	"database/sql"
	"net/http"
	"sync"
	"time"

	"creator-backend/internal/agent"
	"creator-backend/internal/billing"
	"creator-backend/internal/collab"
	"creator-backend/internal/config"
	"creator-backend/internal/flowrun"
	"creator-backend/internal/httpx"
	"creator-backend/internal/redisx"
	"creator-backend/internal/rustai"
	"creator-backend/internal/storage"
	"creator-backend/internal/workflow"
	"creator-backend/internal/ws"
)

type App struct {
	Cfg      *config.Config
	DB       *sql.DB
	RDB      *redisx.Client
	Hub      *ws.Hub
	Storage  *storage.Service
	Billing  *billing.Service
	RustAI   *rustai.Client
	Executor *workflow.Executor
	Agent    *agent.Engine
	Flows    *flowrun.Service

	jobs sync.WaitGroup

	sysPromptsMu     sync.RWMutex
	sysPromptsList   []byte
	sysPromptsETag   string
	sysPromptsExpiry time.Time
	sysPromptItems   map[string]cachedPromptItem
}

type cachedPromptItem struct {
	body   []byte
	etag   string
	expiry time.Time
}

// Called only once the public HTTP listener has drained. Node and prompt
// jobs deliberately outlive their requests and must finish writing results.
func (a *App) WaitJobs() { a.jobs.Wait() }

func (a *App) WorkService() *collab.Service {
	return &collab.Service{DB: a.DB, Cache: a.RDB, Files: a.Storage, Config: a.Cfg, TalentPreviews: a.memberTalentPreviews}
}

func (a *App) Handler() http.Handler {
	mux := http.NewServeMux()
	a.bmRoutes(mux)
	mux.HandleFunc("GET /api/enterprise/invitations", a.employeeInvites)
	mux.HandleFunc("POST /api/enterprise/invitations", a.employeeInvites)
	mux.HandleFunc("GET /api/enterprise", a.enterprise(false))
	mux.HandleFunc("POST /api/enterprise", a.enterprise(false))
	mux.HandleFunc("GET /api/enterprise/activity", a.enterpriseActivity)
	mux.HandleFunc("GET /api/enterprise/runs/{id}/results", a.enterpriseResults)
	a.WorkService().Routes(mux)
	mux.HandleFunc("GET /api/media-tools", a.listMediaTools)
	if a.RustAI != nil && a.DB != nil {
		a.RustAI.AllowModel = a.modelAllowed
	}

	// Serve uploaded and generated assets without directory listings. Paths under private/ need signatures. See storage/private.go.
	fileServer := http.StripPrefix("/storage/", a.Storage.PublicHandler())
	// GET already matches HEAD. A separate HEAD handler would conflict with the more specific private route and panic on startup.
	mux.Handle("GET /storage/", fileServer)
	mux.HandleFunc("GET /storage/private/", a.ServePrivateFile)

	// Health
	mux.HandleFunc("GET /api/health", a.Health)
	mux.HandleFunc("GET /api/video-join", func(w http.ResponseWriter, r *http.Request) {
		httpx.OK(w, map[string]bool{"available": flowrun.CanJoinVideo()})
	})
	mux.HandleFunc("POST /api/video/performance", httpx.AIRateLimit(a.Cfg, a.RDB, a.VideoPerformance))
	mux.HandleFunc("POST /api/video/speech-check", httpx.AIRateLimit(a.Cfg, a.RDB, a.VideoSpeechCheck))
	mux.HandleFunc("POST /api/video/breakdown", httpx.AIRateLimit(a.Cfg, a.RDB, a.VideoBreakdown))
	// Local Go and FFmpeg tools cover shot detection, stills, easing curves, highlights and open motion templates at no credit cost.
	mux.HandleFunc("POST /api/video/analyze", httpx.UserRateLimit(a.RDB, "video_analyze", 20, time.Minute, a.AnalyzeVideo))
	mux.HandleFunc("POST /api/video/shot-frames", httpx.UserRateLimit(a.RDB, "video_shot_frames", 20, time.Minute, a.ExtractShotFrames))
	mux.HandleFunc("POST /api/video/trim", httpx.UserRateLimit(a.RDB, "video_trim", 20, time.Minute, a.TrimVideo))
	mux.HandleFunc("POST /api/video/measure-curve", httpx.UserRateLimit(a.RDB, "video_curve", 30, time.Minute, a.MeasureVideoCurve))
	mux.HandleFunc("GET /api/motion-templates", a.ListMotionTemplates)
	mux.HandleFunc("GET /api/motion-templates/{id}", a.GetMotionTemplate)
	mux.HandleFunc("GET /api/motion-rules", a.GetMotionRules)
	mux.HandleFunc("POST /api/review", a.readReview)
	mux.HandleFunc("POST /api/viral-share", a.readViralShare)
	mux.HandleFunc("GET "+viralMediaPath, a.viralShareMedia)
	mux.HandleFunc("GET /api/flow-runs/{id}/video-share", a.manageViralShare)
	mux.HandleFunc("POST /api/flow-runs/{id}/video-share", a.manageViralShare)
	mux.HandleFunc("DELETE /api/flow-runs/{id}/video-share", a.manageViralShare)
	mux.HandleFunc("GET /api/projects/{projectId}/review-links", a.reviewLinks)
	mux.HandleFunc("POST /api/projects/{projectId}/review-links", a.reviewLinks)
	mux.HandleFunc("DELETE /api/projects/{projectId}/review-links/{id}", a.reviewLinks)

	// Auth
	mux.HandleFunc("POST /api/auth/register", a.Register)
	mux.HandleFunc("GET /api/auth/config", a.AuthConfig)
	mux.HandleFunc("POST /api/auth/login", a.Login)
	mux.HandleFunc("POST /api/auth/mail-code", a.MailCode)
	mux.HandleFunc("POST /api/auth/reset-password", a.FinishMail)
	mux.HandleFunc("POST /api/auth/change-email", a.FinishMail)
	mux.HandleFunc("GET /api/auth/me", a.Me)
	mux.HandleFunc("PUT /api/auth/me", a.UpdateProfile)
	mux.HandleFunc("POST /api/auth/logout", a.Logout)

	mux.HandleFunc("PUT /api/me/creation-defaults", a.saveCreationDefaults(false))
	mux.HandleFunc("PUT /api/admin/creation-defaults", a.auditChange("修改平台默认值", a.saveCreationDefaults(true)))
	// Node Catalog & Admin
	mux.HandleFunc("GET /api/node-catalog", a.GetNodeCatalog)
	mux.HandleFunc("GET /api/admin/node-definitions", a.ListAdminNodeDefinitions)
	mux.HandleFunc("PUT /api/admin/node-definitions/{type}", a.auditChange("保存节点定义", a.SaveAdminNodeDefinition))
	mux.HandleFunc("DELETE /api/admin/node-definitions/{type}", a.auditChange("删除节点定义", a.DeleteAdminNodeDefinition))

	// Providers & AI compute engine
	mux.HandleFunc("GET /api/providers", a.ListProviders)
	for _, method := range []string{"GET", "PUT", "DELETE"} {
		mux.HandleFunc(method+" /api/admin/engine-key", a.PlatformEngineKey)
	}
	mux.HandleFunc("GET /api/me/provider-credentials", a.ListMyCredentials)
	mux.HandleFunc("POST /api/me/provider-credentials", a.StoreMyCredential)
	mux.HandleFunc("DELETE /api/me/provider-credentials/{id}", a.DeleteMyCredential)
	mux.HandleFunc("GET /api/rust-ai/status", a.RustAIStatus)
	mux.HandleFunc("GET /api/rust-ai/models", a.RustAIModels)
	mux.HandleFunc("GET /api/engine/status", a.RustAIStatus)
	mux.HandleFunc("GET /api/engine/models", a.RustAIModels)

	// Projects
	mux.HandleFunc("GET /api/team", a.Team)
	mux.HandleFunc("POST /api/team", a.ChangeTeam)
	mux.HandleFunc("GET /api/workspaces", a.ListWorkspaces)
	mux.HandleFunc("POST /api/workspaces", a.CreateWorkspace)
	mux.HandleFunc("PUT /api/workspaces/{id}", a.UpdateWorkspace)
	mux.HandleFunc("GET /api/projects", a.ListProjects)
	mux.HandleFunc("GET /api/community", a.communityList)
	mux.HandleFunc("POST /api/community", a.communityPublish(false))
	mux.HandleFunc("DELETE /api/community/{id}", a.communityRemove(false))
	mux.HandleFunc("DELETE /api/community/{id}/snapshot", a.communityRevoke)
	mux.HandleFunc("PUT /api/community/{id}/save", a.communitySave)
	mux.HandleFunc("POST /api/community/{id}/remix", a.communityRemix)
	mux.HandleFunc("GET /api/project-folders", a.ProjectFolders)
	mux.HandleFunc("POST /api/project-folders", a.ProjectFolders)
	mux.HandleFunc("PUT /api/project-folders/{id}", a.ProjectFolders)
	mux.HandleFunc("DELETE /api/project-folders/{id}", a.ProjectFolders)
	mux.HandleFunc("PUT /api/projects/{id}/folder", a.MoveProject)
	mux.HandleFunc("POST /api/projects", a.CreateProject)
	mux.HandleFunc("GET /api/projects/{id}", a.GetProject)
	mux.HandleFunc("PUT /api/projects/{id}", a.UpdateProject)
	mux.HandleFunc("DELETE /api/projects/{id}", a.DeleteProject)
	mux.HandleFunc("POST /api/projects/{id}/duplicate", a.DuplicateProject)
	mux.HandleFunc("POST /api/projects/{id}/restore", a.RestoreProject)

	// Canvas
	mux.HandleFunc("GET /api/projects/{projectId}/canvas", a.GetCanvas)
	mux.HandleFunc("POST /api/projects/{projectId}/canvas/save", a.SaveCanvas)
	mux.HandleFunc("GET /api/projects/{projectId}/canvases", a.ListCanvases)
	mux.HandleFunc("POST /api/projects/{projectId}/canvases", a.CreateCanvas)
	mux.HandleFunc("POST /api/canvas/{id}/export/png", a.ExportCanvasPNG)
	mux.HandleFunc("GET /api/canvas/{id}/versions", a.ListCanvasVersions)
	mux.HandleFunc("GET /api/canvas/{id}/versions/{versionId}", a.GetCanvasVersion)
	mux.HandleFunc("POST /api/canvas/{id}/versions", a.CreateCanvasVersion)
	mux.HandleFunc("POST /api/canvas/{id}/versions/{versionId}/restore", a.RestoreCanvasVersion)

	// Assets
	mux.HandleFunc("POST /api/assets/upload", a.UploadAsset)
	mux.HandleFunc("POST /api/assets/availability", a.AssetAvailability)
	mux.HandleFunc("GET /api/projects/{projectId}/assets", a.ListProjectAssets)
	mux.HandleFunc("DELETE /api/assets/{id}", a.DeleteAsset)
	// Account-wide assets shared across projects and apps.
	mux.HandleFunc("GET /api/assets", a.ListLibrary)
	mux.HandleFunc("GET /api/assets/groups", a.ListAssetGroups)
	mux.HandleFunc("PUT /api/assets/{id}", a.UpdateLibraryAsset)
	mux.HandleFunc("POST /api/assets/favorite", a.FavoriteAssetByURL)

	// AG-UI 1.0 Streaming Creative Agent
	mux.HandleFunc("POST /api/agent/stream", httpx.AIRateLimit(a.Cfg, a.RDB, a.AgentStream))
	const nodePath = "/api/projects/{projectId}/node-jobs/{job}"
	mux.HandleFunc("POST "+nodePath, httpx.AIRateLimit(a.Cfg, a.RDB, a.nodeJob))
	mux.HandleFunc("GET "+nodePath, a.nodeJob)
	mux.HandleFunc("DELETE "+nodePath, a.nodeJob)
	mux.HandleFunc("POST /api/agent/tool/execute", httpx.AIRateLimit(a.Cfg, a.RDB, a.AgentExecuteTool))
	mux.HandleFunc("POST /api/agent/vision/text", httpx.AIRateLimit(a.Cfg, a.RDB, a.AgentDetectText))

	// Talent files live under /storage/private/talents/{id}/ and use signed URLs. Disable real people when consent expires.
	mux.HandleFunc("POST /api/storage/sign", a.SignPrivateURLs)
	mux.HandleFunc("GET /api/talents", a.ListTalents)
	mux.HandleFunc("POST /api/talents", a.CreateTalent)
	mux.HandleFunc("GET /api/talents/{id}", a.GetTalent)
	mux.HandleFunc("PUT /api/talents/{id}", a.UpdateTalent)
	mux.HandleFunc("DELETE /api/talents/{id}", a.DeleteTalent)
	mux.HandleFunc("POST /api/talents/{id}/assets", a.UploadTalentAsset)
	mux.HandleFunc("POST /api/talents/{id}/assets/attach", a.AttachTalentAsset)
	mux.HandleFunc("PUT /api/talents/{id}/assets/{aid}", a.UpdateTalentAsset)
	mux.HandleFunc("DELETE /api/talents/{id}/assets/{aid}", a.DeleteTalentAsset)
	mux.HandleFunc("POST /api/talents/{id}/generate", httpx.AIRateLimit(a.Cfg, a.RDB, a.GenerateTalent))

	// Server-side app and talent generation continues after the tab closes.
	mux.HandleFunc("GET /api/episode-voices", a.episodeVoices)
	mux.HandleFunc("POST /api/episode-voices/preview", httpx.UserRateLimit(a.RDB, "episode_voice", 36, time.Minute, a.previewVoice))
	mux.HandleFunc("POST /api/episode-voices/design", httpx.UserRateLimit(a.RDB, "episode_voice_design", 12, time.Minute, a.designVoice))
	mux.HandleFunc("POST /api/episode-voices/clone", httpx.UserRateLimit(a.RDB, "episode_voice_clone", 12, time.Minute, a.cloneVoice))
	mux.HandleFunc("GET /api/flow-runs", a.ListFlowRuns)
	mux.HandleFunc("POST /api/flow-runs", a.CreateFlowRun)
	mux.HandleFunc("GET /api/flow-runs/{id}", a.GetFlowRun)
	mux.HandleFunc("GET /api/flow-runs/{id}/viral-preview", a.viralPreview)
	mux.HandleFunc("POST /api/flow-runs/{id}/viral-review", httpx.UserRateLimit(a.RDB, "viral_review", 6, time.Minute, a.ReviewViralVideo))
	mux.HandleFunc("POST /api/flow-runs/{id}/cancel", a.CancelFlowRun)
	mux.HandleFunc("POST /api/flow-runs/{id}/resume", httpx.AIRateLimit(a.Cfg, a.RDB, a.ResumeFlowRun))
	mux.HandleFunc("POST /api/flow-runs/{id}/items/{idx}/rerun-estimate", httpx.UserRateLimit(a.RDB, "rerun_estimate", 60, time.Minute, a.EstimateFlowRerun))
	mux.HandleFunc("POST /api/flow-runs/{id}/items/{idx}/rerun", httpx.AIRateLimit(a.Cfg, a.RDB, a.RerunFlowItem))
	mux.HandleFunc("POST /api/flow-runs/{id}/items/{idx}/review", a.ReviewFlowItem)
	mux.HandleFunc("GET /api/flow-runs/{id}/download", a.DownloadFlowRun)

	// Import product and short-video links using SuanXi data sources and SSRF-safe downloads.
	mux.HandleFunc("POST /api/import/link", httpx.UserRateLimit(a.RDB, "link_import", 20, time.Minute, a.ImportLink))
	mux.HandleFunc("POST /api/import/video-link", httpx.UserRateLimit(a.RDB, "video_link_import", 15, time.Minute, a.ImportVideoLink))
	mux.HandleFunc("POST /api/import/images", httpx.UserRateLimit(a.RDB, "link_import", 20, time.Minute, a.ImportImages))
	mux.HandleFunc("POST /api/import/urls", httpx.UserRateLimit(a.RDB, "url_import", 10, time.Minute, a.ImportURLs))

	// Direct AI endpoints (rate-limited)
	mux.HandleFunc("POST /api/ai/chat", httpx.AIRateLimit(a.Cfg, a.RDB, a.AIChat))
	mux.HandleFunc("POST /api/ai/generate-image", httpx.AIRateLimit(a.Cfg, a.RDB, a.AIGenerateImage))
	mux.HandleFunc("POST /api/ai/edit-image", httpx.AIRateLimit(a.Cfg, a.RDB, a.AIEditImage))
	mux.HandleFunc("POST /api/ai/design-plan", httpx.AIRateLimit(a.Cfg, a.RDB, a.AIDesignPlan))
	mux.HandleFunc("GET /api/ai/runs", a.ListAIRuns)
	mux.HandleFunc("GET /api/ai/runs/{id}", a.GetAIRun)

	// Workflows & DAG Runs
	mux.HandleFunc("GET /api/projects/{projectId}/workflow", a.GetProjectWorkflow)
	mux.HandleFunc("POST /api/projects/{projectId}/workflow/save", a.SaveProjectWorkflow)
	mux.HandleFunc("POST /api/workflows/{id}/app", a.UpdateWorkflowApp)
	mux.HandleFunc("GET /api/workflows/{id}/versions", a.ListWorkflowVersions)
	mux.HandleFunc("POST /api/workflows/{id}/versions", a.CreateWorkflowVersion)
	mux.HandleFunc("POST /api/workflows/{id}/versions/{vid}/restore", a.RestoreWorkflowVersion)
	mux.HandleFunc("POST /api/workflow/{id}/run", a.RunWorkflow)
	mux.HandleFunc("POST /api/workflow/{id}/node/{nodeKey}/run", a.RunWorkflowNode)
	mux.HandleFunc("GET /api/workflow/runs", a.ListWorkflowRuns)
	mux.HandleFunc("GET /api/workflow/runs/{runId}", a.GetWorkflowRun)
	mux.HandleFunc("POST /api/workflow/runs/{runId}/cancel", a.CancelWorkflowRun)

	// Brand Kits
	mux.HandleFunc("GET /api/brand-kits", a.ListBrandKits)
	mux.HandleFunc("POST /api/brand-kits", a.CreateBrandKit)
	mux.HandleFunc("GET /api/brand-kits/{id}", a.GetBrandKit)
	mux.HandleFunc("PUT /api/brand-kits/{id}", a.UpdateBrandKit)
	mux.HandleFunc("DELETE /api/brand-kits/{id}", a.DeleteBrandKit)

	// Templates
	mux.HandleFunc("GET /api/templates", a.ListTemplates)
	mux.HandleFunc("GET /api/shared-apps", a.TemplateAccess)
	mux.HandleFunc("GET /api/shared-apps/{grant}", a.SharedRecipe)
	mux.HandleFunc("GET /api/templates/{id}/access", a.TemplateAccess)
	mux.HandleFunc("POST /api/templates/{id}/versions/{version}/access", a.GrantTemplate)
	mux.HandleFunc("DELETE /api/templates/{id}/access/{grant}", a.RevokeTemplate)
	mux.HandleFunc("POST /api/templates", a.CreateTemplate)
	mux.HandleFunc("GET /api/templates/{id}", a.GetTemplate)
	mux.HandleFunc("POST /api/templates/{id}/instantiate", a.InstantiateTemplate)
	mux.HandleFunc("DELETE /api/templates/{id}", a.DeleteTemplate)
	// My apps supports edits with version history and restoration.
	mux.HandleFunc("PUT /api/templates/{id}", a.UpdateTemplate)
	mux.HandleFunc("GET /api/templates/{id}/versions", a.ListTemplateVersions)
	mux.HandleFunc("POST /api/templates/{id}/versions/{version}/restore", a.RestoreTemplateVersion)

	// Public API keys, webhook signing keys, app specifications and /api/v1.
	mux.HandleFunc("GET /api/me/api-keys", a.ListAPIKeys)
	mux.HandleFunc("POST /api/me/api-keys", a.CreateAPIKey)
	mux.HandleFunc("DELETE /api/me/api-keys/{id}", a.RevokeAPIKey)
	mux.HandleFunc("GET /api/me/webhook-secret", a.GetWebhookSecret)
	mux.HandleFunc("POST /api/me/webhook-secret/rotate", a.RotateWebhookSecret)

	// Persistent MCP grants and one-year per-assistant tokens with separate atm_dev_ and atm_prod_ prefixes.
	mux.HandleFunc("GET /api/mcp/state", a.GetMCPState)
	mux.HandleFunc("POST /api/mcp/grants", a.CreateMCPGrant)
	mux.HandleFunc("DELETE /api/mcp/grants/current", a.RevokeMCPGrant)
	mux.HandleFunc("POST /api/mcp/agents", a.CreateMCPAgent)
	mux.HandleFunc("DELETE /api/mcp/agents/{id}", a.RevokeMCPAgent)
	mux.HandleFunc("POST /api/mcp/agents/{id}/rotate", a.RotateMCPAgent)
	mux.HandleFunc("POST /api/mcp/resolve", a.ResolveMCPAgent)
	mux.HandleFunc("GET /api/apps/{appId}/spec", a.GetAppSpec)
	mux.HandleFunc("PUT /api/apps/{appId}/spec", a.PutAppSpec)
	mux.HandleFunc("DELETE /api/apps/{appId}/spec", a.DeleteAppSpec)
	mux.HandleFunc("GET /api/v1/apps", a.apiAuth(a.V1ListApps))
	mux.HandleFunc("POST /api/v1/apps/{appId}/runs", a.apiAuth(httpx.UserRateLimit(a.RDB, "api_v1_runs", 120, time.Hour, httpx.AIRateLimit(a.Cfg, a.RDB, a.V1CreateRun))))
	mux.HandleFunc("GET /api/v1/runs/{id}", a.apiAuth(a.V1GetRun))

	// Personal prompts with search, tags and usage counts.
	mux.HandleFunc("GET /api/prompts/system", a.SystemPrompts)
	mux.HandleFunc("GET /api/prompts/system/{source}", a.SystemPrompts)
	mux.HandleFunc("GET /api/prompts", a.ListPrompts)
	mux.HandleFunc("POST /api/prompts", a.CreatePrompt)
	mux.HandleFunc("PUT /api/prompts/{id}", a.UpdatePrompt)
	mux.HandleFunc("DELETE /api/prompts/{id}", a.DeletePrompt)
	mux.HandleFunc("POST /api/prompts/{id}/use", a.UsePrompt)

	// Skills maintained by administrators or individual users.
	mux.HandleFunc("GET /api/skills", a.ListSkills)
	mux.HandleFunc("POST /api/skills", a.CreateSkill)
	mux.HandleFunc("POST /api/skills/import", a.ImportSkill)
	mux.HandleFunc("GET /api/skills/{id}", a.GetSkill)
	mux.HandleFunc("PUT /api/skills/{id}", a.UpdateSkill)
	mux.HandleFunc("DELETE /api/skills/{id}", a.DeleteSkill)
	mux.HandleFunc("POST /api/skills/{id}/fork", a.ForkSkill)
	mux.HandleFunc("PUT /api/skills/{id}/preference", a.UpdateSkillPreference)
	mux.HandleFunc("GET /api/skills/{id}/export", a.ExportSkill)
	mux.HandleFunc("GET /api/admin/skills", a.ListAdminSkills)
	mux.HandleFunc("POST /api/admin/skills", a.auditChange("新建系统 Skill", a.CreateAdminSkill))
	mux.HandleFunc("PUT /api/admin/skills/{id}", a.auditChange("更新系统 Skill", a.UpdateAdminSkill))
	mux.HandleFunc("DELETE /api/admin/skills/{id}", a.auditChange("删除系统 Skill", a.DeleteAdminSkill))

	// Billing
	mux.HandleFunc("GET /api/me/app-pins", a.AppPins)
	mux.HandleFunc("PUT /api/me/app-pins", a.AppPins)
	mux.HandleFunc("GET /api/me/credits", a.GetMyCredits)
	mux.HandleFunc("GET /api/me/topups", a.listTopups(false))
	mux.HandleFunc("POST /api/me/topups", a.requestTopup)
	mux.HandleFunc("DELETE /api/me/topups/{id}", a.closeTopup(false))
	mux.HandleFunc("GET /api/me/usage", a.GetMyUsage)
	mux.HandleFunc("GET /api/me/transactions", a.GetMyTransactions)
	mux.HandleFunc("GET /api/billing/plans", a.ListBillingPlans)
	mux.HandleFunc("POST /api/billing/checkout", a.BillingCheckout)
	mux.HandleFunc("POST /api/billing/webhook", a.BillingWebhook)
	// Credit ledger for reservations, settlements, refunds and admin grants.
	mux.HandleFunc("GET /api/me/credit-ledger", a.GetMyCreditLedger)
	mux.HandleFunc("POST /api/admin/credits/grant", a.auditChange("管理员发放积分", a.AdminGrantCredits))

	// Internal worker callbacks
	mux.HandleFunc("POST /api/internal/workflow/node-done", a.InternalNodeDone)
	mux.HandleFunc("POST /api/internal/workflow/node-progress", a.InternalNodeProgress)
	mux.HandleFunc("POST /api/internal/storage/upload-b64", a.InternalUploadB64)
	mux.HandleFunc("POST /api/internal/metrics/provider-call", a.InternalProviderCall)

	// WebSocket also reachable on HTTP server path `/ws` in addition to dedicated COLLAB_WS_PORT
	if a.Hub != nil {
		a.Hub.Authorize = a.authorizeRoom
	}
	mux.Handle("/ws", a.Hub)

	// Middleware chain: Recover -> Cors -> JwtAuth -> mux
	var h http.Handler = a.checkAccount(mux)
	h = httpx.JwtAuth(a.Cfg)(h)
	h = httpx.Cors(h)
	h = httpx.Recover(h)
	return h
}

func (a *App) Health(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()

	deps := map[string]bool{
		"mysql": false,
		"redis": false,
	}
	detail := map[string]any{}

	if err := a.DB.PingContext(ctx); err == nil {
		deps["mysql"] = true
	} else {
		detail["mysql"] = err.Error()
	}

	if err := a.RDB.Ping(ctx); err == nil {
		deps["redis"] = true
	} else {
		detail["redis"] = err.Error()
	}

	ok := deps["mysql"] && deps["redis"]
	status := http.StatusOK
	if !ok {
		status = http.StatusServiceUnavailable
	}
	httpx.WriteJSON(w, status, map[string]any{
		"ok":      ok,
		"ts":      time.Now().Unix(),
		"version": a.Cfg.AppVersion,
		"runtime": "go",
		"engine":  a.Cfg.EngineDisplayName,
		"deps":    deps,
		"detail":  detail,
	})
}

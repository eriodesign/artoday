package main

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"creator-backend/internal/agent"
	"creator-backend/internal/billing"
	"creator-backend/internal/config"
	"creator-backend/internal/db"
	"creator-backend/internal/flowrun"
	"creator-backend/internal/gateway"
	"creator-backend/internal/handlers"
	"creator-backend/internal/pubid"
	"creator-backend/internal/redisx"
	"creator-backend/internal/rustai"
	"creator-backend/internal/storage"
	"creator-backend/internal/workflow"
	"creator-backend/internal/ws"
)

func main() {
	cfg := config.Load()
	if strings.TrimSpace(cfg.AppKey) == "" {
		log.Fatal("[creator-go] APP_KEY is required")
	}
	if err := validateSlot(cfg); err != nil {
		log.Fatal(err)
	}
	pubid.SetKey(cfg.AppKey) // Public IDs conceal sequential keys. Rotating APP_KEY changes all public IDs.
	log.Printf("[creator-go] starting %s (%s) — HTTP :%d, WS :%d",
		cfg.AppName, cfg.AppVersion, cfg.AppPort, cfg.CollabWSPort)

	sqlDB, err := db.Open(cfg)
	if err != nil {
		log.Fatalf("[creator-go] mysql connect failed: %v", err)
	}
	defer sqlDB.Close()
	if len(os.Args) == 2 && os.Args[1] == "--legacy-idle" {
		if err := legacyIdle(sqlDB); err != nil {
			log.Fatal(err)
		}
		log.Print("legacy idle")
		return
	}

	// Run idempotent SQL migrations automatically on boot
	if err := db.Migrate(context.Background(), sqlDB, cfg.MigrationsDir); err != nil {
		log.Fatalf("[creator-go] migrations error: %v", err)
	}

	resolveGatewayMode(context.Background(), cfg, sqlDB)
	if os.Getenv("CREATOR_CURRENT") == "" {
		bootstrapAdmin(context.Background(), sqlDB)
	}
	if billing.ParseMode(cfg.CreditsMode) == billing.ModeEnforce && cfg.AuthMode != "jwt" {
		log.Fatal("[creator-go] enforced credits require AUTH_MODE=jwt")
	}

	rdb := redisx.New(cfg)
	if err := rdb.Ping(context.Background()); err != nil {
		log.Printf("[creator-go] warning: redis ping failed (%v) — continuing in degraded mode", err)
	}

	rootCtx, cancelRoot := context.WithCancel(context.Background())
	defer cancelRoot()

	hub := ws.NewHub(rdb)
	hub.StartRedisBridge(rootCtx)

	store := storage.New(cfg.StorageDir, cfg.UploadMaxSize)
	store.SetSignKey(cfg.AppKey)
	storage.SetCDNHosts(strings.Split(cfg.CDNHosts, ",")...)
	if cfg.R2AccessKeyID != "" && cfg.R2PublicBase == "" {
		log.Fatal("[creator-go] R2_PUBLIC_BASE is required when R2 credentials are set")
	}
	r2Enabled := store.ConfigureR2(storage.R2Config{
		Endpoint:        cfg.R2S3Endpoint,
		Bucket:          cfg.R2Bucket,
		AccessKeyID:     cfg.R2AccessKeyID,
		SecretAccessKey: cfg.R2SecretAccessKey,
		PublicBase:      cfg.R2PublicBase,
		KeyPrefix:       cfg.R2KeyPrefix,
	})
	if r2Enabled {
		log.Printf("[creator-go] R2 asset publishing enabled -> %s/%s", strings.TrimRight(cfg.R2PublicBase, "/"), strings.Trim(cfg.R2KeyPrefix, "/"))
	}
	var gw *gateway.Gateway
	if cfg.GatewayMode == config.GatewayInproc {
		gw = startBuiltinGateway(cfg, store)
		defer gw.Close()
	} else {
		log.Printf("[creator-go] remote gateway: %s", cfg.RustAIBaseURL)
	}
	bill := billing.New(sqlDB)
	bill.Mode = billing.ParseMode(cfg.CreditsMode)
	bill.PerUSD = cfg.CreditsPerUSD
	rustClient := rustai.NewClientWithMediaLimit(cfg.RustAIBaseURL, cfg.RustAIAPIKey, cfg.AIMediaConcurrency)
	log.Printf("[creator-go] shared image/video concurrency: %d", rustClient.MediaConcurrency())
	rustClient.DisplayName = cfg.EngineDisplayName
	rustClient.SyncImages = !cfg.RustAIImageAsync
	rustClient.ImagePrimary = cfg.RustAIImagePrimary
	rustClient.ImageFallback = cfg.RustAIImageFallback
	rustClient.MediaJobWait = time.Duration(min(110, max(5, cfg.RustAIJobWaitMinutes))) * time.Minute
	if gw != nil {
		rustClient.HTTP.Transport = gateway.Transport(gw)
	}
	exec := workflow.NewExecutor(cfg, sqlDB, rdb, hub, store, bill, rustClient)
	switch {
	case !bill.Enforcing():
		// Credits off or tracked: calls are not gated on a hold.
	case gw == nil:
		if err := bill.InstallGateway(rustClient.HTTP, rustClient.BaseURL); err != nil {
			log.Fatalf("gateway billing: %v", err)
		}
	case bill.Enforcing():
		if err := bill.InstallHoldCheck(rustClient.HTTP, rustClient.BaseURL); err != nil {
			log.Fatalf("gateway billing: %v", err)
		}
	}
	agentEngine := agent.NewEngine(cfg, sqlDB, store, rustClient, exec)
	agentEngine.Credits = bill // Reserve credits before each tool call, settle actual usage and release the remainder.
	flows := flowrun.NewService(sqlDB, agentEngine, store)
	host, _ := os.Hostname()
	flows.Instance = fmt.Sprintf("%s:%d", host, cfg.AppPort)
	peerPort, _ := strconv.Atoi(os.Getenv("CREATOR_PEER_PORT"))
	if peerPort > 0 {
		flows.Peer = fmt.Sprintf("%s:%d", host, peerPort)
		hub.BridgeSlots(rootCtx, flows.Instance, flows.Peer)
	}
	flows.Credits = bill // Reserve once per server run, settle each step and refund the balance on completion.

	app := &handlers.App{
		Cfg:      cfg,
		DB:       sqlDB,
		RDB:      rdb,
		Hub:      hub,
		Storage:  store,
		Billing:  bill,
		RustAI:   rustClient,
		Executor: exec,
		Agent:    agentEngine,
		Flows:    flows,
	}
	flows.AfterItem = app.TalentAfterItem       // Save new talent to the library and record its use in other apps.
	flows.OnRunFinished = app.DeliverRunWebhook // Deliver the Open API callback when a run finishes.
	flows.Start(rootCtx)                        // Register callbacks before recovering interrupted runs.
	maintenanceCtx, stopMaintenance := context.WithCancel(rootCtx)
	defer stopMaintenance()
	maintenanceDone := make(chan struct{})
	go func() {
		defer close(maintenanceDone)
		maintenance(maintenanceCtx, os.Getenv("CREATOR_CURRENT"), cfg.StorageDir,
			app.WorkService().Sync, app.SweepTalentConsent, app.SweepCanvasJobs,
			func(ctx context.Context) { bill.RunSweeper(ctx, 10*time.Minute) },
			func(ctx context.Context) {
				if gw != nil || !bill.Enforcing() {
					return // receipts exist only for enforced calls to a remote gateway
				}
				bill.RunReconciliation(ctx, rustClient.HTTP, rustClient.BaseURL, func(ctx context.Context) string { return exec.ResolveRustAIKey(ctx, 0) })
			},
		)
	}()
	handler := app.Handler()
	var owner *http.Server
	queueDone := make(chan struct{})
	if peerPort > 0 {
		handler, owner = startSlot(app, handler, peerPort)
		go func() { defer close(queueDone); flows.RetryQueue(maintenanceCtx) }()
	}
	log.Printf("[creator-go] credits ledger: mode=%s, %g credits per USD", bill.Mode, bill.CreditsPerUSD())
	if os.Getenv("CREATOR_CURRENT") == "" {
		for _, line := range setupSummaryLines(cfg, gw, r2Enabled, flowrun.MiniMaxAvailable(), flowrun.VoicesAvailable()) {
			log.Printf("[creator-go] %s", line)
		}
	}

	httpServer := &http.Server{
		Addr:              fmt.Sprintf("%s:%d", cfg.BindHost, cfg.AppPort),
		Handler:           handler,
		ReadHeaderTimeout: 15 * time.Second,
	}

	var wsServer *http.Server
	if cfg.CollabWSPort > 0 && cfg.CollabWSPort != cfg.AppPort {
		wsMux := http.NewServeMux()
		wsMux.Handle("/", hub)
		wsServer = &http.Server{
			Addr:              fmt.Sprintf("%s:%d", cfg.BindHost, cfg.CollabWSPort),
			Handler:           wsMux,
			ReadHeaderTimeout: 15 * time.Second,
		}
		go func() {
			log.Printf("[creator-go] collab WebSocket listening on :%d", cfg.CollabWSPort)
			if err := wsServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
				log.Printf("[creator-go] ws server error: %v", err)
			}
		}()
	}

	go func() {
		log.Printf("[creator-go] HTTP API listening on :%d", cfg.AppPort)
		if err := httpServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("[creator-go] http server error: %v", err)
		}
	}()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	sig := <-sigCh
	log.Printf("[creator-go] received %s, shutting down...", sig)
	if owner != nil && sig == syscall.SIGTERM {
		// Nginx now targets the new slot. First wait for handlers still
		// admitting jobs, then detached work, then owner-only requests.
		stopMaintenance()
		<-queueDone
		<-maintenanceDone
		ctx := context.Background()
		if wsServer != nil {
			_ = wsServer.Shutdown(ctx)
		}
		_ = httpServer.Shutdown(ctx)
		log.Print("[creator-go] public requests drained, finishing accepted jobs")
		app.WaitJobs()
		exec.WaitJobs()
		flows.Drain()
		_ = owner.Shutdown(ctx)
		flows.WaitHooks()
		log.Print("[creator-go] slot drained")
		return
	}
	flows.ShutdownWait(8 * time.Second) // Wait for active runs to persist results and release their credit holds.
	cancelRoot()

	shutCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = httpServer.Shutdown(shutCtx)
	if wsServer != nil {
		_ = wsServer.Shutdown(shutCtx)
	}
	log.Printf("[creator-go] shutdown complete")
}

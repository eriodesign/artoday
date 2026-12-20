// Seed missing media tools. Only explicitly configured limits are applied.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"time"

	"creator-backend/internal/config"
	"creator-backend/internal/db"
	"creator-backend/internal/mediatools"
	"creator-backend/internal/rustai"
	"creator-backend/internal/workflow"
)

// The catalog may expose provider-specific codes or just the canonical ID.
// Keep initial settings portable and resolve the actual provider when quoting.
func initialRoutes() []mediatools.Route { return mediatools.Defaults() }

func run(apply bool) error {
	cfg := config.Load()
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	conn, err := db.Open(cfg)
	if err != nil {
		return err
	}
	defer conn.Close()
	api := rustai.NewClient(cfg.RustAIBaseURL, "")
	key := workflow.NewExecutor(cfg, conn, nil, nil, nil, nil, api).ResolveRustAIKey(ctx, 0)
	if key == "" {
		if apply || cfg.RustAICatalogKey == "" {
			return errors.New("configure the generation platform key in BM before applying media routes")
		}
		fmt.Println("preview only: read-only catalog prices may differ from generation prices")
		key = cfg.RustAICatalogKey
	}
	models, err := api.ListModels(ctx, key, true)
	if err != nil {
		return err
	}
	models, err = mediatools.Allowed(ctx, conn, models)
	if err != nil {
		return err
	}
	if len(models) == 0 {
		return errors.New("the authorized account catalog is empty")
	}
	rows, err := mediatools.Read(ctx, conn)
	if err != nil {
		return err
	}
	proposed := initialRoutes()
	var pending []mediatools.Route
	for i, r := range rows {
		if !r.Configured {
			r = proposed[i]
		}
		if !r.Enabled {
			fmt.Println(r.ID, "disabled")
			continue
		}
		if err = r.Check(models); err != nil {
			return fmt.Errorf("%s: %w", r.ID, err)
		}
		p, err := r.DefaultPlan(models)
		if err != nil {
			return fmt.Errorf("%s (limit=$%.6f): %w", r.ID, r.Limit, err)
		}
		if !r.Configured {
			if r.Fallback != "" && len(p.Candidates) != 2 {
				return fmt.Errorf("%s: a requested route is unavailable", r.ID)
			}
			pending = append(pending, r)
		}
		fmt.Printf("%s selected=%s available=%d quote=%.6f limit=%.6f\n", r.ID, p.Candidates[0].Code, len(p.Candidates), p.USD, r.Limit)
	}
	fmt.Printf("missing=%d apply=%v\n", len(pending), apply)
	if !apply || len(pending) == 0 {
		return nil
	}
	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var actor int64
	if err = tx.QueryRowContext(ctx, "SELECT user_id FROM ai_bm_account WHERE singleton=1").Scan(&actor); err != nil {
		return err
	}
	for _, r := range pending {
		raw, err := json.Marshal(r)
		if err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, "INSERT INTO ai_media_routes(operation,config_json) VALUES(?,?)", r.ID, raw); err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, "INSERT INTO ai_bm_operations(actor_id,action,target,detail) VALUES(?,?,?,?)", actor, "部署初始化媒体工具", r.ID, "media-init · "+r.Primary+" / "+r.Fallback); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func main() {
	apply := flag.Bool("apply", false, "commit verified changes in one transaction")
	flag.Parse()
	if err := run(*apply); err != nil {
		log.Fatal(err)
	}
}

package main

import (
	"context"
	"log"

	"creator-backend/internal/config"
	"creator-backend/internal/db"
)

func main() {
	cfg := config.Load()
	sqlDB, err := db.Open(cfg)
	if err != nil {
		log.Fatalf("mysql open failed: %v", err)
	}
	defer sqlDB.Close()

	if err := db.Migrate(context.Background(), sqlDB, cfg.MigrationsDir); err != nil {
		log.Fatalf("migration failed: %v", err)
	}
	log.Printf("migrations complete")
}

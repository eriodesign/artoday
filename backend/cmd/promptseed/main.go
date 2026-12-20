// Import the library snapshot from scripts/sync-promptseed.py on stdin.
// No users, credentials, favorites or personal prompt rows are transferred.
package main

import (
	"context"
	"creator-backend/internal/promptlang"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"os"
	"regexp"
	"time"

	"creator-backend/internal/config"
	"creator-backend/internal/db"
)

type record struct {
	ID           string
	Title        string
	Translations promptlang.Versions `json:"translations,omitempty"`
	Zh           string              `json:"zh_text"`
	En           string              `json:"en_text"`
	Category     string
	Tags         []string
	Media        []struct {
		URL     string `json:"url"`
		Preview string `json:"preview"`
	}
	Analysis *string
	Created  int64 `json:"created_at"`
	Updated  int64 `json:"updated_at"`
}

func run() error {
	raw, err := io.ReadAll(io.LimitReader(os.Stdin, 64<<20))
	if err != nil {
		return err
	}
	var rows []record
	if err = json.Unmarshal(raw, &rows); err != nil {
		return err
	}
	if len(rows) == 0 {
		return fmt.Errorf("empty snapshot")
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	conn, err := db.Open(config.Load())
	if err != nil {
		return err
	}
	defer conn.Close()
	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	seen := map[string]bool{}
	uuid := regexp.MustCompile("^[a-f0-9-]{36}$")
	var covers, files int
	for _, r := range rows {
		if !uuid.MatchString(r.ID) || seen[r.ID] || r.Title == "" || !r.Translations.Valid() || r.Translations.First(r.Zh, r.En) == "" {
			return fmt.Errorf("invalid record %q", r.ID)
		}
		seen[r.ID] = true
		if len(r.Media) > 0 {
			covers++
		}
		files += len(r.Media)
		translations, _ := json.Marshal(r.Translations)
		tags, _ := json.Marshal(r.Tags)
		media, _ := json.Marshal(r.Media)
		_, err = tx.ExecContext(ctx, `INSERT INTO ai_system_prompts(source_id,title,zh_text,en_text,category,tags,media,analysis,created_at,updated_at,translations) VALUES(?,?,?,?,?,?,?,?,?,?,?)
   ON DUPLICATE KEY UPDATE translations=COALESCE(VALUES(translations),translations),title=VALUES(title),zh_text=VALUES(zh_text),en_text=VALUES(en_text),category=VALUES(category),tags=VALUES(tags),media=VALUES(media),analysis=VALUES(analysis),created_at=VALUES(created_at),updated_at=VALUES(updated_at)`, r.ID, r.Title, r.Zh, r.En, r.Category, string(tags), string(media), r.Analysis, r.Created, r.Updated, nullableTranslations(translations))
		if err != nil {
			return err
		}
	}
	var total, bilingual, images int
	if err = tx.QueryRowContext(ctx, "SELECT COUNT(*), SUM(zh_text<>'' AND en_text<>''), SUM(JSON_LENGTH(media)) FROM ai_system_prompts").Scan(&total, &bilingual, &images); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	fmt.Printf("upserted=%d covers=%d files=%d total=%d bilingual=%d images=%d\n", len(rows), covers, files, total, bilingual, images)
	return nil
}

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

func nullableTranslations(raw []byte) any {
	if string(raw) == "null" {
		return nil
	}
	return string(raw)
}

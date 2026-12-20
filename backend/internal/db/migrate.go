package db

import (
	"context"
	"database/sql"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// Migrate runs all unapplied *.sql files in migrationsDir in alphabetical order.
// Compatible with the existing PHP `ai_migrations` tracking table.
func Migrate(ctx context.Context, conn *sql.DB, migrationsDir string) error {
	_, err := conn.ExecContext(ctx, `
		CREATE TABLE IF NOT EXISTS ai_migrations (
			id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
			filename VARCHAR(255) NOT NULL,
			applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
			PRIMARY KEY (id),
			UNIQUE KEY uniq_filename (filename)
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
	`)
	if err != nil {
		return fmt.Errorf("ensure ai_migrations: %w", err)
	}

	applied := map[string]bool{}
	rows, err := conn.QueryContext(ctx, `SELECT filename FROM ai_migrations`)
	if err != nil {
		return fmt.Errorf("query ai_migrations: %w", err)
	}
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err == nil {
			applied[name] = true
		}
	}
	_ = rows.Close()

	entries, err := os.ReadDir(migrationsDir)
	if err != nil {
		return fmt.Errorf("read migrations dir %s: %w", migrationsDir, err)
	}
	var files []string
	for _, e := range entries {
		if !e.IsDir() && strings.HasSuffix(e.Name(), ".sql") {
			files = append(files, e.Name())
		}
	}
	sort.Strings(files)

	for _, name := range files {
		if applied[name] {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(migrationsDir, name))
		if err != nil {
			return fmt.Errorf("read migration %s: %w", name, err)
		}
		stmts := splitSQLStatements(string(raw))
		for _, stmt := range stmts {
			if _, err := conn.ExecContext(ctx, stmt); err != nil {
				// Tolerate idempotent DDL errors if DB already has schema from earlier runs
				msg := err.Error()
				if strings.Contains(msg, "Duplicate column") ||
					strings.Contains(msg, "Duplicate key name") ||
					strings.Contains(msg, "already exists") {
					log.Printf("[migrate] %s: ignoring idempotent DDL warning: %v", name, err)
					continue
				}
				return fmt.Errorf("migration %s failed on statement: %w", name, err)
			}
		}
		if _, err := conn.ExecContext(ctx, `INSERT IGNORE INTO ai_migrations (filename) VALUES (?)`, name); err != nil {
			return fmt.Errorf("record migration %s: %w", name, err)
		}
		log.Printf("[migrate] applied %s", name)
	}
	return nil
}

// splitSQLStatements splits a multi-statement SQL file on `;`, respecting
// quotes, backticks, line comments (-- and #), and block comments (/* ... */).
func splitSQLStatements(sqlText string) []string {
	var out []string
	var cur strings.Builder
	n := len(sqlText)
	inSingle := false
	inDouble := false
	inBacktick := false
	inLineComment := false
	inBlockComment := false

	for i := 0; i < n; i++ {
		c := sqlText[i]
		next := byte(0)
		if i+1 < n {
			next = sqlText[i+1]
		}

		if inLineComment {
			if c == '\n' {
				inLineComment = false
				cur.WriteByte('\n')
			}
			continue
		}
		if inBlockComment {
			if c == '*' && next == '/' {
				inBlockComment = false
				i++
			}
			continue
		}

		if !inSingle && !inDouble && !inBacktick {
			if c == '-' && next == '-' && (i+2 >= n || sqlText[i+2] == ' ' || sqlText[i+2] == '\t' || sqlText[i+2] == '\r' || sqlText[i+2] == '\n') {
				inLineComment = true
				i++
				continue
			}
			if c == '#' {
				inLineComment = true
				continue
			}
			if c == '/' && next == '*' {
				inBlockComment = true
				i++
				continue
			}
		}

		if c == '\'' && !inDouble && !inBacktick {
			if inSingle && i > 0 && sqlText[i-1] == '\\' {
				cur.WriteByte(c)
				continue
			}
			inSingle = !inSingle
			cur.WriteByte(c)
			continue
		}
		if c == '"' && !inSingle && !inBacktick {
			if inDouble && i > 0 && sqlText[i-1] == '\\' {
				cur.WriteByte(c)
				continue
			}
			inDouble = !inDouble
			cur.WriteByte(c)
			continue
		}
		if c == '`' && !inSingle && !inDouble {
			inBacktick = !inBacktick
			cur.WriteByte(c)
			continue
		}

		if c == ';' && !inSingle && !inDouble && !inBacktick {
			s := strings.TrimSpace(cur.String())
			if s != "" {
				out = append(out, s)
			}
			cur.Reset()
			continue
		}
		cur.WriteByte(c)
	}
	if s := strings.TrimSpace(cur.String()); s != "" {
		out = append(out, s)
	}
	return out
}

package db

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	"creator-backend/internal/config"

	_ "github.com/go-sql-driver/mysql"
)

func Open(cfg *config.Config) (*sql.DB, error) {
	dsn := fmt.Sprintf(
		"%s:%s@tcp(%s:%d)/%s?charset=utf8mb4&parseTime=false&multiStatements=false&loc=Local&timeout=5s&readTimeout=30s&writeTimeout=30s",
		cfg.DBUsername,
		cfg.DBPassword,
		cfg.DBHost,
		cfg.DBPort,
		cfg.DBDatabase,
	)
	conn, err := sql.Open("mysql", dsn)
	if err != nil {
		return nil, fmt.Errorf("sql.Open: %w", err)
	}
	conn.SetMaxOpenConns(32)
	conn.SetMaxIdleConns(12)
	conn.SetConnMaxLifetime(5 * time.Minute)
	conn.SetConnMaxIdleTime(2 * time.Minute)

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := conn.PingContext(ctx); err != nil {
		_ = conn.Close()
		// Auto-create database if MySQL reports Unknown database (1049)
		if isUnknownDB(err) && cfg.DBDatabase != "" {
			if cerr := ensureDatabase(cfg); cerr == nil {
				conn2, err2 := sql.Open("mysql", dsn)
				if err2 == nil {
					conn2.SetMaxOpenConns(32)
					conn2.SetMaxIdleConns(12)
					conn2.SetConnMaxLifetime(5 * time.Minute)
					conn2.SetConnMaxIdleTime(2 * time.Minute)
					if err3 := conn2.PingContext(ctx); err3 == nil {
						return conn2, nil
					}
					_ = conn2.Close()
				}
			}
		}
		return nil, fmt.Errorf("mysql ping: %w", err)
	}
	return conn, nil
}

func isUnknownDB(err error) bool {
	if err == nil {
		return false
	}
	s := err.Error()
	return len(s) > 0 && (contains(s, "1049") || contains(s, "Unknown database"))
}

func contains(s, sub string) bool {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return true
		}
	}
	return false
}

func ensureDatabase(cfg *config.Config) error {
	rootDSN := fmt.Sprintf(
		"%s:%s@tcp(%s:%d)/?charset=utf8mb4&timeout=5s",
		cfg.DBUsername, cfg.DBPassword, cfg.DBHost, cfg.DBPort,
	)
	c, err := sql.Open("mysql", rootDSN)
	if err != nil {
		return err
	}
	defer c.Close()
	_, err = c.Exec(fmt.Sprintf("CREATE DATABASE IF NOT EXISTS `%s` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci", cfg.DBDatabase))
	return err
}

func NowSQL() string {
	return time.Now().Format("2006-01-02 15:04:05")
}

func NullStr(ns sql.NullString) any {
	if !ns.Valid {
		return nil
	}
	return ns.String
}

func NullInt64(ni sql.NullInt64) any {
	if !ni.Valid {
		return nil
	}
	return ni.Int64
}

func NullFloat64(nf sql.NullFloat64) any {
	if !nf.Valid {
		return nil
	}
	return nf.Float64
}

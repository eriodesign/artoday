package main

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"log"
	"os"
	"strings"

	"golang.org/x/crypto/bcrypt"
)

// bootstrapAdmin creates the first account of a fresh install, so a
// self-hosted server is usable without an email service for sign-up.
// ADMIN_EMAIL defaults to admin@localhost; without ADMIN_PASSWORD a random
// password is generated and printed once. The account becomes the platform
// administrator (/bm). Nothing happens once any account exists.
func bootstrapAdmin(ctx context.Context, db *sql.DB) {
	var users int
	if err := db.QueryRowContext(ctx, "SELECT COUNT(*) FROM users").Scan(&users); err != nil || users > 0 {
		return
	}
	email := strings.TrimSpace(os.Getenv("ADMIN_EMAIL"))
	if email == "" {
		email = "admin@localhost"
	}
	password := os.Getenv("ADMIN_PASSWORD")
	generated := password == ""
	if generated {
		buf := make([]byte, 12)
		if _, err := rand.Read(buf); err != nil {
			log.Printf("[creator-go] first account not created: %v", err)
			return
		}
		password = base64.RawURLEncoding.EncodeToString(buf)
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	if err != nil {
		log.Printf("[creator-go] first account not created: %v", err)
		return
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		log.Printf("[creator-go] first account not created: %v", err)
		return
	}
	defer tx.Rollback()
	res, err := tx.ExecContext(ctx, "INSERT INTO users(email,password_hash,name,credits_balance) VALUES(?,?,?,0)", email, hash, "Admin")
	if err != nil {
		log.Printf("[creator-go] first account not created: %v", err)
		return
	}
	uid, _ := res.LastInsertId()
	if _, err := tx.ExecContext(ctx, "INSERT IGNORE INTO ai_bm_account(singleton,user_id) VALUES(1,?)", uid); err != nil {
		log.Printf("[creator-go] first account not created: %v", err)
		return
	}
	if err := tx.Commit(); err != nil {
		log.Printf("[creator-go] first account not created: %v", err)
		return
	}
	if generated {
		log.Printf("[creator-go] created the first account %s with password %s — sign in and change it", email, password)
	} else {
		log.Printf("[creator-go] created the first account %s (password from ADMIN_PASSWORD)", email)
	}
}

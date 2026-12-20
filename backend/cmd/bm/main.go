// Provision the sole platform administrator without promoting an existing user.
package main

import (
	"crypto/rand"
	"encoding/base64"
	"errors"
	"flag"
	"fmt"
	"log"
	"os"
	"path/filepath"

	"creator-backend/internal/config"
	"creator-backend/internal/db"
	"golang.org/x/crypto/bcrypt"
)

func main() {
	file := flag.String("password-file", "", "new private file for the generated password (absolute path)")
	flag.Parse()
	if err := provision(*file); err != nil {
		log.Fatal(err)
	}
}

func provision(file string) error {
	cfg := config.Load()
	if cfg.AuthMode != "jwt" || len(cfg.AppKey) < 32 {
		return errors.New("bm requires JWT and an APP_KEY of at least 32 characters")
	}
	if !filepath.IsAbs(file) {
		return errors.New("pass -password-file with an absolute path outside the repository")
	}
	conn, err := db.Open(cfg)
	if err != nil {
		return err
	}
	defer conn.Close()
	tx, err := conn.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var exists bool
	if err = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM ai_bm_account)").Scan(&exists); err != nil {
		return err
	}
	if exists {
		return errors.New("bm already provisioned, credentials unchanged")
	}
	var secret [36]byte
	if _, err = rand.Read(secret[:]); err != nil {
		return err
	}
	password := base64.RawURLEncoding.EncodeToString(secret[:24])
	email := fmt.Sprintf("bm-%x@creator.invalid", secret[24:])
	hash, err := bcrypt.GenerateFromPassword([]byte(password), 12)
	if err != nil {
		return err
	}
	res, err := tx.Exec("INSERT INTO users (email,credits_balance,password_hash,name) VALUES (?,0,?,'bm')", email, string(hash))
	if err != nil {
		return err
	}
	uid, err := res.LastInsertId()
	if err != nil {
		return err
	}
	if _, err = tx.Exec("INSERT INTO ai_bm_account (singleton,user_id) VALUES(1,?)", uid); err != nil {
		return err
	}
	if err = os.MkdirAll(filepath.Dir(file), 0700); err != nil {
		return err
	}
	f, err := os.OpenFile(file, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	_, err = fmt.Fprintln(f, password)
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err == nil {
		err = closeErr
	}
	if err != nil {
		os.Remove(file)
		return err
	}
	// Keep the credential on an ambiguous commit error so the owner can recover it.
	if err = tx.Commit(); err != nil {
		return err
	}
	fmt.Println("bm provisioned. Private password file:", file)
	return nil
}

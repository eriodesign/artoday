package handlers

import "creator-backend/internal/storage"

// Test fixtures use cdn.example.com as the first-party CDN.
func init() { storage.SetCDNHosts("cdn.example.com") }

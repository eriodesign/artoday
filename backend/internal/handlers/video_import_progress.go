package handlers

import (
	"encoding/json"
	"net/http"
)

// The final NDJSON line is the usual httpx envelope, including for errors.
// Use the same authenticated POST so opening the stream cannot double-charge.
type videoImportWriter struct {
	http.ResponseWriter
	header http.Header
}

func (w videoImportWriter) Header() http.Header { return w.header }
func (w videoImportWriter) WriteHeader(int)     {} // progress already committed the HTTP response

type videoImportEvent struct {
	Completed int    `json:"completed,omitempty"`
	Stage     string `json:"stage"`
	Attempt   int    `json:"attempt,omitempty"`
	Bytes     int64  `json:"bytes,omitempty"`
	Total     int64  `json:"total,omitempty"`
}

type importProgress func(videoImportEvent)

func (p importProgress) stage(stage string) {
	if p != nil {
		p(videoImportEvent{Stage: stage})
	}
}

func startVideoImport(w http.ResponseWriter, r *http.Request) (http.ResponseWriter, importProgress) {
	if r.Header.Get("Accept") != "application/x-ndjson" {
		return w, nil
	}
	w.Header().Set("Content-Type", "application/x-ndjson")
	w.Header().Set("Cache-Control", "private, no-store, no-transform")
	w.Header().Set("X-Accel-Buffering", "no")
	controller := http.NewResponseController(w)
	enc := json.NewEncoder(w)
	return videoImportWriter{w, make(http.Header)}, func(event videoImportEvent) {
		if r.Context().Err() == nil && enc.Encode(event) == nil {
			_ = controller.Flush()
		}
	}
}

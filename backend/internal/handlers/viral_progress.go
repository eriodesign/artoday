package handlers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"creator-backend/internal/flowrun"
)

// Never send raw tool output, requests or provider payloads as deltas. The
// client always uses the scoped GET to obtain the next durable snapshot.
func streamViralProgress(w http.ResponseWriter, r *http.Request, snapshot map[string]any, updates <-chan flowrun.ProgressUpdate, allowed func() bool) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "private, no-store, no-transform")
	w.Header().Set("X-Accel-Buffering", "no")
	writer := http.NewResponseController(w)
	defer writer.SetWriteDeadline(time.Time{})
	write := func(msg any) bool {
		b, err := json.Marshal(msg)
		if err != nil {
			return false
		}
		_ = writer.SetWriteDeadline(time.Now().Add(10 * time.Second))
		if _, err = fmt.Fprintf(w, "data: %s\n\n", b); err != nil {
			return false
		}
		return writer.Flush() == nil
	}
	if !write(map[string]any{"kind": "snapshot", "run": snapshot}) {
		return
	}
	heartbeat := time.NewTicker(5 * time.Second)
	defer heartbeat.Stop()
	renew := time.NewTimer(2 * time.Minute)
	defer renew.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-renew.C:
			write(map[string]string{"kind": "refresh"})
			return
		case <-heartbeat.C:
			if !allowed() || !write(map[string]string{"kind": "heartbeat"}) {
				return
			}
		case update, ok := <-updates:
			if !ok {
				write(map[string]string{"kind": "refresh"})
				return
			}
			if !write(map[string]any{"kind": "progress", "index": update.Index, "progress": update.Progress}) {
				return
			}
		}
	}
}

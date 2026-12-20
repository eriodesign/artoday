// Render an offline Artoday review copy. Read a JSON edit list from stdin.
// Paths are relative to the working directory. No credentials or model calls.
package main

import (
	"context"
	"encoding/json"
	"log"
	"os"
	"time"

	"creator-backend/internal/flowrun"
)

func main() {
	if len(os.Args) != 2 {
		log.Fatal("usage: viral-conform output.mp4 < edit.json")
	}
	var edit flowrun.ReviewEdit
	decoder := json.NewDecoder(os.Stdin)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&edit); err != nil {
		log.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	if err := edit.Render(ctx, os.Args[1]); err != nil {
		log.Fatal(err)
	}
}

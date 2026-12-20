package agent

import (
	"context"
	"encoding/base64"
	"os"
	"strings"

	"golang.org/x/sync/semaphore"
)

// Model waits, in-memory reference data and decoded pixel buffers have very
// different lifetimes. Never take a pixel slot across a model call.
const inlineBudget = 192 << 20

var (
	inlineBytes     = semaphore.NewWeighted(inlineBudget)
	pixelJobs       = semaphore.NewWeighted(4)
	videoTransforms = semaphore.NewWeighted(2)
)

// Estimate bytes retained by references during retries. This is backpressure
// before reading local files, not a hard bound on process RSS. A single large
// request can still run alone. Pure text / remote URL calls skip this queue.
func (e *Engine) inlineWeight(req *StreamRequest) int64 {
	if req == nil || e.Storage == nil {
		return 0
	}
	var weight int64
	for _, ref := range req.References {
		if ref.Kind == "text" || ref.URL == "" || isPublicURL(ref.URL) {
			continue
		}
		if strings.HasPrefix(ref.URL, "data:") {
			weight += int64(len(ref.URL))
		} else if path, err := e.Storage.DiskPathFromURL(ref.URL); err == nil {
			if info, err := os.Stat(path); err == nil && info.Mode().IsRegular() {
				weight += int64(base64.StdEncoding.EncodedLen(int(info.Size())))
			}
		}
	}
	return min(weight, inlineBudget)
}

func acquirePixels(ctx context.Context) (func(), error) {
	if err := pixelJobs.Acquire(ctx, 1); err != nil {
		return nil, err
	}
	return func() { pixelJobs.Release(1) }, nil
}

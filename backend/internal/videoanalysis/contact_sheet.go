package videoanalysis

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"math"
	"os/exec"
	"strings"
)

// ContactSheet extracts ordered frame anchors in a single decode pass.
func ContactSheet(ctx context.Context, videoPath string, samples []float64, columns int) (string, error) {
	if len(samples) == 0 || len(samples) > 24 || columns < 1 || columns > 6 {
		return "", errors.New("invalid contact sheet layout")
	}
	var selectAt []string
	for i, t := range samples {
		if !(t >= 0 && t <= MaxAnalyzeDurationSec) || (i > 0 && t < samples[i-1]) {
			return "", errors.New("invalid contact sheet sample time")
		}
		selectAt = append(selectAt, fmt.Sprintf("eq(selected_n,%d)*gte(n,%d)", i, int(math.Floor(t*100+1e-8))))
	}
	// Sample the displayed frame at each hundredth of a second before
	// scaling the selected frames. Rounding incoming PTS up keeps the next
	// shot out of a held VFR frame. Preserve any lead-in before video PTS.
	vf := "fps=100:start_time=0:round=up,select='" + strings.Join(selectAt, "+") + fmt.Sprintf("',scale='min(320,iw)':'min(512,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,tile=%dx%d:padding=4:color=black", columns, (len(samples)+columns-1)/columns)
	cmd := exec.CommandContext(ctx, "ffmpeg", "-v", "error", "-nostdin", "-protocol_whitelist", "file", "-i", videoPath,
		"-map", "0:v:0", "-vf", vf, "-frames:v", "1", "-q:v", "5", "-f", "image2pipe", "-vcodec", "mjpeg", "-")
	b, err := cmd.Output()
	if err != nil || len(b) == 0 {
		return "", errors.New("empty contact sheet")
	}
	return "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(b), nil
}

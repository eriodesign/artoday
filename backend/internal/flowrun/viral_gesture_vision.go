package flowrun

import (
	"bytes"
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/json"
	"io"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"time"
)

//go:embed viral_gesture.swift
var gestureScript []byte

// Serialize local Vision use and coalesce repeated references. Only the
// sampled pose observations survive the call, never frames, names or URLs.
// Content hashes keep a replaced movie at the same path from hitting cache.
var gestureSlot = make(chan struct{}, 1)

type gestureEntry struct {
	hash    [32]byte
	expires time.Time
	track   []gestureFrame
}

var gestureCache []gestureEntry
var gestureHelper []byte

const gestureFPS = 5

// The embedded program accepts only a bounded stream of fixed-size raw
// thumbnails. The decoder remains subject to the local container allowlist.
func directorGestures(parent context.Context, source, movie string, duet bool) []gestureCheck {
	if runtime.GOOS != "darwin" || parent.Err() != nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(parent, 40*time.Second)
	defer cancel()
	select {
	case gestureSlot <- struct{}{}:
		defer func() { <-gestureSlot }()
	case <-ctx.Done():
		return nil
	}
	a := gestureTrack(ctx, source)
	if len(a) == 0 {
		return nil
	}
	if duet {
		return checkDuet(a, gestureTrack(ctx, movie))
	}
	events := gestureEvents(a)
	if len(events) == 0 {
		return nil
	}
	b := gestureTrack(ctx, movie)
	if len(b) == 0 || math.Abs(float64(len(a)-len(b))) > 2 {
		return nil
	}
	return checkGestures(events, b)
}

func gestureTrack(ctx context.Context, path string) []gestureFrame {
	f, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() <= 0 || info.Size() > 512<<20 {
		return nil
	}
	h := sha256.New()
	if n, err := io.CopyN(h, f, info.Size()); err != nil || n != info.Size() || ctx.Err() != nil {
		return nil
	}
	key := [32]byte(h.Sum(nil))
	now := time.Now()
	for len(gestureCache) > 0 && !now.Before(gestureCache[0].expires) {
		gestureCache[0] = gestureEntry{}
		gestureCache = gestureCache[1:]
	}
	for _, entry := range gestureCache {
		if entry.hash == key {
			return entry.track
		}
	}
	clip, err := probeVideo(ctx, path, 121)
	if err != nil || clip.seconds < .6 {
		return nil
	}
	// Retain the small signed program in memory. A private executable
	// exists only for the duration of this call, even for short-lived CLIs.
	dir, err := os.MkdirTemp("", "creator-vision-")
	if err != nil {
		return nil
	}
	defer os.RemoveAll(dir)
	bin := filepath.Join(dir, "pose")
	if len(gestureHelper) == 0 {
		// Avoid invoking developer tool shims on a Mac lacking a toolchain.
		if exec.CommandContext(ctx, "/usr/bin/xcode-select", "-p").Run() != nil {
			return nil
		}
		cmd := exec.CommandContext(ctx, "/usr/bin/swiftc", "-O", "-o", bin, "-")
		cmd.Env = []string{"PATH=/usr/bin:/bin", "HOME=" + os.Getenv("HOME"), "TMPDIR=" + dir}
		cmd.Stdin = bytes.NewReader(gestureScript)
		if cmd.Run() != nil {
			return nil
		}
		data, err := os.ReadFile(bin)
		if err != nil {
			return nil
		}
		gestureHelper = data
	} else if os.WriteFile(bin, gestureHelper, 0700) != nil {
		return nil
	}
	frames := readGestures(ctx, bin, path, clip.seconds)
	if frames == nil {
		return nil
	}
	if len(gestureCache) >= 12 {
		gestureCache[0] = gestureEntry{}
		gestureCache = gestureCache[1:]
	}
	gestureCache = append(gestureCache, gestureEntry{key, now.Add(10 * time.Minute), frames})
	return frames
}

func readGestures(ctx context.Context, bin, path string, duration float64) []gestureFrame {
	args := append([]string{"-nostdin", "-v", "error"}, localMedia(path)...)
	args = append(args, "-i", path, "-map", "0:v:0", "-an", "-t", "121",
		"-vf", "fps=5:start_time=0,scale=320:576:force_original_aspect_ratio=decrease,pad=320:576:(ow-iw)/2:(oh-ih)/2",
		"-pix_fmt", "bgra", "-f", "rawvideo", "-")
	decoder := exec.CommandContext(ctx, "ffmpeg", args...)
	pipe, err := decoder.StdoutPipe()
	if err != nil {
		return nil
	}
	detector := exec.CommandContext(ctx, bin)
	detector.Env = []string{"PATH=/usr/bin:/bin", "HOME=" + os.Getenv("HOME")}
	detector.Stdin = pipe
	if decoder.Start() != nil {
		return nil
	}
	data, err := detector.Output()
	pipe.Close()
	if decoder.Wait() != nil || err != nil || ctx.Err() != nil {
		return nil
	}
	var frames []gestureFrame
	for _, line := range bytes.Split(bytes.TrimSpace(data), []byte{'\n'}) {
		var row visionRow
		if json.Unmarshal(line, &row) != nil {
			return nil
		}
		f := row.pose()
		f.duet = bodyDirections(row.Bodies)
		frames = append(frames, f)
	}
	if math.Abs(float64(len(frames))-duration*gestureFPS) > 1.1 {
		return nil
	}
	return frames
}

// Vision's x origin is image left. The helper converts y to distance from
// the top; hands are stored in units of face width/height, not pixels.
type visionRow struct {
	Bodies [][][]float64
	Faces  [][]float64
	Hands  [][][]float64
	Arms   [][]float64
}

func (r visionRow) pose() gestureFrame {
	var f []float64
	for _, face := range r.Faces {
		if len(face) != 8 || face[4] < .55 || face[2] < .1 || face[3] < .05 {
			continue
		}
		if f != nil {
			return gestureFrame{}
		} // Never guess the lead of a duo.
		f = face
	}
	if f == nil || math.Abs(f[5]) > 90 || math.Abs(f[6]) > 90 || math.Abs(f[7]) > 90 {
		return gestureFrame{}
	}
	p := gestureFrame{width: f[2], yaw: f[5], pitch: f[6], roll: f[7]}
	for _, hand := range r.Hands {
		var x, y, n float64
		for _, pt := range hand {
			if len(pt) == 3 && pt[2] >= .30 {
				x += pt[0]
				y += pt[1]
				n++
			}
		}
		if n >= 3 {
			p.hands = append(p.hands, gesturePoint{(x/n - f[0]) / f[2], (y/n - f[1]) / f[3]})
		}
	}
	for i, pt := range r.Arms {
		if len(pt) != 3 || pt[2] < .2 {
			continue
		}
		y := (pt[1] - f[1]) / f[3]
		if i < 2 && y < -.65 || i >= 2 && y < -.4 {
			p.armHigh = true
		}
	}
	return p
}

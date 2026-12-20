package flowrun

import (
	"bytes"
	"context"
	"encoding/json"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"time"
)

// A local director installation may use its own already provisioned
// Apple models. Never enable general-purpose dubbing or fetch packages.
func directorLipAvailable() bool {
	if _, explicit := os.LookupEnv("ARTODAY_ENABLE_LOCAL_DIALOGUE"); explicit {
		return DialogueAvailable()
	}
	if runtime.GOOS != "darwin" || runtime.GOARCH != "arm64" || directorASRDir() == "" {
		return false
	}
	dir := privateDirectorInstall("artoday-dialogue", "models")
	return dir != "" && dir == dialogueRoot() && CanJoinVideo()
}

// Only for a single presenter on an already approved, continuous picture
// track. The original supplies speech timing, never replacement video/audio.
// Do not publish a partial encode, a soft skip or a failed local inference.
func directorLipSync(parent context.Context, mixed, original, output string, fps int, preserve ...int) bool {
	if parent.Err() != nil || !directorLipAvailable() || fps != 24 && fps != 25 && fps != 30 || len(preserve) > 1 {
		return false
	}
	keep := 0
	if len(preserve) == 1 {
		keep = preserve[0]
		if keep < 0 {
			return false
		}
	}
	if _, err := os.Lstat(output); !os.IsNotExist(err) {
		return false
	}
	ctx, cancel := context.WithTimeout(parent, 45*time.Minute)
	defer cancel()
	select {
	case dialogueSlot <- struct{}{}:
		defer func() { <-dialogueSlot }()
	case <-ctx.Done():
		return false
	}
	root := dialogueRoot()
	temp, err := os.MkdirTemp(filepath.Dir(output), ".director-lips-")
	if err != nil {
		return false
	}
	defer os.RemoveAll(temp)
	for name, path := range map[string]string{"mix.mp4": mixed, "old.mp4": original} {
		p, err := filepath.Abs(path)
		if err != nil {
			return false
		}
		if st, err := os.Stat(p); err != nil || !st.Mode().IsRegular() || st.Size() == 0 ||
			os.Symlink(p, filepath.Join(temp, name)) != nil {
			return false
		}
	}
	// Load the existing dialogue definitions without running the episode CLI.
	code := "__name__ = 'director_lips'\n" + dialogueWorker + "\n" + directorLipWorker
	cmd := exec.CommandContext(ctx, filepath.Join(root, "venv/bin/python"), "-I", "-B", "-c", code,
		filepath.Join(root, "models"), strconv.Itoa(fps), strconv.Itoa(keep))
	cmd.Dir = temp
	cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "HF_HUB_OFFLINE=1", "TRANSFORMERS_OFFLINE=1", "OMP_NUM_THREADS=2"}
	cmd.WaitDelay = 2 * time.Second
	out, err := cmd.Output()
	var result struct{ Frames, Active, Changed int }
	if err != nil || ctx.Err() != nil || json.Unmarshal(out, &result) != nil || result.Frames <= 0 ||
		result.Active < 3 || result.Changed < 3 || result.Changed*2 < result.Active ||
		result.Changed > result.Active || result.Active > result.Frames-keep {
		return false
	}
	path := filepath.Join(temp, "synced.mp4")
	if st, err := os.Lstat(path); err != nil || !st.Mode().IsRegular() || st.Size() <= 0 || st.Size() >= 100000000 {
		return false
	}
	path = normalizeDirectorLipColor(ctx, mixed, path)
	if path == "" {
		return false
	}
	path = preserveLipOpening(ctx, mixed, path, keep, fps)
	return ctx.Err() == nil && os.Link(path, output) == nil
}

// Use strict auto tracking, never the soft mode which chooses a foreground
// face and can silently skip a shot. Audio is stream-copied from the new mix.
const directorLipWorker = `
FPS = int(sys.argv[2])
keep = int(sys.argv[3])

def digest(path, stream):
    return subprocess.check_output(["ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file",
        "-f", "mov", "-i", path, "-map", "0:"+stream+":0", "-c", "copy", "-f", "hash", "-hash", "sha256", "-"])

def probe(path):
    data = subprocess.check_output(["ffprobe", "-v", "error", "-protocol_whitelist", "file", "-f", "mov",
        "-show_entries", "stream=codec_type,codec_name,width,height,nb_frames,avg_frame_rate,duration",
        "-of", "json", path])
    streams = json.loads(data)["streams"]
    video, = [s for s in streams if s["codec_type"] == "video"]
    audio, = [s for s in streams if s["codec_type"] == "audio"]
    n = int(video["nb_frames"])
    if (n < 3 or n > 120 * FPS or video["avg_frame_rate"] != str(FPS) + "/1" or
        abs(float(video["duration"]) * FPS - n) > .05 or audio["codec_name"] != "aac" or
        abs(float(audio["duration"]) * FPS - n) > 1.1):
        raise Reject("timing")
    return n, int(video["width"]), int(video["height"])

def voice(path):
    samples = read_stereo_audio(path)[1]
    if not np.isfinite(samples).all():
        raise Reject("speech")
    rms = envelope(samples)
    env = maximum_filter1d(rms, 13)
    env = gaussian_filter1d(np.clip(env / max(.002, rms.max() * .045), 0, 1), 3)
    weights = np.interp(np.arange(n) * 100 / FPS, np.arange(len(env)), env)
    return samples, weights

def features(samples):
    # Whisper windows are 30s. Keep a second of context at chunk boundaries.
    parts = []
    for begin in range(0, n, FPS * 24):
        left, end = max(0, begin - FPS), min(n, begin + FPS * 24)
        wave = samples[left * RATE // FPS:(end + FPS) * RATE // FPS]
        wave = np.pad(wave, (0, max(0, (end - left + 1) * RATE // FPS - len(wave))))
        parts.append(lips().features(wave)[begin-left:end-left])
    joined = lips().mx.concatenate(parts)
    if joined.shape[0] != n:
        raise Reject("timing")
    return joined

def mouth(frame, i):
    _, _, h, x, y = track[i]
    patch = cv2.getRectSubPix(frame, (round(h*.36), round(h*.24)), (x, y))
    return cv2.resize(cv2.cvtColor(patch, cv2.COLOR_BGR2GRAY), (64,48))

def motion(prev, current):
    flow = cv2.calcOpticalFlowFarneback(prev, current, None, .5, 2, 13, 3, 5, 1.1, 0)
    low, high = np.percentile(flow[6:42,12:52,1], (10,90))
    return high-low

n, w, h = probe("mix.mp4")
if keep >= n or (n,w,h) != probe("old.mp4") or w*h > 4096*2160:
    raise Reject("timing")
if digest("old.mp4","v") != digest("mix.mp4","v"):
    raise Reject("ambiguous")
speech, now = voice("mix.mp4")
_, old = voice("old.mp4")
# Drive the old spoken intervals with the NEW silent features too. Otherwise
# the original actor continues talking through pauses in the replacement.
weights = np.maximum(now, old)
weights[:keep] = 0
active = weights > .1
if active.sum() < 3:
    raise Reject("speech")
cap = cv2.VideoCapture("mix.mp4")
track, _ = locate(cap, "auto", np.arange(keep,n), soft=False)
cap.release()
if len(track) != n-keep:
    raise Reject("missing")
track = {i:box for i,box in track.items() if active[i]}
audio = features(speech)
cap = cv2.VideoCapture("mix.mp4")
args = ["ffmpeg","-v","error","-nostdin","-f","rawvideo","-pix_fmt","bgr24","-s",f"{w}x{h}",
        "-r",str(FPS),"-i","-","-protocol_whitelist","file","-f","mov","-i","mix.mp4",
        "-map","0:v","-map","1:a:0","-c:v","libx264","-crf","16","-preset","veryfast",
        "-pix_fmt","yuv420p","-threads","2","-c:a","copy","-movflags","+faststart","synced.mp4"]
changed = np.zeros(n, dtype=bool)
pause = active & (now <= .1)
previous = None
moving = []
with subprocess.Popen(args, stdin=subprocess.PIPE) as writer:
    for start in range(0,n,6):
        ids = range(start, min(start+6,n))
        frames = [cap.read()[1] for _ in ids]
        if any(f is None or f.shape[:2] != (h,w) for f in frames):
            raise Reject("missing")
        before = [mouth(f,i) if active[i] else None for f,i in zip(frames,ids)]
        animate(frames, ids, track, audio, weights)
        for f,i,prev in zip(frames,ids,before):
            if active[i]:
                curr = mouth(f,i)
                changed[i] = np.mean(cv2.absdiff(prev,curr)) >= 1
                if pause[i] and previous is not None:
                    moving.append((motion(previous[0],prev),motion(previous[1],curr)))
                previous = (prev,curr) if pause[i] else None
            else:
                previous = None
            writer.stdin.write(f.data)
cap.release()
if writer.returncode or probe("synced.mp4") != (n,w,h) or digest("synced.mp4","a") != digest("mix.mp4","a"):
    raise Reject("encode")
for region in (active & ~pause, pause):
    if region.sum() >= 3 and (changed & region).sum()*2 < region.sum():
        raise Reject("missing")
# A changed patch alone does not show the old speech stopped. Reject when
# substantial articulation survives through a new silent passage.
if len(moving) >= FPS//4:
    before, after = np.percentile(moving, 75, axis=0)
    if after > max(.65, .85*before):
        raise Reject("timing")
print(json.dumps(dict(frames=n,active=int(active.sum()),changed=int((changed & active).sum()))))
`

// Re-encoding a frame the actor already performed can change subtle
// landmarks. Reuse a common closed GOP boundary inside the following
// unvoiced pause, but never extend it into a new word. Both inputs have
// already passed the local CFR, size and timing checks.
func preserveLipOpening(ctx context.Context, mixed, path string, keep, fps int) string {
	if keep < fps {
		return path
	}
	limit := keep + fps + 1
	k := hybridPrefix(ctx, mixed, limit, fps)
	if k <= 0 || hybridPrefix(ctx, path, limit, fps) != k {
		return path
	}
	if k > keep {
		pcm, _ := directorPCM(ctx, mixed, nil)
		a, b := keep*16000/fps*4, k*16000/fps*4
		if b > len(pcm) || directorAudible(pcm[a:b]) {
			return path
		}
	}
	dir, err := os.MkdirTemp(filepath.Dir(path), ".opening-")
	if err != nil {
		return path
	}
	out := filepath.Join(dir, "retained.mp4")
	args := append([]string{"-nostdin", "-v", "error", "-xerror"}, localMedia(path)...)
	args = append(args, "-ss", strconv.FormatFloat(float64(k)/float64(fps), 'f', 8, 64), "-i", path, "-map", "0:v:0", "-c:v", "copy", filepath.Join(dir, "edit.mp4"))
	if exec.CommandContext(ctx, "ffmpeg", args...).Run() != nil || !joinHybridPrefix(ctx, mixed, dir, out, k) {
		return path
	}
	original, e1 := probeVideo(ctx, mixed, 120)
	clip, e2 := probeVideo(ctx, out, 120)
	f, e3 := os.Stat(out)
	if e1 != nil || e2 != nil || e3 != nil || f.Size() >= 100000000 || !clip.audio || math.Abs(clip.seconds-original.seconds) > .001 {
		return path
	}
	// Refuse any change of frame order or drift across the splice.
	left, right := hybridFrames(ctx, mixed, k-2, 2, fps), hybridFrames(ctx, out, k-2, 4, fps)
	after := hybridFrames(ctx, path, k, 2, fps)
	if len(left) != 2 || len(right) != 4 || len(after) != 2 {
		return path
	}
	for i := 0; i < 2; i++ {
		if !bytes.Equal(left[i].y, right[i].y) || !bytes.Equal(after[i].y, right[i+2].y) {
			return path
		}
	}
	return out
}

// FFmpeg's raw BGR -> untagged YUV conversion uses the SD matrix. A
// BT.709 prefix would make the player interpret that suffix as BT.709
// as well. Convert the pixels before mixing GOPs, never just relabel them.
func normalizeDirectorLipColor(ctx context.Context, original, generated string) string {
	args := append([]string{"-v", "error"}, localMedia(original)...)
	args = append(args, "-select_streams", "v:0", "-show_entries", "stream=color_space,color_transfer,color_primaries", "-of", "csv=p=0", original)
	color, err := exec.CommandContext(ctx, "ffprobe", args...).Output()
	if err != nil {
		return ""
	}
	switch string(bytes.TrimSpace(color)) {
	case "unknown,unknown,unknown", "smpte170m,smpte170m,smpte170m":
		return generated
	case "bt709,bt709,bt709":
	default:
		return ""
	}
	out := filepath.Join(filepath.Dir(generated), "bt709.mp4")
	args = append([]string{"-v", "error", "-nostdin", "-xerror"}, localMedia(generated)...)
	args = append(args, "-i", generated, "-map", "0:v:0", "-map", "0:a:0", "-c:a", "copy", "-vf", "scale=in_color_matrix=bt601:out_color_matrix=bt709,setsar=1", "-colorspace", "bt709", "-color_trc", "bt709", "-color_primaries", "bt709", "-color_range", "tv", "-crf", "14", "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-movflags", "+faststart", out)
	if exec.CommandContext(ctx, "ffmpeg", args...).Run() != nil {
		return ""
	}
	return out
}

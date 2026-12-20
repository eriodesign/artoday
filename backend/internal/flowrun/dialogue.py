"""Postprocess only normalized, private 30 fps takes prepared by renderEpisode."""
from functools import lru_cache
import json
from pathlib import Path
import subprocess
import sys

import cv2
import numpy as np
import onnxruntime as ort
from scipy.ndimage import gaussian_filter1d, maximum_filter1d
import sherpa_onnx as so
import soundfile as sf
import soxr

RATE = 48000
FPS = 30
MODELS = Path(sys.argv[1])
sys.path.insert(0, str(MODELS / "seed"))
sys.path.insert(0, str(MODELS / "muse-lib"))
ort.set_default_logger_severity(3)
cv2.setNumThreads(2)


class Reject(Exception):
    pass


@lru_cache
def denoiser():
    net = so.OfflineSpeechDenoiserDpdfNetModelConfig(model=str(MODELS / "clean.onnx"))
    model = so.OfflineSpeechDenoiserModelConfig(dpdfnet=net, num_threads=3)
    return so.OfflineSpeechDenoiser(so.OfflineSpeechDenoiserConfig(model))


def separate(path):
    raw = subprocess.check_output(["ffmpeg", "-nostdin", "-v", "error", "-i", path,
                                   "-vn", "-ar", str(RATE), "-ac", "2", "-f", "f32le", "-"])
    mix = np.frombuffer(raw, np.float32).reshape(-1, 2)
    mono = mix.mean(axis=1)
    speech = np.asarray(denoiser().run(mono, RATE).samples, dtype=np.float32)
    if len(speech) != len(mono) or not np.isfinite(speech).all() or np.max(abs(speech)) < .005:
        raise Reject("speech")
    return mix, speech


def voiced(audio):
    return np.flatnonzero(abs(audio) > np.max(abs(audio)) * .04)


def reference(path):
    speech = separate(path)[1]
    ids = voiced(speech)
    if ids[-1] - ids[0] < RATE * 1.2:
        raise Reject("short")
    return speech[max(0, ids[0] - 9000):ids[-1] + 9000]


@lru_cache
def converter():
    from pipeline import SeedVC2
    return SeedVC2(MODELS / "seed", threads=5)


def envelope(audio):
    # 10 ms frames. Leave breaths and short rests intact, including between words.
    n = RATE // 100
    frames = audio[:len(audio) // n * n].reshape(-1, n)
    return np.sqrt(np.mean(frames ** 2, axis=1))


def convert(speech, ref):
    audio, sr = converter()(speech, RATE, ref, RATE, steps=22, cfg=(.5, 1.6), seed=1)
    audio = soxr.resample(audio, sr, RATE)
    if not np.isfinite(audio).all() or abs(len(audio) - len(speech)) > RATE * .05:
        raise Reject("timing")
    audio = np.pad(audio, (0, max(0, len(speech) - len(audio))))[:len(speech)]
    # Restore phrase dynamics without retiming syllables. Keep original breaths
    # and room tone when the converter returned silence or a pause was detected.
    src, dst = envelope(speech), envelope(audio)
    if dst.max() < .003:
        raise Reject("speech")
    gain = np.clip(gaussian_filter1d(src, 8) / (gaussian_filter1d(dst, 8) + 1e-5), .35, 3)
    mask = maximum_filter1d(np.minimum(src / src.max(), dst / dst.max()), 11)
    blend = gaussian_filter1d(np.clip((mask - .015) / .045, 0, 1), 2)
    def expand(values):
        return np.interp(np.arange(len(audio)) / (RATE // 100), np.arange(len(values)), values)
    return (speech + expand(blend) * (audio * expand(gain) - speech)).astype(np.float32)


def loud_span(wave):
    # A transient or low room noise can precede a line by several seconds.
    # Locate phrases in 10 ms windows rather than by the first audible sample.
    rms = gaussian_filter1d(envelope(wave), 2)
    speech = np.flatnonzero(rms > rms.max() * .15)
    if not len(speech):
        raise Reject("speech")
    return speech * (RATE // 100)


def align_guide(path, performance):
    # Use the recorded performance for the placement and dynamic contour,
    # never for pronunciation. Keep the new syllables at their own tempo.
    guide, rate = sf.read(path, dtype="float32")
    if rate != RATE or guide.ndim != 1 or not np.isfinite(guide).all():
        raise Reject("speech")
    active = voiced(guide)
    if not len(active):
        raise Reject("speech")
    y = guide[max(0, active[0] - 3200):active[-1] + 4200]
    space = len(performance) - len(y)
    if space < 0:
        raise Reject("timing")
    original = loud_span(performance)
    # Keep a deliberate break (a hesitant reply, for example) when both
    # recordings contain the same two distinct phrases. Do not split words.
    words = loud_span(y)

    def break_at(signal, minimum):
        gaps = np.diff(signal)
        return np.flatnonzero(gaps >= RATE * minimum)

    stops, pauses = break_at(original, .46), break_at(words, .13)
    if len(stops) == len(pauses) == 1:
        a, b = stops[0], pauses[0]
        extra = (original[a + 1] - original[a]) - (words[b + 1] - words[b])
        gap = min(extra, space - 7600)
        if gap > 0:
            cut = (words[b] + words[b + 1]) // 2
            y = np.concatenate((y[:cut], np.zeros(gap, np.float32), y[cut:]))
            space -= gap
    start = int(np.clip((original[0] + original[-1] - len(y)) // 2, min(3800, space), max(space - 3800, min(space, 3800))))
    reference = performance[original[0]:original[-1] + 1]
    dynamics = gaussian_filter1d(envelope(reference), 12)
    if len(dynamics):
        contour = np.interp(np.linspace(0, len(dynamics) - 1, len(y)), np.arange(len(dynamics)), dynamics)
        y = y * np.clip((contour / (dynamics.mean() + 1e-5)) ** .30, .65, 1.35)
    return np.pad(y, (start, space - start)).astype(np.float32)


def level_dialogue(speech):
    # Meter active frames only. Whole-shot RMS would over-amplify brief replies.
    env = envelope(speech)
    active = env[env > env.max() * .08]
    if not len(active):
        raise Reject("speech")
    rms = np.sqrt(np.mean(active ** 2))
    y = speech * min(.115 / max(.0001, rms), 12)
    y = (.93 * np.tanh(y / .93)).astype(np.float32)
    ramp = np.linspace(0, 1, min(len(y) // 2, 720))
    y[:len(ramp)] *= ramp
    y[-len(ramp):] *= ramp[::-1]
    return y


def locate(cap, face, active, soft=False):
    w, h = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)), int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    score_th = .50 if soft else .68
    detector = cv2.FaceDetectorYN.create(str(MODELS / "detect.onnx"), "", (w // 2, h // 2), score_th, .3)
    if not len(active):
        if soft:
            return {}, None
        raise Reject("speech")
    track, last, prev = {}, None, None
    motion = np.zeros(active[-1] + 1)
    min_h = 28 if soft else 36
    for i in range(len(motion)):
        if not cap.grab() or i not in active:
            continue
        _, img = cap.retrieve()
        found = detector.detect(cv2.resize(img, (w // 2, h // 2)))[1]
        if found is None:
            continue
        faces = found[found[:, 3] >= min_h, :14] * 2
        xs = faces[:, 0] + faces[:, 2] / 2
        if face == "left":
            left_faces = faces[xs < w * .55]
            faces = left_faces if len(left_faces) else (faces if soft else left_faces)
        elif face == "right":
            right_faces = faces[xs >= w * .45]
            faces = right_faces if len(right_faces) else (faces if soft else right_faces)
        if len(faces) > 1:
            if not soft:
                raise Reject("ambiguous")
            # In soft/dubbing mode, lock onto the face closest to the prior tracked speaker,
            # or on the first frame pick the largest (foreground) face in the requested region.
            if last is not None:
                centers = np.column_stack((faces[:, 0] + faces[:, 2] / 2, faces[:, 1] + faces[:, 3] / 2))
                dists = np.linalg.norm(centers - last, axis=1)
                faces = faces[int(np.argmin(dists)):int(np.argmin(dists)) + 1]
            else:
                areas = faces[:, 2] * faces[:, 3]
                idx = int(np.argmax(areas))
                faces = faces[idx:idx + 1]
        if not len(faces):
            continue
        x, y, width, height, *points = faces[0]
        center = np.array([x + width / 2, y + height / 2])
        if last is not None and np.linalg.norm(center - last) > height * (.95 if soft else .65):
            if soft:
                continue
            raise Reject("ambiguous")
        last = center
        mouth = np.mean(np.reshape(points[-4:], (2, 2)), axis=0)
        track[i] = [*center, height, *mouth]
        # Measure relative lip motion in a face-normalized patch. The spread of
        # vertical flow largely cancels shared translation from camera pans.
        patch = cv2.getRectSubPix(img, (int(.4 * height),) * 2, tuple(mouth))
        gray = cv2.cvtColor(cv2.resize(patch, (64, 64)), cv2.COLOR_BGR2GRAY)
        if prev is not None and i - 1 in track:
            flow = cv2.calcOpticalFlowFarneback(prev, gray, None, .5, 2, 13, 3, 5, 1.1, 0)
            low, high = np.percentile(flow[15:50, 16:48, 1], (10, 90))
            motion[i] = high - low
        prev = gray
    min_needed = max(3, int(len(active) * .15)) if soft else len(active) * .95
    if len(track) < min_needed:
        if soft:
            return {}, None
        raise Reject("missing")
    # Smooth the crop, not the expression. Never invent a face on missing frames.
    coords = gaussian_filter1d(np.array(list(track.values())), 1.1, axis=0)
    # Keep teeth and expression from an already moving mouth. For still lips
    # let the audio-driven model supply the entire articulation.
    strength = 1 - .82 * np.clip((maximum_filter1d(motion, 13) - .32) / .58, 0, 1)
    return dict(zip(track, coords)), gaussian_filter1d(strength, 3)


class LipSync:
    def __init__(self):
        import mlx.core as mx
        from musetalk_mlx.pipeline_mlx import MuseTalkPipeline
        self.mx = mx
        self.model = MuseTalkPipeline.from_pretrained_mlx(MODELS / "muse")
        mx.set_cache_limit(1 << 30)

    def features(self, speech):
        from musetalk_mlx.whisper.log_mel import log_mel_spectrogram
        wave = soxr.resample(speech, RATE, 16000)
        return self.model.encode_audio(log_mel_spectrogram(self.mx.array(wave)), len(wave), FPS)

    def generate(self, crops, audio, ids):
        mx = self.mx
        inputs = mx.concatenate([self.model.get_latents_for_unet(img) for img in crops])
        chunks = audio[mx.array(ids)]
        return self.model.generate_faces(inputs.astype(mx.float16), chunks.astype(mx.float16))


@lru_cache
def lips():
    return LipSync()


def animate(frames, ids, track, audio, weights):
    crops, regions, selected = [], [], []
    for i, frame in zip(ids, frames):
        if i not in track:
            continue
        cx, cy, height, mx, my = track[i]
        w, h = round(height * .82), round(height * 1.07)
        if w > frame.shape[1] or h > frame.shape[0]:
            raise Reject("missing")
        x = max(0, min(round(cx - w / 2), frame.shape[1] - w))
        y = max(0, min(round(cy - height * .455), frame.shape[0] - h))
        area = frame[y:y + h, x:x + w]
        crops.append(cv2.resize(area, (256, 256), interpolation=cv2.INTER_LANCZOS4))
        regions.append((area, (int(mx - x), int(my - y))))
        selected.append(i)
    if not selected:
        return
    results = lips().generate(crops, audio, selected)
    for (area, center), face, i in zip(regions, results, selected):
        h, w = area.shape[:2]
        mask = np.zeros((h, w), np.float32)
        cv2.ellipse(mask, center, (round(.165 * h), round(.10 * h)), 0, 0, 360, 1, -1)
        alpha = cv2.GaussianBlur(mask, (0, 0), h * .027)[..., None] * weights[i]
        detail = cv2.resize(face, (w, h), interpolation=cv2.INTER_LANCZOS4).astype(np.float32)
        detail += .50 * (detail - cv2.GaussianBlur(detail, (0, 0), 1.45))
        area[:] = np.clip(np.rint(area + alpha * (detail - area)), 0, 255)


def render(path, face, mix, speech, performance=None, soft=False):
    out = Path("dubbed.mkv")
    sf.write("dialogue.wav", np.clip(mix, -.99, .99), RATE)
    args = ["ffmpeg", "-v", "error", "-nostdin", "-y"]
    if face == "off":
        subprocess.run(args + ["-i", path, "-i", "dialogue.wav", "-map", "0:v", "-map", "1:a",
                               "-c:v", "copy", "-c:a", "pcm_s16le", out], check=True)
    else:
        cap = cv2.VideoCapture(str(path))
        n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
        w, h = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)), int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        rms = envelope(speech)
        env = maximum_filter1d(rms / max(rms.max(), 1e-6), 13)
        weights = np.interp(np.arange(n) * 100 / FPS, np.arange(len(env)),
                            gaussian_filter1d(np.clip(env / .055, 0, 1), 3))
        if performance is not None:
            # Close the original mouth during a new pause. Limit edits to the
            # union of spoken regions so listeners and silent reactions survive.
            previous = loud_span(performance)
            replace = np.zeros(n)
            replace[np.minimum(n - 1, previous * FPS // RATE)] = 1
            weights = np.maximum(weights, gaussian_filter1d(maximum_filter1d(replace, 7), 1))
        track, strength = locate(cap, face, np.flatnonzero(weights > .1), soft=soft)
        if not track:
            cap.release()
            if soft:
                return
            raise Reject("missing")
        # Original lip motion is not evidence of alignment to a new reading.
        # In soft/lipsync_only dubbing mode the TTS track is authoritative, so drive full articulation.
        if performance is None and not soft:
            weights[:len(strength)] *= strength
        if soft:
            present = np.zeros(n, np.float32)
            for idx in track:
                if idx < n:
                    present[idx] = 1.0
            weights = weights * gaussian_filter1d(present, 1.5)
        cap.release()
        audio = lips().features(speech)
        cap = cv2.VideoCapture(str(path))
        args += ["-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{w}x{h}", "-r", str(FPS), "-i", "-",
                 "-i", "dialogue.wav", "-c:v", "libx264", "-crf", "17", "-preset", "veryfast",
                 "-maxrate", "4M", "-bufsize", "8M", "-pix_fmt",
                 "yuv420p", "-bf", "0", "-threads", "2", "-c:a", "pcm_s16le", out]
        with subprocess.Popen(args, stdin=subprocess.PIPE) as writer:
            for start in range(0, n, 6):
                ids = range(start, min(start + 6, n))
                frames = [cap.read()[1] for _ in ids]
                if any(f is None for f in frames):
                    raise Reject("missing")
                animate(frames, ids, track, audio, weights)
                for frame in frames:
                    writer.stdin.write(frame.data)
        cap.release()
        if writer.returncode:
            raise Reject("encode")
    out.replace(path)


def read_stereo_audio(path):
    raw = subprocess.check_output(["ffmpeg", "-nostdin", "-v", "error", "-i", str(path),
                                   "-vn", "-ar", str(RATE), "-ac", "2", "-f", "f32le", "-"])
    mix = np.frombuffer(raw, np.float32).reshape(-1, 2)
    return mix, mix.mean(axis=1)


def main():
    jobs = json.load(sys.stdin)
    refs = {}
    files = {j["index"]: j["file"] for j in jobs}
    for job in jobs:
        index = job["index"]
        try:
            path = Path(job["file"])
            if job.get("lipsync_only"):
                print(index, "lips", flush=True)
                mix, speech = read_stereo_audio(path)
                if len(speech) and np.isfinite(speech).all() and np.max(abs(speech)) >= .005 and job.get("face", "auto") != "off":
                    render(path, job.get("face", "auto"), mix, speech, performance=None, soft=True)
                print(index, "ok", flush=True)
                continue
            sample = job.get("sample")
            source = job["reference"]
            ref_key = f"sample:{sample}" if sample else f"shot:{source}"
            if ref_key not in refs:
                refs[ref_key] = reference(sample or files[source])
            print(index, "voice", flush=True)
            mix, original = separate(path)
            guide = job.get("guide")
            speech = align_guide(guide, original) if guide else original
            if guide or sample or source != index:
                speech = convert(speech, refs[ref_key])
            if job.get("clean"):
                speech = level_dialogue(speech)
                mix = np.repeat(speech[:, None], 2, axis=1)
            elif sample or source != index:
                mix = mix + (speech - original)[:, None]
            print(index, "lips", flush=True)
            render(path, job["face"], mix, speech, original if guide else None)
            print(index, "ok", flush=True)
        except Reject as err:
            print(index, err, flush=True)
            sys.exit(1)


if __name__ == "__main__":
    main()

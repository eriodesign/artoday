#!/usr/bin/env python3.12
"""Install the optional episode postprocessor outside the checkout on Apple silicon."""
import hashlib
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tarfile
import tempfile

ROOT = Path(os.getenv("ARTODAY_DIALOGUE_DIR") or Path.home() / ".cache/artoday-dialogue")
MODELS = ROOT / "models"
PACKAGES = (
    "numpy==2.3.5", "scipy==1.18.1", "onnxruntime==1.32.0", "opencv-python-headless==5.1.0.95",
    "mlx==0.32.5", "sherpa-onnx==2.0.4", "soundfile==0.14.0", "soxr==1.2.0",
)
SEED = "https://huggingface.co/moonbox-dev/Seed-VC-v2-ONNX/resolve/dc7f5b75ad555dfa5a9428e62f995bbef926aa08/fp16/"
MUSE = "https://huggingface.co/mlx-community/MuseTalk-1.5-q4/resolve/ff57bd4b785b3813f43be689390c3d7494258a35/"
FILES = {
    "muse/config.json": (MUSE + "config.json", "ba919fbdecb9834fc1c3e0b08234c8e8dce53910a22cb1c43e006038c69255b9"),
    "muse/unet.safetensors": (MUSE + "unet.safetensors", "7a66b9f65d98e29eb7ecd4dac034331075d125ba00e1cdc704999ef404b60f1b"),
    "muse/vae.safetensors": (MUSE + "vae.safetensors", "2a7670782dbe0ab66c40833dfd431b193375f0bdfc7c2daf76f5bc4e59070f98"),
    "muse/whisper_encoder.safetensors": (MUSE + "whisper_encoder.safetensors", "c04baf7220bbc73393eeba74b6224398ce56caad60e4e0a0f4c28af3180836d3"),
    "seed/campplus.onnx": (SEED + "campplus.onnx", "efb8605c69a2053b17a8c811b980f381565f9577604f7df29bdf4c9a8b0c9359"),
    "seed/content.onnx": (SEED + "content.onnx", "3d97f097f695161888b0c94f3b6a5d73f14a022912a9d5099131585572eefead"),
    "seed/estimator.onnx": (SEED + "estimator.onnx", "ba218be8d52a153313240587bebf57c72cef060cc3592675cadf7c26fbddc0d8"),
    "seed/mel_basis.npy": (SEED + "mel_basis.npy", "25597c053ff4b281f7ba2fa913adb777b4d092948647ef177eb9c93d34000360"),
    "seed/pipeline.py": (SEED + "pipeline.py", "3f51cf2412b74bf0992f8f2d4fea70f128aa90a9908d565bd122a05710c05acb"),
    "seed/regulator.onnx": (SEED + "regulator.onnx", "5f433f2e28e5b1482715b5d14dbc76df799e30672581feca73bf9863edbd5cbf"),
    "seed/vocoder.onnx": (SEED + "vocoder.onnx", "aad87ed5b37bef6879d976df175cfd5985774713a8dea4c1c14ebc78fde36f6a"),
    "clean.onnx": (
        "https://github.com/k2-fsa/sherpa-onnx/releases/download/speech-enhancement-models/dpdfnet2_48khz_hr.onnx",
        "0b399f8a58dc4d70d8cd97541f5c39869406145193b957d00a03b66070944928",
    ),
    "detect.onnx": (
        "https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx",
        "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4",
    ),
    "muse-lib.tgz": (
        "https://codeload.github.com/xocialize/musetalk-mlx/tar.gz/c6eb30ebd1ed4d043983209813370153de9346bf",
        "5dc8ed647079957a10d6c8079122bc7be32e84516d7348500eff96a5e91aab67",
    ),
}


def matches(path, expected):
    if not path.is_file():
        return False
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest() == expected


def install():
    if (platform.system(), platform.machine()) != ("Darwin", "arm64") or sys.version_info[:2] != (3, 12):
        sys.exit("Requires macOS on Apple silicon and Python 3.12")
    if not ROOT.is_absolute() or not all(shutil.which(tool) for tool in ("curl", "ffmpeg", "ffprobe")):
        sys.exit("Set an absolute ARTODAY_DIALOGUE_DIR and install curl, ffmpeg and ffprobe")
    ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    ready = ROOT / ".ready"
    ready.unlink(missing_ok=True)
    subprocess.run([sys.executable, "-m", "venv", ROOT / "venv"], check=True)
    python = ROOT / "venv/bin/python"
    subprocess.run([python, "-m", "pip", "install", "--only-binary=:all:", *PACKAGES], check=True)
    for name, (url, digest) in FILES.items():
        path = MODELS / name
        if matches(path, digest):
            continue
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
            part = Path(tmp) / "download"
            subprocess.run(["curl", "-fLSs", "--retry", "3", "-o", part, url], check=True)
            if not matches(part, digest):
                sys.exit(f"SHA-256 mismatch for {name}")
            part.replace(path)
    with tarfile.open(MODELS / "muse-lib.tgz") as archive:
        for entry in archive:
            parts = Path(entry.name).parts[1:]
            if parts and parts[0] == "musetalk_mlx" and entry.isfile():
                archive.extract(entry.replace(name="/".join(parts)), MODELS / "muse-lib", filter="data")
    worker = Path(__file__).resolve().parents[1] / "internal/flowrun/dialogue.py"
    check = """
import runpy, sys
worker = runpy.run_path(sys.argv[2])
for load in ("denoiser", "converter", "lips"):
    worker[load]()
"""
    subprocess.run([python, "-I", "-c", check, MODELS, worker], check=True, cwd=ROOT)
    ready.touch()
    print(f"Dialogue models ready in {ROOT}")


if __name__ == "__main__":
    install()

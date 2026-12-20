#!/bin/sh
# Install once on the machine that runs the Go service, as its service user.
set -eu
root="${ARTODAY_VOICE_DIR:-$HOME/.cache/artoday-voices}"
model=kokoro-multi-lang-v1_0
digest=60703707bc05ccd48d60e1eb723f38b07d6e474795a0b6a588d7220400e0f7a4
mkdir -p "$root"
python="${PYTHON:-python3}"
"$python" -m venv "$root/venv"
python="$root/venv/bin/python"
"$python" -m pip install 'sherpa-onnx==2.0.4' 'numpy>=1.26,<3'
if [ ! -f "$root/$model/.ready" ]; then
  tmp=$(mktemp -d "$root/install.XXXXXX")
  trap 'rm -rf "$tmp"' EXIT
  archive="${KOKORO_ARCHIVE:-$tmp/model.tar.bz2}"
  if [ -z "${KOKORO_ARCHIVE:-}" ]; then
    curl --fail --location --retry 2 "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/$model.tar.bz2" -o "$archive"
  fi
  "$python" - "$archive" "$digest" <<'PY'
import hashlib, sys
with open(sys.argv[1], "rb") as f:
    if hashlib.file_digest(f, "sha256").hexdigest() != sys.argv[2]:
        sys.exit("Unexpected Kokoro archive checksum")
PY
  tar -xjf "$archive" -C "$tmp"
  mkdir -p "$root/$model"
  cp -R "$tmp/$model/." "$root/$model/"
fi
"$python" -I -c 'import sherpa_onnx, numpy'
touch "$root/$model/.ready"

"""Offline-only transcription of a bounded mono float stream from stdin."""
import os
import sys

import numpy as np
from faster_whisper import WhisperModel

directory = sys.argv[1]
if not os.path.isdir(directory) or not os.path.isfile(os.path.join(directory, "tokenizer.json")):
    sys.exit(1)

model = WhisperModel(
    directory, device="cpu", compute_type="int8", cpu_threads=2, local_files_only=True
)
audio = np.frombuffer(sys.stdin.buffer.read(), dtype="<f4")
segments, _ = model.transcribe(
    audio, condition_on_previous_text=False, beam_size=5, temperature=0.0,
    word_timestamps=True
)
for segment in segments:
    sys.stdout.buffer.write(segment.text.encode("utf-8") + b"\n")

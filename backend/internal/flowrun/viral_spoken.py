"""Recognize words on a raw take without conditioning on the proposed script."""
import json
import sys

import numpy as np
from faster_whisper import WhisperModel

model = WhisperModel(
    sys.argv[1], device="cpu", compute_type="int8", cpu_threads=2,
    local_files_only=True,
)
audio = np.frombuffer(sys.stdin.buffer.read(), dtype="<f4")
segments, _ = model.transcribe(
    audio, condition_on_previous_text=False, beam_size=5, temperature=0.0,
    word_timestamps=True,
)
words = []
for segment in segments:
    for word in segment.words or ():
        if word.word.strip():
            words.append({
                "text": word.word.strip(),
                "start": float(word.start),
                "end": float(word.end),
                "confidence": float(word.probability),
            })
        if len(words) > 512:
            sys.exit(1)
json.dump(words, sys.stdout, allow_nan=False)

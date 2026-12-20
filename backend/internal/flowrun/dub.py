"""One offline Kokoro session for a batch of shot dialogue. Input is JSON on stdin."""
import json
from pathlib import Path
import sys
import wave

import numpy as np
import sherpa_onnx as so

root = Path(sys.argv[1])
kokoro = so.OfflineTtsKokoroModelConfig(
    model=str(root / "model.onnx"),
    voices=str(root / "voices.bin"),
    tokens=str(root / "tokens.txt"),
    data_dir=str(root / "espeak-ng-data"),
    dict_dir=str(root / "dict"),
    lexicon=",".join(str(root / name) for name in ("lexicon-us-en.txt", "lexicon-zh.txt")),
)
config = so.OfflineTtsConfig(
    model=so.OfflineTtsModelConfig(kokoro=kokoro, num_threads=2),
    rule_fsts=",".join(str(root / name) for name in ("phone-zh.fst", "date-zh.fst", "number-zh.fst"))
    if sys.argv[2] == "zh" else "",
)
engine = so.OfflineTts(config)
for job in json.load(sys.stdin):
    audio = engine.generate(job["text"], sid=job["sid"], speed=1.0)
    samples = np.asarray(audio.samples, dtype=np.float32)
    if not len(samples) or not np.isfinite(samples).all() or np.max(np.abs(samples)) < 0.001:
        raise ValueError("Missing speech")
    with wave.open(f'{job["index"]}.wav', "wb") as out:
        out.setparams((1, 2, audio.sample_rate, 0, "NONE", "NONE"))
        out.writeframes((np.clip(samples, -1, 1) * 32767).astype("<i2").tobytes())
    print(len(samples) / audio.sample_rate, flush=True)

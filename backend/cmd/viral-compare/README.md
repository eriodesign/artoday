# Auditing Video Model Benchmark Data

> **English** · [简体中文](../../../docs/zh-CN/viral-compare.md)

Run from the `backend` directory. Requires Go, FFmpeg, and ffprobe. Reads local files only and never calls any generation service.

```sh
go run ./cmd/viral-compare source.mp4 candidate-a.mp4 candidate-b.mp4 > comparison.jsonl
```

Outputs one JSON line per file, with the source video on the first line. Run different source videos separately. All times are in seconds.

- Documentation page color blocks come from `full_track.quiet`, and totals come from `full_track.quiet_s`. The entire first audio track is decoded, including intro and outro, preserving codec-padded samples. The audio duration `full_track.duration` may differ slightly from the video `duration`.
- Prefer `playback_track` when matching player timestamps, falling back to `full_track` when absent. The tool emits this extra group whenever the playback-timestamp-aligned audio track differs from the decoded audio track or the video duration by at least 40 ms. It pads silence for late-starting or early-ending audio, trims audio after the video ends, applies the same low-volume algorithm, and preserves the original documentation dataset.
- On 8 kHz mono signed 16-bit audio, compute the mean-square value every 160 samples and floor it to an integer. Ignore trailing samples shorter than 20 ms. Sort the N mean-square values in ascending order and take the 0-based `floor(0.9 × N)` element as P90. Only runs of at least 12 consecutive frames (240 ms) strictly below `floor(P90 / 126)` (about 21 dB quieter) are counted.
- When `full_track.audio` is `none` (no audio track), `silent` (all complete frames have zero energy), or `insufficient` (no complete frames or the floored threshold is zero), the total is `null`. Valid mixed audio is `mixed`; when audio is present with no qualifying intervals, the total is `0`.
- `detected_cuts` lists shot start times detected independently for each clip, including `0`. `reference_windows` uses the source clip's cut points across all rendered clips, mapped by each clip's frame rate, comparing only the overlapping portion for shorter clips. The `signals` in each window match the studio's per-shot analysis, using each shot's own P90, an approximately 20 dB drop, and a 120 ms minimum duration. Do not use window totals for the documentation page's full-track comparison.
- Background music can mask some pauses, and camera motion or extra cuts can also cause visual motion spikes. Tone, accent, character motion, and lip sync still require judging against playback of the source video.

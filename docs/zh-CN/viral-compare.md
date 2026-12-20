# 复核视频模型实测数据

> [English](../../backend/cmd/viral-compare/README.md) · **简体中文**

在 `backend` 目录运行。需要 Go、FFmpeg 和 ffprobe。只读取本地文件，不会调用生成服务。

```sh
go run ./cmd/viral-compare source.mp4 candidate-a.mp4 candidate-b.mp4 > comparison.jsonl
```

每个文件返回一行 JSON，第一行为原片。请把不同原片分别运行。时间单位均为秒。

- 文档页的色块取自 `full_track.quiet`，总计取自 `full_track.quiet_s`。对完整的第一条音轨解码，包含片头片尾，保留编解码器补齐的采样。音频时长 `full_track.duration` 可能和视频 `duration` 略有差异。
- 对照播放器时间时优先使用 `playback_track`，缺省时沿用 `full_track`。当按播放时间戳对齐的音轨与解码音轨或视频长度相差至少 40 毫秒时，工具额外输出这一组数据。它补齐音轨晚起、提前结束的空白并截去画面结束后的声音，使用相同的低音量算法，保留原有文档数据。
- 对 8 kHz 单声道有符号 16 位音频，每 160 个采样计算一次均方值，向下取整。忽略末尾不足 20 毫秒的采样。将 N 个均方值升序排列，取从 0 开始的第 `floor(0.9 × N)` 项作为 P90。连续至少 12 帧（240 毫秒）严格低于 `floor(P90 / 126)`（约低 21 dB）才计入。
- `full_track.audio` 为 `none`（无音轨）、`silent`（完整帧能量全为零）或 `insufficient`（没有完整帧或阈值取整后为零）时，合计为 `null`。有效混音为 `mixed`，有音频但没有达标区间时，合计为 0。
- `detected_cuts` 是各片独立检测到的镜头起点，含 0。`reference_windows` 在所有成片上使用原片切点，按各自帧率定位，短片仅比较重叠部分。窗口中的 `signals` 沿用工作台逐镜分析，使用各镜自己的 P90、约 20 dB 降幅和 120 毫秒下限。请勿将窗口合计用于文档页的整轨对照。
- 背景音乐会覆盖部分停顿，镜头移动和额外切点也会造成画面运动峰值。语气、口音、人物动作和嘴形仍需结合原片回放判断。

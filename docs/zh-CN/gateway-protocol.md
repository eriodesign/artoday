# 模型网关协议

> [English](../gateway-protocol.md) · **简体中文**

Artoday 通过同一套 HTTP 协议与 AI 模型通信：客户端由 `backend/internal/rustai` 实现，服务端由内置适配网关（`backend/internal/gateway`）实现。任何实现该协议的服务均可作为引擎接入：

- **进程内网关**（默认）：随后端进程运行，将请求适配到 OpenAI 兼容 API、Google Gemini、fal.ai、Replicate 或离线 `mock` 提供方；
- **独立网关**：通过 `go run ./cmd/gateway` 启动的同一套处理程序；
- **远程网关**：任意兼容的托管服务，通过 `GATEWAY_MODE=remote` 与 `RUST_AI_BASE_URL` 指定。

除 `GET /health`、`GET /v1/public/models` 和 `GET /llms.txt` 外，所有请求均需携带 `Authorization: Bearer <key>`。请求体与响应体均为 JSON（UTF-8）。

## 错误格式

所有非 2xx 响应均采用 OpenAI 风格的错误包裹结构：

```json
{ "error": { "code": "content_policy_violation", "message": "human readable text", "type": "invalid_request_error" } }
```

| 状态码 | `code` | 含义 |
|---|---|---|
| 400 | `invalid_request` | 请求体格式错误或参数值不受支持 |
| 401 | `unauthorized` | 缺少密钥或密钥无效 |
| 402 | `max_cost_exceeded` | 模型报价超过 `max_cost_micro` |
| 404 | `model_not_found` / `job_not_found` | 未知的模型编码或任务 ID |
| 422 | `content_policy_violation` | 上游服务商拒绝了提示词或输入图片 |
| 429 | `ai_provider_rate_limited` | 上游触发限流；响应头可能带有 `Retry-After` |
| 501 | `unsupported` | 该模型或服务商未实现此操作 |
| 502 | `ai_provider_error` | 上游服务故障 |

对于可能已送达、也可能未送达上游服务商的媒体提交请求，网关必须返回**不带** `code` 的 5xx 响应；客户端随后会报告“提交状态未知”，并且绝不重复提交会产生费用的请求。

## `GET /health`

```json
{ "status": "ok", "service": "artoday-gateway", "api_version": "1" }
```

## `GET /v1/models`, `GET /v1/public/models`

返回当前密钥可见的模型目录（`/v1/public/models` 无需密钥）。

```json
{
  "object": "list",
  "data": [
    {
      "id": "gemini-2.5-flash-image",
      "code": "gemini-flash-image",
      "display_name": "Nano Banana",
      "owned_by": "google",
      "vendor": "google",
      "family": "nano-banana",
      "modality": "image",
      "is_default": true,
      "roles": ["image_default", "edit"],
      "capabilities": {
        "list": ["generate", "edit", "reference"],
        "vision": false,
        "tools": false,
        "streaming": false,
        "async_jobs": false,
        "max_reference_images": 3,
        "aspect_ratios": ["1:1", "3:4", "4:3", "9:16", "16:9"],
        "resolutions": ["1k"],
        "durations": []
      },
      "pricing": { "currency": "USD", "per_request_usd": 0.039 }
    }
  ]
}
```

- `code` 全局唯一，即客户端在 `model` 字段中发送的值。`id` 为上游模型标识，可在多个 `code` 间重复（同一模型的不同路由）。
- `modality`：`text` | `vision` | `image` | `video` | `audio`。
- `family` 将同一模型的不同路由分组；客户端会据此回退到同族的备用路由。
- `roles` 告知客户端某类任务应选用哪个模型，无需硬编码 `code`。已知角色包括：`agent`、`text_default`、`vision_default`、`image_default`、`image_fallback`、`edit`、`transfer`、`qa`、`video_default`、`text_to_video`、`image_to_video`、`video_understanding`、`audio_default`。带有 `*_default` 角色的模型同时会设置 `is_default`。
- `capabilities.list` 在存在时作为权威声明。取值包括：`tools`、`vision`、`generate`、`edit`、`reference`、`t2v`、`i2v`、`first_last_frame`、`reference_video`、`auto_size`。
- `pricing` 字段（均为可选，单位 USD）：`per_request_usd`、`per_image_tiers_usd`（`{"1k":0.04}`）、`per_second_usd`、`per_second_tiers_usd`（`{"720p":0.05}`）、`reference_per_second_tiers_usd`、`per_ref_image_usd`、`per_1000_chars_usd`、`input_per_1m_tokens_usd`、`output_per_1m_tokens_usd`。
- 视频专用能力字段：`max_reference_videos`、`max_reference_audios`、`max_reference_video_seconds`、`max_seconds`、`bill_reference_video`。`media_tool` 标记用于执行单一固定媒体操作（抠图、高清放大等）而非自由生成的模型。

## `POST /v1/chat/completions`

兼容 OpenAI Chat Completions，包括 `tools`、`tool_choice`、`response_format`、图像内容块（`{"type":"image_url","image_url":{"url":"data:…" | "https://…"}}`）以及 `stream`。

- 非流式响应需补充 `usage.cost_usd`。
- 流式响应为 `text/event-stream`，包含若干 `data: {chunk}` 行以及末尾的 `data: [DONE]`。`delta` 可携带 `content`、`reasoning_content` 和 `tool_calls`（按 `index` 增量输出）。`[DONE]` 之前的最后一个分片必须携带包含 `cost_usd` 的 `usage`。
- 分片 `id` **不能**为 `chatcmpl-<digits>` 形式；该格式会让客户端去查询结算任务。
- `model: "auto"`（或留空）会选择 `text_default` 模型。

## `POST /v1/images/generations`

```json
{
  "model": "gemini-flash-image",
  "prompt": "…",
  "aspect_ratio": "3:4",
  "resolution": "2k",
  "reference_images": ["data:image/png;base64,…", "https://…"],
  "n": 1,
  "async": true,
  "max_cost_micro": 60000,
  "response_format": "url",
  "edit_operation": "",
  "target_language": ""
}
```

客户端每次请求生成一张图片（`n` 为 1）；批量出图通过并发请求完成。`model` 可传入 `image/default`（对应 `image_default` 角色）。响应形式：

- **已完成** — 返回 `200` 并直接内联图片：
  ```json
  { "created": 1766200000, "model": "gemini-flash-image", "data": [{ "b64_json": "…" }, { "url": "https://…" }], "usage": { "cost_usd": 0.039 } }
  ```
- **已入队** — 返回 `202` 与异步任务对象：`{ "id": "job_123", "job_id": "job_123", "status": "queued", "progress": 5 }`，随后轮询 `GET /v1/jobs/{id}`。

`url` 必须能由后端在无需凭据的情况下直接拉取（http(s) 链接，或进程内网关返回的 `/storage/…` 路径）。当上游服务商返回字节数据时，优先使用 `b64_json`。

## `POST /v1/videos/generations`

```json
{
  "model": "video/default",
  "prompt": "slow push in",
  "source_image_url": "https://…",
  "end_image_url": "",
  "reference_images": [],
  "reference_videos": [],
  "reference_audios": [],
  "aspect_ratio": "9:16",
  "duration": 5,
  "resolution": "720p",
  "video_resolution": "720p",
  "generate_audio": false,
  "async": true,
  "max_cost_micro": 1000000
}
```

始终返回异步任务（`202`）。任务完成后，`output` 包含 `url`（或 `video_url`）以及可选的 `poster_url`。

## `POST /v1/audio/generations`

字段：`model`、`text`、`voice_id`、`prompt`、`audio`、`target_lang`、`emotion`、`consent`、`max_cost_micro`。返回异步任务；任务完成后，`output.url` 为生成的音频文件，音色克隆或音色设计任务还会返回 `output.voice_id`。

## `GET /v1/jobs/{id}`, `DELETE /v1/jobs/{id}`

任务 ID 的格式为 `job_<digits>`。

```json
{
  "id": "job_123",
  "job_id": "123",
  "status": "queued | running | succeeded | failed | cancelled",
  "stage": "queued | generating | uploading",
  "progress": 40,
  "modality": "video",
  "model": "fal-kling-i2v",
  "output": { "url": "https://…", "poster_url": null },
  "data": [{ "b64_json": "…" }],
  "cost_usd": 0.28,
  "error": { "code": "content_policy_violation", "message": "…" }
}
```

- 图像任务将结果放入 `data`（结构与同步响应一致）。
- `DELETE` 仅取消尚未送达上游服务商的任务并返回 `{"status":"cancelled"}`；否则原样返回任务对象。
- 失败的任务会设置 `status: "failed"` 与 `error`；`cost_usd: 0` 表示未扣费。

## `GET /v1/account/balance`

```json
{ "object": "account.balance", "available_usd": "12.50", "available_micro": 12500000 }
```

内置网关不计量用量，返回一个较大的常量。

## 可选端点

- `GET /v1/account/receipts` — 用于账单对账的结算记录（仅托管网关支持）。
- `POST /v1/data/query` — 结构化数据源查询（仅托管网关支持；内置网关返回 501）。
- `GET /llms.txt` — 旧版纯文本模型目录，仅在 `/v1/models` 为空时读取。

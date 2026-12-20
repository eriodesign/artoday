# Model gateway protocol

> **English** · [简体中文](zh-CN/gateway-protocol.md)

Artoday talks to AI models through one HTTP protocol, implemented on the client side by
`backend/internal/rustai` and on the server side by the built-in adapter gateway
(`backend/internal/gateway`). Any service that speaks this protocol can be used as the engine:

- **in-process gateway** (default): runs inside the backend and adapts requests to OpenAI-compatible
  APIs, Google Gemini, fal.ai, Replicate, or the offline `mock` provider;
- **standalone gateway**: the same handler started with `go run ./cmd/gateway`;
- **remote gateway**: any compatible hosted service, selected with `GATEWAY_MODE=remote` and `RUST_AI_BASE_URL`.

All requests carry `Authorization: Bearer <key>` except `GET /health`, `GET /v1/public/models`
and `GET /llms.txt`. Bodies are JSON (UTF-8).

## Errors

Every non-2xx response uses the OpenAI-style envelope:

```json
{ "error": { "code": "content_policy_violation", "message": "human readable text", "type": "invalid_request_error" } }
```

| Status | `code` | Meaning |
|---|---|---|
| 400 | `invalid_request` | Malformed body or unsupported parameter value |
| 401 | `unauthorized` | Missing or wrong key |
| 402 | `max_cost_exceeded` | The model's quoted price is above `max_cost_micro` |
| 404 | `model_not_found` / `job_not_found` | Unknown model code or job id |
| 422 | `content_policy_violation` | The provider refused the prompt or an input image |
| 429 | `ai_provider_rate_limited` | Upstream rate limit; `Retry-After` may be set |
| 501 | `unsupported` | The model or provider does not implement this operation |
| 502 | `ai_provider_error` | Upstream failure |

A media submission that may or may not have reached the provider must answer 5xx **without** a
`code`; the client then reports "submission unknown" and never re-submits a billable request.

## `GET /health`

```json
{ "status": "ok", "service": "artoday-gateway", "api_version": "1" }
```

## `GET /v1/models`, `GET /v1/public/models`

Returns the catalog visible to the key (`/v1/public/models` needs no key).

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

- `code` is unique and is what clients send as `model`. `id` is the upstream identifier and may repeat
  across codes (two routes to the same model).
- `modality`: `text` | `vision` | `image` | `video` | `audio`.
- `family` groups routes of the same model; clients use it to fall back to a sibling route.
- `roles` tell the client which model to use for a job without hard-coding codes. Known roles:
  `agent`, `text_default`, `vision_default`, `image_default`, `image_fallback`, `edit`,
  `transfer`, `qa`, `video_default`, `text_to_video`, `image_to_video`, `video_understanding`,
  `audio_default`. A model with a `*_default` role also sets `is_default`.
- `capabilities.list` is authoritative when present. Values: `tools`, `vision`, `generate`, `edit`,
  `reference`, `t2v`, `i2v`, `first_last_frame`, `reference_video`, `auto_size`.
- `pricing` fields (all optional, USD): `per_request_usd`, `per_image_tiers_usd` (`{"1k":0.04}`),
  `per_second_usd`, `per_second_tiers_usd` (`{"720p":0.05}`), `reference_per_second_tiers_usd`,
  `per_ref_image_usd`, `per_1000_chars_usd`, `input_per_1m_tokens_usd`, `output_per_1m_tokens_usd`.
- Video-only capability fields: `max_reference_videos`, `max_reference_audios`,
  `max_reference_video_seconds`, `max_seconds`, `bill_reference_video`. `media_tool` marks a model
  that implements one fixed media operation (cutout, upscale…) rather than free generation.

## `POST /v1/chat/completions`

OpenAI Chat Completions, including `tools`, `tool_choice`, `response_format`, image parts
(`{"type":"image_url","image_url":{"url":"data:…" | "https://…"}}`) and `stream`.

- Non-streaming responses add `usage.cost_usd`.
- Streaming responses are `text/event-stream` with `data: {chunk}` lines and a final `data: [DONE]`.
  `delta` may carry `content`, `reasoning_content` and `tool_calls` (incremental, by `index`).
  The last chunk before `[DONE]` must carry `usage` with `cost_usd`.
- Chunk `id` must **not** be `chatcmpl-<digits>`; that form asks the client to look up a settlement job.
- `model: "auto"` (or empty) selects the `text_default` model.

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

The client sends one image per request (`n` is 1); batches are parallel requests.
`model` may be `image/default` (the `image_default` role). Responses:

- **finished** — `200` with images inline:
  ```json
  { "created": 1766200000, "model": "gemini-flash-image", "data": [{ "b64_json": "…" }, { "url": "https://…" }], "usage": { "cost_usd": 0.039 } }
  ```
- **queued** — `202` with a job: `{ "id": "job_123", "job_id": "job_123", "status": "queued", "progress": 5 }`,
  then poll `GET /v1/jobs/{id}`.

`url` must be fetchable by the backend without credentials (http(s) or a `/storage/…` path when
the gateway runs in-process). Prefer `b64_json` when the provider returns bytes.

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

Always answered with a job (`202`). The finished job's `output` carries `url` (or `video_url`)
and optional `poster_url`.

## `POST /v1/audio/generations`

Fields: `model`, `text`, `voice_id`, `prompt`, `audio`, `target_lang`, `emotion`, `consent`,
`max_cost_micro`. Answered with a job; the finished job's `output.url` is the audio file and
`output.voice_id` is set for voice cloning/design.

## `GET /v1/jobs/{id}`, `DELETE /v1/jobs/{id}`

Job ids have the form `job_<digits>`.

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

- Image jobs put results in `data` (same shape as the synchronous response).
- `DELETE` cancels only a job that has not reached the provider and then answers
  `{"status":"cancelled"}`; otherwise it returns the job unchanged.
- A failed job sets `status: "failed"` and `error`; `cost_usd: 0` means nothing was charged.

## `GET /v1/account/balance`

```json
{ "object": "account.balance", "available_usd": "12.50", "available_micro": 12500000 }
```

The built-in gateway does not meter usage and returns a large constant.

## Optional endpoints

- `GET /v1/account/receipts` — settlement records for billing reconciliation (hosted gateways only).
- `POST /v1/data/query` — structured data sources (hosted gateways only; the built-in gateway answers 501).
- `GET /llms.txt` — legacy text catalog, only read when `/v1/models` is empty.

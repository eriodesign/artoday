# AI providers

> **English** · [简体中文](zh-CN/providers.md)

Artoday talks to models through one protocol ([gateway-protocol.md](gateway-protocol.md)). There are
three ways to connect them:

1. **SuanXi, the default** — set `SUANXI_API_KEY` (get a key at <https://suanxi.app>). One key
   covers the text, vision, image, video and audio models of the SuanXi gateway, including the routes
   Artoday's apps are tuned for. The server then talks to `https://api.suanxi.app` directly.
2. **Your own provider keys** — the built-in gateway (`backend/internal/gateway`), running inside the
   backend, serves OpenAI-compatible APIs, Google Gemini, fal.ai and Replicate (below).
3. **No key** — the offline demo provider.

## SuanXi

```bash
SUANXI_API_KEY=sx-…
```

The interface keeps a neutral service label. Credits follow `CREDITS_MODE` (default `off` for your own key). `RUST_AI_BASE_URL` points the same
setup at another gateway that speaks the protocol.

## Demo mode (no keys)

With no provider key set, the gateway serves an offline **mock** provider: chat and agent planning,
placeholder images (edits are derived from your input image), short sample videos and silent audio.
Demo responses do not call paid models. Remote imports and other network features still require connectivity. To include or disable demo models use `GATEWAY_MOCK=on|off` (default `auto`: on only when no other provider is enabled).

## Provider keys

Set any combination; a provider is enabled when its key is set.

| Variable | Provider | What it adds |
|---|---|---|
| `GEMINI_API_KEY` | Google Gemini API | Agent and vision (Gemini Flash), images (Nano Banana, Nano Banana Pro), video (Veo 3.1 Fast) |
| `OPENAI_API_KEY` | OpenAI | Agent and vision (GPT), images (GPT Image) |
| `OPENAI_BASE_URL` | any OpenAI-compatible server | Point the OpenAI provider at OpenRouter, LiteLLM, vLLM or Ollama (`http://localhost:11434/v1`) |
| `FAL_KEY` | fal.ai | Images (FLUX, Nano Banana edit), video (Kling image-to-video and text-to-video) |
| `REPLICATE_API_TOKEN` | Replicate | Images (FLUX schnell, FLUX Kontext edit), video (Kling) |

A single `GEMINI_API_KEY` covers every modality the app needs. Models whose provider has no key are
not listed in the app.

Upstream model ids can be changed without editing files:

| Variable | Default |
|---|---|
| `GEMINI_TEXT_MODEL` | `gemini-2.5-flash` |
| `GEMINI_IMAGE_MODEL` | `gemini-2.5-flash-image` |
| `GEMINI_PRO_IMAGE_MODEL` | `gemini-3-pro-image-preview` |
| `GEMINI_VIDEO_MODEL` | `veo-3.1-fast-generate-preview` |
| `OPENAI_TEXT_MODEL` | `gpt-5-mini` (on OpenRouter e.g. `anthropic/claude-sonnet-4.5`) |
| `OPENAI_IMAGE_MODEL` | `gpt-image-1`; set `off` for servers without an image API (OpenRouter, Ollama) |

## Which model does what

The app never hard-codes model ids. It asks the catalog for a **role**: `agent` (tool-calling
planner), `text_default`, `vision_default`, `image_default`, `edit` (in-place edits, best first),
`transfer`, `qa`, `video_default`, `text_to_video`, `image_to_video`, `audio_default`. When several
enabled models share a role, the first one in the registry wins. Override per role:

```bash
GATEWAY_ROLES=agent=openai-chat,edit=gemini-pro-image
```

Video requests pick `image_to_video` when a first frame is given and `text_to_video` otherwise;
durations and aspect ratios snap to the nearest value the chosen model supports.

## Adding or changing models

The built-in registry is [`models.yaml`](../backend/internal/gateway/catalog/models.yaml). Put
overrides in your own file and set `GATEWAY_MODELS_FILE=/path/models.yaml`: entries with the same
`code` replace built-in ones, new codes are added, `disabled: true` removes one.

fal and Replicate models need no code, only a template that maps the request onto the model's input:

```yaml
models:
  - code: fal-seedream
    provider: fal
    upstream: fal-ai/bytedance/seedream/v4/text-to-image
    modality: image
    family: seedream
    display_name: Seedream 4
    capabilities: [generate]
    aspect_ratios: ["1:1", "3:4", "9:16", "16:9"]
    input: {prompt: $prompt, image_size: "$aspect_ratio|fal_size", num_images: 1}
    output: images[].url
    roles: [image_default]
    pricing: {per_request: 0.03}
```

Template variables: `$prompt`, `$negative_prompt`, `$image_url` (first reference or first frame),
`$image_urls`, `$source_image_url`, `$end_image_url`, `$aspect_ratio`, `$resolution`, `$duration`.
Filters: `|string`, `|int`, `|upper`, `|lower`, `|fal_size`. Empty values are left out. `output` is
a dotted path to the result URLs (`images[].url`, `video.url`); Replicate's plain output needs none.

Prices in the registry only drive cost estimates and budgets; providers bill your account directly.
Model ids and prices change often — check them before relying on the estimates.

## Credits

Self-hosted servers start with `CREDITS_MODE=off`. Set `track` to record usage per user, or
`enforce` to require credits before each model call (grant them with `go run ./cmd/credits`).
Enforce mode also requires `AUTH_MODE=jwt`. Without enforcement, anyone who can sign in spends your
provider credits — set `REGISTER_INVITE_CODE` on public instances.

## Running the gateway elsewhere

- `GATEWAY_MODE=remote` with `RUST_AI_BASE_URL` and `RUST_AI_API_KEY` makes the backend use another
  gateway that speaks the protocol (for example a hosted one) instead of the built-in one.
- `go run ./cmd/gateway` serves the built-in gateway on its own port (`GATEWAY_ADDR`, default
  `127.0.0.1:8800`). Set `GATEWAY_API_KEYS` before exposing it; produced files are served at
  `GATEWAY_PUBLIC_URL/v1/files/…` from `GATEWAY_DATA_DIR`.

## Not yet supported by the built-in providers

Speech, lip-sync and dubbing; video understanding with audio (`video_understanding`); structured
data sources (`/v1/data/query`); the dedicated media tools (cutout, upscale, watermark removal).
These features show as unavailable unless the backend uses a remote gateway that provides them.

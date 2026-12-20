# AI 模型服务商

> [English](../providers.md) · **简体中文**

Artoday 通过同一套协议（[gateway-protocol.md](gateway-protocol.md)）调用模型，有三种接入方式：

1. **算汐（SuanXi，默认）** — 设置 `SUANXI_API_KEY`（前往 <https://suanxi.app> 获取密钥）。单个密钥即可覆盖算汐网关中的文本、视觉、图像、视频和音频模型，包括 Artoday 各应用专门调优过的路由。配置后服务端将直接与 `https://api.suanxi.app` 通信。
2. **自备服务商密钥** — 随后端一起运行的内置网关（`backend/internal/gateway`）支持 OpenAI 兼容 API、Google Gemini、fal.ai 和 Replicate（见下文）。
3. **无密钥** — 使用离线演示提供方。

## 算汐（SuanXi）

```bash
SUANXI_API_KEY=sx-…
```

界面会保持中性的服务标签。积分遵循 `CREDITS_MODE`（使用自有密钥时默认为 `off`）。`RUST_AI_BASE_URL` 可将同一配置指向其他实现该协议的网关。

## 演示模式（无密钥）

未配置任何服务商密钥时，网关会启用离线的 **mock** 提供方：支持对话与助手策划、占位图片（图片编辑会基于你的输入原图生成派生结果）、示例短视频与静音音频。演示响应不会调用付费模型。远程导入及其他联网功能仍需要网络连接。可使用 `GATEWAY_MOCK=on|off` 显式启用或禁用演示模型（默认 `auto`：仅在未启用其他服务商时自动开启）。

## 服务商密钥

可任意组合配置；只要设置了对应密钥，该服务商就会启用。

| 环境变量 | 服务商 | 新增能力 |
|---|---|---|
| `GEMINI_API_KEY` | Google Gemini API | 助手与视觉（Gemini Flash）、图像（Nano Banana、Nano Banana Pro）、视频（Veo 3.1 Fast） |
| `OPENAI_API_KEY` | OpenAI | 助手与视觉（GPT）、图像（GPT Image） |
| `OPENAI_BASE_URL` | 任意 OpenAI 兼容服务端 | 将 OpenAI 服务商指向 OpenRouter、LiteLLM、vLLM 或 Ollama（`http://localhost:11434/v1`） |
| `FAL_KEY` | fal.ai | 图像（FLUX、Nano Banana 编辑）、视频（Kling 图生视频与文生视频） |
| `REPLICATE_API_TOKEN` | Replicate | 图像（FLUX schnell、FLUX Kontext 编辑）、视频（Kling） |

仅配置一个 `GEMINI_API_KEY` 即可覆盖应用所需的全部模态。未配置密钥的服务商对应模型不会在应用中列出。

无需编辑配置文件即可修改上游模型 ID：

| 环境变量 | 默认值 |
|---|---|
| `GEMINI_TEXT_MODEL` | `gemini-2.5-flash` |
| `GEMINI_IMAGE_MODEL` | `gemini-2.5-flash-image` |
| `GEMINI_PRO_IMAGE_MODEL` | `gemini-3-pro-image-preview` |
| `GEMINI_VIDEO_MODEL` | `veo-3.1-fast-generate-preview` |
| `OPENAI_TEXT_MODEL` | `gpt-5-mini`（在 OpenRouter 上例如 `anthropic/claude-sonnet-4.5`） |
| `OPENAI_IMAGE_MODEL` | `gpt-image-1`；对于不提供图像 API 的服务端（OpenRouter、Ollama），请设为 `off` |

## 模型职责与角色

应用从不硬编码模型 ID，而是向模型目录按**角色（role）**请求：`agent`（支持工具调用的策划助手）、`text_default`、`vision_default`、`image_default`、`edit`（原图编辑，按优先级排序）、`transfer`、`qa`、`video_default`、`text_to_video`、`image_to_video`、`audio_default`。当多个已启用模型共享同一角色时，注册表中排在最前的优先选用。可按角色覆盖：

```bash
GATEWAY_ROLES=agent=openai-chat,edit=gemini-pro-image
```

视频请求在提供首帧图时选择 `image_to_video`，否则选择 `text_to_video`；时长和宽高比会自动对齐到所选模型支持的最接近值。

## 新增或修改模型

内置注册表位于 [`models.yaml`](../../backend/internal/gateway/catalog/models.yaml)。可将覆盖项放入自定义文件并设置 `GATEWAY_MODELS_FILE=/path/models.yaml`：相同 `code` 的条目会替换内置条目，新 `code` 会被新增，设置 `disabled: true` 可移除对应条目。

接入 fal 和 Replicate 模型无需编写代码，只需提供将请求映射到模型输入的模板：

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

模板变量：`$prompt`、`$negative_prompt`、`$image_url`（首张参考图或首帧图）、`$image_urls`、`$source_image_url`、`$end_image_url`、`$aspect_ratio`、`$resolution`、`$duration`。过滤器：`|string`、`|int`、`|upper`、`|lower`、`|fal_size`。空值会被自动省略。`output` 是指向结果 URL 的点分路径（如 `images[].url`、`video.url`）；Replicate 直接返回结果链接时无需设置。

注册表中的价格仅用于成本预估与预算控制，实际费用由各服务商直接向你的账户结算。模型 ID 与价格变动频繁，依赖预估数据前请先核实。

## 积分

自托管服务默认以 `CREDITS_MODE=off` 启动。设为 `track` 可按用户记录用量，设为 `enforce` 则在每次模型调用前校验积分（可使用 `go run ./cmd/credits` 发放积分）。`enforce` 模式同时要求启用 `AUTH_MODE=jwt`。未启用强制校验时，任何能登录的用户都会消耗你的服务商额度——公开部署的实例请设置 `REGISTER_INVITE_CODE`。

## 独立或远程运行网关

- 设置 `GATEWAY_MODE=remote` 并配置 `RUST_AI_BASE_URL` 与 `RUST_AI_API_KEY`，可让后端使用其他实现该协议的网关（例如托管网关）代替内置网关。
- 运行 `go run ./cmd/gateway` 可在独立端口启动内置网关（`GATEWAY_ADDR`，默认 `127.0.0.1:8800`）。对外暴露前请先设置 `GATEWAY_API_KEYS`；生成的文件会从 `GATEWAY_DATA_DIR` 通过 `GATEWAY_PUBLIC_URL/v1/files/…` 提供服务。

## 内置服务商暂不支持的功能

语音合成、口型同步与配音；含音频的视频理解（`video_understanding`）；结构化数据源（`/v1/data/query`）；以及专用媒体工具（抠图、高清放大、去水印）。除非后端连接到提供这些能力的远程网关，否则这些功能会显示为不可用。

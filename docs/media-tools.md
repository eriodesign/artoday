# Creator Media Tools

> **English** · [简体中文](zh-CN/media-tools.md)

## Activation Order

1. Confirm that the SuanXi API key used by Creator has the required tools and general image models enabled. Configure `RUST_AI_BASE_URL` on the Creator backend. Set the platform-dedicated key in Creator BM at `/bm/engine`, and enable `CREDITS_MODE=enforce` in production. Users purchase and spend credits. Never place provider keys in frontend code or route configuration.
2. When deploying the Creator backend, run `2026_12_13_000042_media_routes.sql` through the project migration workflow to create `ai_media_routes` while preserving existing models, credits, jobs, and assets. Operations without a configured row use built-in recommended defaults.
3. Open BM's **Media Tools** page (`/bm/media-tools`), refresh the catalog, and configure each operation's primary and fallback models, resolution, per-run USD cap, and applicable supplementary instructions. Loading recommended values does not take effect until saved. Changes are logged in the admin audit log.
4. Sign in with a regular account, go to **App Center → Media Tools** (`/apps/tools`), upload owned or authorized assets, check the auto-updating estimated credits on the **Start Processing** button, and click once to submit. View outputs in the Task Center. First test normal runs, disabled routes, over-cap rejections, failure refunds, and asset ownership with a test key before opening the tools.

## Routing Rules

BM configures only the 12 image tools and 4 video tools in the Media Tools workbench. The workbench lists available tools and resolutions based on the platform key. Administrators use the same platform catalog; when no platform key is configured, the server's `RUST_AI_CATALOG_KEY` can preview a read-only catalog. Read-only keys never participate in user generations. After SuanXi changes pricing or permissions, the BM catalog can be refreshed manually; client-side caches remain valid for up to about 5 minutes. SuanXi still checks permissions and fees at request time.

| Purpose | Recommended Starting Point | Configurable Options |
| --- | --- | --- |
| Cutout, White Background, Solid Background, Standardize | Dedicated cutout model | Background color, square side length, and padding are processed locally. Missing transparency or a completely empty foreground returns an error |
| HD Upscale, Remove Watermark, Remove Text | Corresponding native models | Upscale lets you pick enabled tiers. Remove Watermark can also switch to a generative model, which requires choosing a resolution |
| Erase, Inpaint | Eraser, FLUX Fill | Paint a white selection mask. Inpaint requires instructions. Pixels outside the mask use the original pixels |
| Virtual Try-On | Bria, fallback Nano Banana | Upload the person photo first, then 1–3 distinct garment images |
| Image Translation | GPT Image Flare | Can switch to a native translation model. Select the target language and verify packaging text and trademarks |
| Product Scene | Seedream Flash, fallback Nano Banana | Add scene and fidelity instructions |
| Video Enhance, Remove Watermark, Swap Background, Erase | Corresponding native video models | One MP4 per run, with optional background image or target erase object. Standard non-chunked video cap is 20 MiB; billed duration rounds up with a 3-second minimum |

- Workbench operations request dedicated routes via `args.media_tool`. `market_app` on apps, canvases, and templates only tags origin. Legacy app routes retained in the database do not appear in BM and do not participate in quoting.
- Apps follow node configuration. An explicitly specified model takes priority, followed by personal node settings, personal category settings, platform node settings, platform category settings, and finally the engine. BM's **Models and pricing** shows the default invoked model and its source; **Model & Node Defaults** adjusts platform settings.
- Choosing a model ID follows authorized channel priority order; choosing a specific `code` pins the route. To pin primary and fallback order, enter two different `code` values. Retired, unauthorized, disabled, public-reference-price-only routes, and routes not meeting tier, reference-image count, or budget requirements are excluded. Dedicated tools do not appear in the general image-model picker.
- The per-run cap is in USD, where `0` means no additional cap. Images are billed per output and videos per full clip. Among eligible primary and fallback routes, the higher quote is reserved. Workbench confirmation writes each item's quoted cap into the job, rechecks it during execution, and sends the micro-USD cap when submitting to SuanXi. If a price increase after quoting leaves no eligible route, re-quote and confirm again.
- The fallback route is considered only when no primary route is available or an eligible terminal failure occurs. Policy rejections, permission errors, cancellations, and timeouts are never resubmitted. When the primary route succeeds, settlement uses only the actual cost. Provider invoices and internal credits are reconciled separately.
- Standard batch processing supports up to 12 source images. Images must be PNG, JPEG, or WebP, up to 20 MiB per file. Combined sizes of multiple large images are also subject to gateway and reverse-proxy request body limits. Switching tools mid-operation clears the current form.

## Acceptance Record

In an isolated MySQL and Redis environment, the job pipelines for all 16 tools were verified using simulated upstream routes and storage. Coverage included 3.1-second video billed as 4 seconds, rejection after lowering the budget, primary-route failure refunds, fallback success settlement, and halting on policy rejection. Simulated results validate program logic only. Real image quality, latency, upstream billing, and provider availability must be verified separately.

## Deployment Initialization

Run `go run ./cmd/media-init` in the backend directory to validate recommended settings and existing enabled routes against quotes for the platform account executing generations. Without a platform key configured, the read-only catalog is used for preview only. After checking prices, model codes, and authorizations, run `go run ./cmd/media-init -apply` to write missing entries and a deployment log in a single transaction. Existing entries—including disabled ones—are preserved. Newly created tools use model IDs from the catalog with a default per-run cap of `0`. Existing entries must be edited individually in BM. Setting `0` only disables the route's extra cap; user-confirmed quotes and available credits are still verified.

## Media Workbench Output Aspect Ratios

Each `media:*` processing node defaults `args.output_aspect` to `original`, reading each source image's dimensions individually in batches. Supported options are `1:1`, `3:4`, `4:3`, `9:16`, `16:9`, `4:5`, `5:4`, `2:3`, and `3:2`. Standardize uses output long edge and padding. Generative routes request a supported aspect ratio and proportionally fit the output into the target aspect ratio, padding edges when needed. Cutout preserves transparent padding. Video processing requires the service process to call `ffprobe` and `ffmpeg` with `libx264`; matching aspect ratios pass through the original video stream directly, and conversions round dimensions to even pixel counts.

The workbench reads `unit_prices` directly from the tool catalog. Images multiply unit price by image count, Virtual Try-On defaults to one garment image, and videos display the 3-second minimum starting price. Videos longer than 3 seconds call `dry_run` when reading duration or changing resolution to obtain `estimate.credits` and `estimate.total_usd`. Selection masks are uploaded only on submission and do not affect pricing. Submission sets `max_cost_usd` to the current quote's `total_usd`; if prices rise, reconfirmation is required.

The default upstream URL is `https://api.suanxi.app`. It can be overridden with `RUST_AI_BASE_URL`, and the client uniformly appends `/v1`. Catalog lookups, account quoting, and actual generations all share the same upstream.

### Apps and Original Image Aspect Ratios

Apps with source images default to matching the source image (`aspect_ratio: auto`; per-image editing also accepts omitting this field), while text-to-image defaults to `3:4`. Per-image edits compute per source image, and multi-reference generations compute from the first reference image. When an in-place edit encounters an aspect ratio unsupported by the model, temporary padding is applied first and the corresponding edges are removed at the output resolution. Specifying another aspect ratio may pad or recompose the image. Matching the original image preserves aspect ratio without guaranteeing identical pixel alignment, fine details, or resolution in the model output.

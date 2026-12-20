# Background Jobs and Asynchronous Execution

> **English** · [简体中文](zh-CN/async-worker.md)

## Go Canvas Background Jobs

The current canvas connects to SuanXi through the [canvas node job API](api.md#canvas-node-background-jobs). Startup automatically executes `2026_12_14_000050_canvas_jobs.sql`, adding `ai_canvas_jobs` and `ai_canvas_job_events`. Job IDs include the user and project, and duplicate IDs are deduplicated by the database primary key. Events are replayed in sequence order, returning up to 100 entries per query. Jobs and events contain user content and must enforce the same access control as project data.

Creator refreshes job heartbeats every 12 seconds and checks for orphaned and expired jobs every minute. Redis handles fast stop notifications and compatibility with legacy records. Legacy short leases are renewed via an atomic Lua script compatible with Redis 5. During a Redis outage, newly registered jobs can still be read from MySQL. New submissions must verify whether an earlier job exists, returning 503 if existence cannot be confirmed.

Once SuanXi returns a job ID, Creator polls only that job. Network blips, rate limits, and transient service errors trigger polling retries with backoff. Explicit stops and page disconnects are handled separately. When a 499 occurs, first align request duration, service logs, and the gateway job ID to verify whether the browser, proxy, or backend service initiated the disconnect.

### Automatic Image Fallback

- Text-to-image and reference-image edits using the automatic model read primary and fallback pricing and capabilities through the same BM platform key. Explicitly selected models, standalone specialized tools, and mask operations are not resent across models. Normal batch jobs handle failures only for the individual failing image.
- The primary model GPT Image 2.6 Sunburst supports up to 16 reference images. The fallback model Nano Banana 3 supports up to 14 reference images. Fallback is skipped when the reference count exceeds the fallback limit, pricing for the requested resolution is missing, the cost exceeds the request's explicit fee cap, or the fallback is disabled in BM.
- Switching is allowed only when the original job ID, model, and modality all match, the status is `failed`, `cost_usd` is zero, and `error.fallback_allowed` is true. SuanXi sets this flag after verifying that charges and refunds net to zero. Only missing-image outputs, explicit model unavailability, and terminal rate limits are handled. Policy rejections, unknown outcomes, dropped connections, timeouts, explicit stops, and already-billed jobs never trigger fallback.
- The canvas keeps the same job ID and links both the primary and fallback SuanXi job IDs. Original inputs are reused, and at most one switch is performed. User billing is capped by the first model's multiplier and quote, with the platform absorbing any excess difference. The SuanXi ledger retains actual settlement. When a user explicitly chooses Nano Banana 3, it settles at its own price.

## Team App Jobs

[Team Work](team-work.md) reuses Go `flowrun`, `ai_flow_runs`, and personal credit ledgers. `POST /api/flow-runs` first validates the team, work permissions, instance, source, and assets. Actual submission re-verifies permissions and the draft revision inside the job-creation transaction and binds an immutable submitted version. Duplicate `client_request_id` values within the same user and workspace reuse the already-submitted job. When confirming a teammate's pending copy, the preceding job must belong to the same work instance and an allowed branch, and the confirming user covers the cost of the new job.

- [Targeted rerun](../backend/internal/flowrun/work_target.go) trims the execution graph by the original result's row index, output slot, and required upstream steps. Quoting and execution share the same filtered graph. Reruns create a new job without modifying the payer or outputs of the old job.
- [Result synchronization](../backend/internal/collab/runs.go) scans every 2 seconds for finalized team runs where `work_synced_at IS NULL`; reading run details can also trigger catch-up sync. It locks both the work and the run, and in one transaction generates the result version, processes events, and marks sync complete. Restarts or concurrent multi-instance processing will not resubmit generations. `awaiting_copy` resumes after confirmation; intermediate steps such as copy planning and visual QA do not count as deliverable results.
- Non-conflicting results merge by logical position. Outputs that overlap the current version, come from an author who no longer has edit permission, are under review, or are explicit proposals remain proposals. Failed jobs can preserve already-succeeded sub-items. New results require re-review, while unchanged approved items retain their decisions. Archived and finalized deliverable manifests are pinned to `delivery_id`.
- When troubleshooting, first check `team_id / work_id / work_version_id / parent_run_id / target_output_id`, job status, and `work_synced_at`. Catch-up sync only processes existing jobs to avoid re-invoking paid generation.

## Legacy Redis Queue (Removed)

Earlier PHP backends used `LPUSH` to push `/api/ai/generate-image` and similar requests into Redis queues `ai:queue:*` when `AI_ASYNC=true`, where an independent Python worker consumed them and wrote results back to `ai_prompt_runs`, while the frontend polled `GET /api/ai/runs/{id}`. The current Go backend no longer uses that queue; `AI_ASYNC` has no effect, and `/api/ai/*` executes synchronously while still recording `ai_prompt_runs`. The Python worker is not in the public repository. Canvas, app, and team jobs use the node background jobs and `internal/flowrun` described above, with no separate worker required.

## Storyboard and App Jobs

Storyboard planning continues to use agent tools. Confirmed first frames are submitted sequentially to the `generate_video` node in Go `flowrun`. Each batch supports up to 12 shots, and the Task Center can track progress after the canvas is closed. The browser performs final assembly. Pinned form skills store `slug`, `version`, and `instructions`; on the server side, those instructions are appended to generation steps after per-item parameter overrides and upstream text expansion. This mechanism freezes only the instruction text and does not load other live Skill settings.

### Storyboard Stitching

The Go workflow runner executes `concat_video` with a separate limit of 2 concurrent FFmpeg stitching jobs. The runtime environment requires `ffmpeg` and `ffprobe` on `PATH` with support for `libx264`, `AAC`, `concat`, `apad`, and `anullsrc`. Restart the backend after installation; Docker deployments must rebuild the image. The `clips` list enters a single task in order without fanout. It reads only the caller's own local MP4/WebM files: 2–12 clips, up to 60 seconds each, totaling no more than 180 seconds and 512 MiB. Output is MP4 at 30 fps matching the first clip's aspect ratio with a 1280 px long edge, inserting silent audio when an audio track is missing. Timeout is 5 minutes and output is capped at 100 MB. In a full environment, run `go test ./internal/flowrun -run TestJoinMedia -v` to check audio tracks, duration, and order.

## Real-Time Progress in Go Workflows

Current app workflows are scheduled by Go's `internal/flowrun`. The following behaviors apply to `/api/flow-runs`.

Nodes in the same batch whose dependencies are satisfied run concurrently. Each account can execute up to 2 workflows concurrently, plus 10 queued slots. Each workflow processes up to 3 items concurrently, and each item can run multiple nodes in parallel. Serial dependencies, confirmation steps, budgets, and per-account rate limits still apply.

Workflow list queries batch-fetch preview images and queue positions for the returned runs; detail queries batch-fetch steps per run. Polling releases the connection held by the previous result set before reading the next batch of data.

Workflows use independent progress records per node. The scheduler handles each completion notification sequentially: saving the step result, clearing its active record, and settling that step before processing the next set of graph dependencies, retries, and final outputs. See [API](api.md) for how progress snapshots merge with historical results.

## Media Generation Concurrency and Memory

The Go service defaults `AI_MEDIA_CONCURRENCY` to 400; non-positive values fall back to the default. Restart the service after modifying it—the startup log prints the effective value. App workflows, the canvas, and direct tools share the same model client. Each image and each video holds one slot from request submission until async polling finishes, fails, or is canceled. Requests queue when full; canceling while queued never submits to the gateway. Model catalog lookups coalesce concurrent requests per credential. First polls are staggered around 2 seconds to reduce burst traffic.

- This cap is in-flight requests per service process. Across multiple instances, total concurrency scales with instance count and must account for gateway account quotas, requests per minute, file descriptors, network bandwidth, and host memory. The database connection pool does not scale with model concurrency.
- Prompt-only requests and directly passed remote URLs require no inlined files. Canvas and workflow tools share a 192 MiB input budget estimated from Base64 sizes of local files. A single job exceeding the budget can run exclusively using the budget. This estimate excludes JSON copies, decoding, TLS buffers, or OS page cache.
- Input conversion, download-to-disk, output aspect-ratio validation, and local pixel processing are each controlled separately at up to 4 concurrent operations. Video transcoding, stitching, and panorama projection each have an independent limit of 2 concurrent operations. A single 3840 × 2160 RGBA pixel buffer takes approximately 31.6 MiB.

### Local Verification

Use a disposable local MySQL test database under `backend/`. Tests run migrations automatically, and the database name must start with `creator_test_`. A process file-descriptor limit of at least 2048 is recommended. The command below simulates the upstream over loopback HTTPS and requires no model key.

```sh
ARTODAY_LOAD_TEST=1 DB_DATABASE=creator_test_media go test -count=1 -v -run '^TestMediaConcurrency400$' ./internal/flowrun
```

10 test accounts each submit 2 workflows simultaneously, with 20 independent image-generation nodes per workflow. Memory is sampled while 400 HTTPS polls are simultaneously in flight, followed by verification of queued cancellations, video backfill slots, and persistence of all 400 steps. Go heap and RSS include the in-process mock gateway, excluding external MySQL, real image transfers, and model inference. Do not use memory readings from a `-race` run for capacity sizing.

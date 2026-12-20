# Artoday Canvas MCP

> **English** · [简体中文](../docs/zh-CN/mcp.md)

## Connecting an Assistant

1. Open MCP from the top-right corner of the canvas. By default, authorization is scoped to the current canvas only; you can also choose "Entire Workspace". Opening MCP from "My Projects" uses the current workspace.
2. When choosing a client for the first time, the name is optional. To add a separate authorization for the same client, enter a distinct name. Click "Copy Connection Instructions" and send the full instructions to this trusted assistant. It uses the local connector according to the [installation guide](../frontend/public/mcp.txt). If copying fails, retry or copy manually. The instructions contain authorization credentials—do not share them publicly.
3. Keep a logged-in Artoday tab open and allow local network access. You may close the modal. Reopen MCP to check whether the status is "Connected", "Active", or "Offline". To connect another assistant, click "Add Assistant".
4. Workspace authorizations last up to 365 days and never exceed the expiration time of the current workspace authorization. Authorizations for the same client are grouped together; expand the group and click "…" next to an assistant to view its expiration, re-authorize and copy new instructions, or revoke only that assistant. Assistants can reconnect after restarts. Legacy shared authorizations remain supported.
5. Current-canvas-only connections end when you refresh or leave the canvas. A single browser tab uses one authorization scope at a time. To end the current canvas connection or revoke all authorizations for this workspace in the current environment, use the "…" menu at the bottom. Paid jobs that have already been submitted are not cancelled automatically.

## First-Time Setup and Reconnection

After verifying the SHA-256 checksum of the single-file connector served from the same origin, the assistant registers a user-level STDIO server. If the tool list has not refreshed yet, it can connect directly in the current conversation using Node.js 22+. The commands below assume `FILE` points to the verified file and `CODE` was safely obtained from the connection instructions.

```sh
export ARTODAY_ORIGIN=http://127.0.0.1:5173
export ARTODAY_CLIENT=codex
export ARTODAY_AGENT='Codex · Storyboard'
printf '%s\n' "$CODE" | node "$FILE" --pair
node "$FILE" --call canvas_list '{}'
```

Multiple CLI assistants should each set a distinct, stable `ARTODAY_AGENT`. Native MCP servers on the same origin and client can reuse the previous CLI pairing and call `canvas_connect({agentName})` to specify a new role. Workspace connections use the `token` from their respective instructions; temporary connections pass `code` and `agentName`. Multiple native processes each receive an independent session ID so subsequent calls do not overwrite one another. When no origin is configured, the default is `http://127.0.0.1:5173`.

## Authorization and Concurrency

Workspace pairing codes are stored in browser storage for this origin on the local machine. The connector stores the port, derived key, expiration time, and identity under `~/.artoday/mcp/run/`. Because the derived key also grants access, protect your local account and do not share or commit these files. Pairing codes never appear in local WebSocket URLs. The connector and browser verify the origin and mutual HMAC before forwarding commands.

Workspace authorization stores the name, client, ID, and last activity timestamp of the most recent 100 assistant sessions in browser storage for this origin. History entries grant no authorization. "Connected" in the panel means the current connector has registered that session, not necessarily that the client process is still running. After a tab disconnects, the connector waits up to 60 seconds; once it exits, the original assistant can call `canvas_connect({})` to restore a valid pairing. Within the same browser, origin, account, and workspace, windows that support Web Locks and BroadcastChannel share connection state. Only one window executes commands, and another window automatically takes over if it closes. Refreshing or brief network drops do not require regenerating credentials; signing out or switching workspaces disconnects the current tab, while saved workspace authorizations can be restored. Only an explicit revocation cancels the corresponding server-side authorization. Current-canvas-only authorizations are never written to browser storage.

Each pairing code corresponds to one loopback relay process and one active tab. Reads and background tasks may run concurrently, while canvas edits and switches execute sequentially. When multiple assistants work on the same project, divide responsibilities to avoid modifying the same layer at the same time. All assistants can read, write, delete, access assets, and start billable jobs within their authorized scope.

## Development and Deployment

The frontend's `npm run dev` and `npm run build` scripts generate the single-file connector and its SHA-256 digest via `frontend/scripts/build-canvas-mcp.mjs`. When dependencies are missing on the first run, the script executes `npm ci` using `mcp/package-lock.json`. When deploying, publish `dist/mcp.txt`, `dist/mcp/artoday-canvas.mjs`, and `dist/mcp/artoday-canvas.mjs.sha256` together, ensuring all three URLs return the raw file contents directly. The connector listens only on an ephemeral port on local `127.0.0.1`, and the browser initiates the connection. The site origin must match `ARTODAY_ORIGIN` exactly.

To run the connector from source, run `npm ci --prefix mcp` from the repository root. Configure your MCP client to launch `node mcp/server.mjs` from that directory over stdio. If the client uses a different working directory, pass the absolute path to [server.mjs](server.mjs).

| Tool | Capabilities |
| --- | --- |
| canvas_connect | Connect using an Artoday pairing code and assistant name, or check the current connection status |
| canvas_list | Under workspace authorization, return paginated project IDs, names, and the current project ID. 100 items per page; paginate with `offset` |
| canvas_open | Under workspace authorization, open a canvas in the paired tab by `projectId` and wait for it to load |
| canvas_inspect | Read paginated layer summaries, text, selection, and connections. 100 items per page; paginate with `offset`. Does not expose media files, signed URLs, or chat history |
| canvas_create / canvas_trash | Create a canvas in the workspace or move a non-current project to the trash |
| canvas_catalog / canvas_add / canvas_update | Query the node catalog, add text, artboards, and tools, and edit properties and edges |
| canvas_delete / canvas_undo | Delete layers and clean up edges; undo or redo edits |
| canvas_select / canvas_reorder | Select/focus layers and adjust layer order |
| canvas_search / canvas_import | Search account assets, available talent models, all visual reference libraries, and built-in sound-effect/voice libraries (`sfx`/`voices`), and import by ID, product page URL, or image URL |
| canvas_upload | Upload PNG, JPEG, or WebP images or MP3, WAV audio; also supports `--upload <path> <projectId>` via a paired CLI |
| canvas_run | Run a node and its required upstream nodes, billed under normal rules. Use `canvas_inspect` to check status and outputs |
| canvas_notes | Add 1 to 24 text sticky notes in a single call |
| canvas_arrange | Arrange selected standalone images and text items into 1 to 8 columns |
| canvas_workflow | Given `imageId` and `brief`, create an image analysis → prompt writing → image generation draft; when `motion` is provided, chain a video node as well |
| film_open / film_inspect | Open or create a Film Studio project, or start the next episode inheriting settings; read project overview, per-shot status, and script, or export FCPXML v1.10 |
| film_setup / film_bible | Update series settings and audio/video models; maintain characters (≤12), scenes, and props, bind multi-view actor references, and generate or adopt bible reference sheets |
| film_scene / film_voices | Edit scenes, blocking/staging, storyboards, and script imports; browse the voice catalog, design character voices, clone dry vocals with consent, measure dialogue pacing, and auto-align shot durations |
| film_mix / film_produce | Four-bus music, ambience, and transition SFX, automatic cross-scene J/L-Cut transitions, and sync voiceprint anchors; sync canvas, render, run continuity QA, chain tail frames, review, and composite/export |
| video_analyze / video_measure_curve | Deterministic reference-video shot breakdown (cut points, 12 transition types, motion events, staggered sequences, dominant color palette, with one-click export to Film storyboard or canvas notes) and single-element fitting/RMSE comparison across 44 GSAP easing curves (0 credits) |
| motion_templates | Search and export 60 built-in open-source HTML/GSAP motion scene templates (HyperFrames Apache-2.0), and read structured motion personality, timing, easing, SFX, and LUFS specifications (LottieFiles MIT + HyperFrames) |

In workspace mode, editing tools must pass a `projectId` matching the current canvas. The server only forwards requests to the paired browser, and the browser verifies permissions against the existing project list and team role before each operation.

Run `npm test` inside the `mcp` directory to verify stdio communication, origin restrictions, shared pairing, identity isolation, and disconnection handling. Both single-canvas and workspace connections can access the account's available assets and talent models, and cannot execute arbitrary code. For examples, see the [setup and usage instructions](../frontend/public/mcp.txt).

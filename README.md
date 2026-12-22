<h1 align="center"><img src="docs/showcase/mark.svg" alt="" width="36" height="36"> Artoday</h1>

<p align="center">
  <strong>Turn a reference photo or clip into product images and short videos.</strong><br>
  An open-source AI studio with ready-made apps, an infinite canvas and a shot-by-shot editor.
</p>

<p align="center">
  <a href="https://github.com/eriodesign/artoday/actions/workflows/ci.yml"><img src="https://github.com/eriodesign/artoday/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI on main"></a>
  <a href="https://github.com/eriodesign/artoday/releases/latest"><img src="https://img.shields.io/github/v/release/eriodesign/artoday?color=556b12" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--or--later-202712" alt="AGPL-3.0-or-later"></a>
</p>

<p align="center"><strong>English</strong> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.de.md">Deutsch</a></p>

<p align="center">
  <a href="#quick-start"><strong>Quick start</strong></a> · <a href="INSTALL.md#ai-installation">Install with AI</a> · <a href="#inside-the-studio">Canvas</a> · <a href="https://artoday.app">Hosted studio</a>
</p>

<a href="docs/showcase/lune.mp4"><img src="docs/showcase/lune.gif" alt="A five-second perfume shot with warm light on the left and a cool blue studio edit on the right. A droplet hits the water in both clips." width="100%"></a>

**Reference video · LUNE 07** &nbsp; Original on the left, AI edit on the right. Watch the ripple and the reflection at the base of the bottle.

[Original · 5s](docs/showcase/lune-source.mp4) &nbsp; / &nbsp; [Side by side with sound · MP4](docs/showcase/lune.mp4) &nbsp; / &nbsp; [Extended shot · 10s](docs/showcase/lune-extended.mp4)

<details>
<summary>Try the two video prompts</summary>

Use the original clip for each task. Choose a model that supports the corresponding video input.

**Edit the scene**

> Change the background to a cool blue studio while preserving the perfume bottle and the camera movement.

**Extend the shot**

> Continue the same shot seamlessly. The camera slowly pulls back and the ripples subside.

These are saved generations. Results vary by model. Check labels, motion and cuts before publishing.

</details>

| Sketch to render | Product recolor | Virtual try-on |
| :---: | :---: | :---: |
| [![Line drawing and a rendered orange table lamp](frontend/public/market/sketch_render-example.webp)](frontend/public/market/sketch_render-example.webp) | [![The same handbag in blue and orange](frontend/public/market/product_recolor-cover.webp)](frontend/public/market/product_recolor-cover.webp) | [![A red jacket and a model wearing it](frontend/public/market/outfit_series-cover.webp)](frontend/public/market/outfit_series-cover.webp) |

**Reference images** · Each pair is a built-in App Center example. Try a photo of your own and specify the change, for example “Keep the angle and metal clasp. Change only the blue leather to orange.”

## Quick start

**Try it without a model key.** Demo mode gives you placeholder images, sample clips and simulated replies so you can explore the workflow. The examples above use real models.

### Let a coding assistant install it

Copy this into an assistant that can run commands on your computer.

> Install Artoday from https://github.com/eriodesign/artoday using the AI installation steps in INSTALL.md. Preserve existing data and keep credentials private. Verify /api/health and /login in demo mode. Return the local URL, the path to the password file and the stop command. Skip paid models.

### Local installer

On macOS or Linux with Python 3.9+, the installer uses native tools when available or a running Docker engine with Compose v2. The first build needs internet access.

```bash
git clone https://github.com/eriodesign/artoday.git
cd artoday
./install.sh auto
```

1. Open the login URL printed in the terminal. The installer finds a free port and prints a checklist of what is ready and what is still unconfigured (such as model keys or optional features).
2. Read `ADMIN_EMAIL` and `ADMIN_PASSWORD` in `.artoday/.env` on your machine. Keep this file private.
3. Open **App Center** or create a canvas. To use real models, configure [SuanXi](https://suanxi.app) or [your own keys](docs/providers.md) in `.artoday/.env` and restart (`./install.sh stop && ./install.sh`). Live calls may incur charges.

Use `./install.sh status` to check your URL and unconfigured items, `./install.sh doctor` to inspect prerequisites, `./install.sh stop` to stop and `./install.sh` to resume. See [installation, backups and updates](INSTALL.md).

<details>
<summary>Run natively without Docker</summary>

Install Go 1.24+, Node.js 22.13+ with npm, MySQL 8 server and client, Redis 6+ (or Valkey), FFmpeg and ffprobe. Run `./install.sh doctor`, then `./install.sh` for a fresh native installation. The installer starts isolated database services on your machine.

</details>

### Direct Docker Compose

For a fresh Docker-only install, use Compose v2. This method has its own data volumes and requires no host Python. Keep using the same method for an existing instance.

```bash
git clone https://github.com/eriodesign/artoday.git
cd artoday
docker compose up -d --build --wait
docker compose logs backend
```

Save the password from the `first account` line privately. Sign in at [localhost:5173/login](http://localhost:5173/login) as `admin@localhost`. The initial account is created only on an empty database.

<details>
<summary>Ports, model keys and data safety</summary>

- If 5173 is busy, set `WEB_PORT=5174` in the root `.env` and start again. Use `docker compose ps` to inspect service health.
- To enable real models, save the first password, copy `.env.example` to `.env` only if missing, follow [provider setup](docs/providers.md), then run `docker compose up -d --wait`. Check exported environment variables too.
- Use `docker compose stop` and `docker compose start`. Keep your Compose project name and `APP_KEY`. Back up the database, storage and keys before updates. `docker compose down -v` removes volumes.

</details>

## Inside the studio

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/showcase/canvas-dark.png">
  <img src="docs/showcase/canvas-light.png" alt="Artoday canvas showing one product brief, an image generation node and two saved perfume photos." width="100%">
</picture>

**One brief, two takes.** This local canvas brings together saved outputs from the same prompt. Compare the frosted glass on the left with the sharper shadows on the right. [Open the first photo at full size](docs/showcase/lune-07.webp).

<details>
<summary>Copy the product photography prompt</summary>

> Square premium commercial photograph. On pale cream travertine stands one frosted olive-green glass perfume bottle with a brushed brass cap. Centered white label, exact black typography on two lines: LUNE then 07. Exactly two fresh green pears sit to its right. Long diagonal late-afternoon sunlight, translucent glass caustics, crisp contact shadows, realistic imperfections. No other type, no watermark.

For a reference edit, attach the [saved still](docs/showcase/lune-07.webp) to an image node and try “Replace both pears with two lemons. Keep the bottle, label, camera angle and shadows.”

</details>

- **Start with an app.** Upload a product and choose a task such as background replacement, virtual try-on or a batch of listing images. Server-side runs continue after you close the tab.
- **Plan a product page.** [Guide the art direction](docs/commerce-art-direction.md) with a logo, lettering or lighting reference. Review the storyboard and export a three-column board.
- **Direct the canvas.** Mention assets with `@` in chat. Inspect the agent’s nodes, branch from a result and rerun just the edit you changed. Save a workflow as a reusable app.
- **Review a video.** Compare the source and result side by side, jump to a shot and refine the cut on the timeline.
- **Work with a team.** Share a canvas, revisit versions and export to PNG, PSD, PPTX or DOCX. Connect external tools through the [API](docs/api.md) or [MCP](mcp/README.md).

<details>
<summary>See the App Center</summary>

![The App Center on a local installation with video and image workflows](docs/showcase/apps.png)

</details>

## Development

Use a native checkout with the prerequisites above. After existing jobs finish, stop the preview before switching to development.

```bash
./install.sh dev
```

Vite reloads frontend edits. Restart with `./install.sh stop` and `./install.sh dev` after Go changes. See [contributing and tests](CONTRIBUTING.md) and the [changelog](CHANGELOG.md).

| Component | Implementation | Reference |
| --- | --- | --- |
| [Studio](frontend/) | React, TypeScript, Vite, React Flow | [Canvas format](docs/canvas-schema.md) |
| [API and workflow engine](backend/) | Go, MySQL, Redis, FFmpeg | [Model gateway](docs/gateway-protocol.md) |
| [Canvas connector](mcp/) | Node.js | [MCP guide](mcp/README.md) |

Report vulnerabilities [privately](SECURITY.md). Artoday is licensed under [AGPL-3.0-or-later](LICENSE). See [third-party notices](NOTICE).

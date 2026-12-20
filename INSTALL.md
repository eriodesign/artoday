# Install Artoday locally

**English** · [简体中文](docs/zh-CN/INSTALL.md)

[Quick steps](#quick-steps) · [AI installation](#ai-installation) · [Local development](#local-development) · [Maintenance](#maintenance)

## Quick steps

This is a single-machine local installation. The first download and build require internet access, with no model keys needed. On Windows, use [Docker Compose](README.md#direct-docker-compose) or try the installer script inside the Linux filesystem under WSL2.

1. Download or clone the repository and open a terminal in the repository root. The installer requires macOS or Linux, Python 3.9+, and regular user privileges. Using Docker Compose directly does not require Python.
2. Run `./install.sh auto`. It runs natively when local dependencies are present; otherwise it falls back to a running Docker engine with Compose v2. Run `./install.sh` if you only want native mode. If the downloaded script does not have execute permission, run `sh install.sh auto`.
3. Open the login URL printed in the terminal. It is usually `http://127.0.0.1:5173/login`, or another free port if 5173 is already in use. Open the hidden file `.artoday/.env` in a local text editor to read `ADMIN_EMAIL` and `ADMIN_PASSWORD` (commented placeholders for model keys are also included at the bottom of the file). Never share this file or screenshots of it.
4. Review the **status and missing-items checklist** printed at the end: on a fresh install without keys, Artoday starts in demo mode, and the installer clearly lists missing model keys, generation capabilities still unavailable under the current setup (such as video, voiceover, or media tools), and disabled optional features (email sign-up, R2 cloud storage). You can run `./install.sh status` or `./install.sh doctor` at any time to check again. Live generation requires configuring keys and restarting (`./install.sh stop && ./install.sh`), and may incur charges.

| Action | Command |
| --- | --- |
| Check native dependencies, Docker, and unconfigured items | `./install.sh doctor` |
| Select Docker mode for a fresh installation | `./install.sh docker` |
| Run native development mode with frontend hot reload | `./install.sh dev` |
| Show login URL, service status, and unconfigured items | `./install.sh status` |
| Stop services after active jobs finish | `./install.sh stop` |
| Resume an existing instance | `./install.sh` |
| Rebuild and start after stopping, backing up, and updating source | `./install.sh update` |

Native mode requires Go 1.24+, Node.js 22.13+, npm, MySQL 8 server and client, Redis 6+ (or Valkey), FFmpeg, and ffprobe. The installer lists each detected path, actual version, and missing requirement along with install/upgrade suggestions, and never elevates privileges to install system software. You only need the binaries installed—no need to start system database services. The first build takes a while; watch the terminal for step-by-step progress. Local runtime logs are stored in `.artoday/install.log`.

Common Docker troubleshooting:
- `docker.raw.sock: connection refused` or `Cannot connect to the Docker daemon`: Open Docker Desktop and complete first-run setup until the bottom-left indicator shows **Engine running**, or verify `docker info` succeeds in the terminal (if using Colima or OrbStack, check `docker context ls` first).
- Image pulls fail with `Get "https://registry-1.docker.io/v2/": EOF` (even when a system proxy/TUN is enabled): Check **Docker Desktop → Settings → Resources → Proxies** for stale manual proxy IPs, remove broken `registry-mirrors` entries under **Settings → Docker Engine**, and restart Docker.
- Build fails with `load metadata ...: 401 Unauthorized`: Usually caused by an expired Docker Hub login (run `docker logout` first) or a BuildKit auth bug in older Docker Compose versions (such as `v2.2.x`). Upgrade Docker Desktop, or pull the base images manually with `for image in golang:1.24-alpine alpine:3.21 node:24-alpine nginx:alpine; do docker pull "$image" || break; done` before rebuilding.

Always manage an instance from the same directory using the same method. See [Local development](#local-development) and [Maintenance](#maintenance) below for dev mode, backups, updates, and [provider settings](docs/providers.md).

## AI installation

For a local coding assistant with terminal access. Use this procedure for a new, private, single-user installation.

1. Use a clean checkout of https://github.com/eriodesign/artoday or clone it into a new directory. Inspect the installer before running it. Preserve existing files. For an existing installer setup use `./install.sh status` first. If you find a manual Compose or development installation, keep its data and startup method separate.
2. Check the OS and Python 3.9+. Use a regular user on macOS or Linux. Run `./install.sh doctor` to check native tools. If any are missing, check `docker compose version` and whether Docker is running. A missing native tool is fine when Compose v2 is available.
3. If neither option is ready, explain the missing dependencies. With permission, install only the missing packages or start Docker. On macOS with Homebrew, the native packages are `go node mysql@8.4 redis ffmpeg`. No system database services need to be started. On Linux check versions, especially Node 22.13+, Go 1.24+, Redis 6+ (or Valkey) and MySQL 8 server and client. Use [direct Compose](README.md#direct-docker-compose) if only Docker is available and Python cannot be installed. Keep credentials out of chat and logs.
4. Run `./install.sh auto` from the repository root. It chooses native first, then Docker on a new install. Wait for the first build to complete. Keep loopback binding and demo settings. Do not import credentials, modify system services or run real generation.
5. Run `./install.sh status`. Using the reported local origin, confirm `GET /api/health` returns JSON with `ok: true` and `GET /login` serves the app. Report the exact login URL, the location of `.artoday/.env`, the stop command, and any unconfigured capabilities reported by `./install.sh status` (such as missing AI model keys in demo mode). Never print passwords, tokens, raw logs or environment files. If checks fail, report the failing step and retry after correcting the cause. Do not reset databases or delete volumes.

## Local development

Run `./install.sh doctor` and `./install.sh dev` in a native checkout. The installer compiles the API, installs locked Node dependencies and starts Vite with hot reload on loopback. It uses the native installer's existing data and keys. Keep a separate checkout for Docker. An older manual setup with `backend/.env` uses separate services and data.

Finish active jobs and use `./install.sh stop` before switching modes. Rerun `./install.sh dev` to rebuild Go after a change. Use `./install.sh update` to rebuild the regular preview after stopping. Logs are in `.artoday/install.log`. Keep them private.

## Maintenance

- Reuse the same checkout. `./install.sh` resumes the selected mode. `./install.sh docker` explicitly selects Compose for a fresh installation. Use `./install.sh status` to find the current URL. Native mode serves the built UI via Vite preview on loopback for local use only.
- After active jobs finish, use `./install.sh stop`. Back up the full `.artoday` directory privately. In installer-managed Docker mode also back up the volumes under the project named in `.artoday/compose-project` (database, Redis, storage and keys). Direct Compose has a different project and data. Never use `down -v` for upgrades.
- Review release notes, update the source in place, then run `./install.sh update` to rebuild and start. The command does not pull code. Keep `APP_KEY` and the original credentials. Changing the initial password in the file does not reset existing accounts.
- For real models, use [provider settings](docs/providers.md) in `.artoday/.env` and restart. Requests may cost money. The installer uses its own settings file, separate from the manual Docker and development configuration.

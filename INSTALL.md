# Install Artoday locally · 本机安装

[中文步骤](#中文步骤) · [AI installation](#ai-installation) · [Maintenance](#maintenance)

## 中文步骤

这是单机体验版。首次下载和构建需要联网，无需模型密钥。Windows 可选择 [Docker Compose](README.zh-CN.md#直接使用-docker-compose)，或在 WSL2 的 Linux 文件系统中尝试安装脚本。

1. 下载仓库，在根目录打开终端。安装器需要 macOS 或 Linux、Python 3.9+ 和普通用户权限。直接使用 Docker Compose 无需 Python。
2. 执行 `./install.sh auto`。本机依赖齐全时会直接运行，否则尝试正在运行的 Docker 和 Compose v2。只想用本机模式时运行 `./install.sh`。若下载的脚本没有执行权限，可用 `sh install.sh auto`。
3. 打开终端显示的登录地址。通常是 `http://127.0.0.1:5173/login`，端口被其他程序占用时会另选。用本机文本编辑器打开隐藏文件 `.artoday/.env`，查看 `ADMIN_EMAIL` 和 `ADMIN_PASSWORD`（文件底部也预留了模型密钥配置项的注释）。请勿发送该文件或截图。
4. 留意终端最后的**状态与缺失项清单**：首次安装未填密钥时处于演示模式，安装器会明确列出缺少的模型密钥、按当前配置仍缺失的生成能力（如视频、配音、媒体工具）以及未启用的可选功能（邮件注册、R2 云存储）。随时可用 `./install.sh status` 或 `./install.sh doctor` 再次查看。真实生成需要配置密钥并重启（`./install.sh stop && ./install.sh`），可能产生费用。

| 操作 | 命令 |
| --- | --- |
| 检查本机依赖、Docker 与当前配置缺失项 | `./install.sh doctor` |
| 首次指定 Docker 模式 | `./install.sh docker` |
| 本机开发，前端热更新 | `./install.sh dev` |
| 查看登录地址、服务状态与未配置项 | `./install.sh status` |
| 待任务完成后停止 | `./install.sh stop` |
| 重新启动原来的实例 | `./install.sh` |
| 已停止、备份并更新源码后重新构建和启动 | `./install.sh update` |

本机模式需要 Go 1.24+、Node.js 22.13+、npm、MySQL 8 服务端和客户端、Redis 6+（或 Valkey）、FFmpeg 和 ffprobe。安装器会逐项列出检测到的路径、实际版本和缺失项，并给出安装/升级建议，不会自行提权安装系统软件。安装好软件即可，无需启动系统数据库。首次构建较慢，可在终端查看分步进度。本机运行日志在 `.artoday/install.log`。

Docker 常见排查：
- 提示 `docker.raw.sock: connection refused` 或 `Cannot connect to the Docker daemon`：请先打开 Docker Desktop 完成首次引导，等左下角显示 **Engine running**，或在终端确认 `docker info` 正常（使用 Colima/OrbStack 时先检查 `docker context ls`）。
- 拉镜像报 `Get "https://registry-1.docker.io/v2/": EOF`（即使系统已开代理/TUN）：检查 **Docker Desktop → Settings → Resources → Proxies** 是否残留过期手动代理 IP，并在 **Settings → Docker Engine** 清理失效的 `registry-mirrors` 后重启 Docker。
- 构建阶段报 `load metadata ...: 401 Unauthorized`：通常是过期 Docker Hub 登录态（先 `docker logout`），或旧版 Docker Compose（如 `v2.2.x`）的 BuildKit 鉴权缺陷——升级 Docker Desktop，或先手动 `docker pull golang:1.24-alpine alpine:3.21 node:24-alpine nginx:alpine` 后再执行构建。

始终在同一目录用同一方式管理。不要删除 `.artoday`、更换 `APP_KEY` 或切换到手动 Compose。备份时先停止，保存整个 `.artoday`，Docker 模式还要备份对应的数据库、缓存、文件和密钥卷。更新源码前检查发布说明。模型配置参考 [providers.md](docs/providers.md)，安装器使用 `.artoday/.env`。修改后停止并重新启动，已创建账号的密码不会随文件改变。

开发模式沿用本机安装器的数据库和密钥。已有预览服务时，等任务完成后执行 `./install.sh stop`，再运行 `./install.sh dev`。修改 Go 代码后，停止并重新执行开发命令。要用最新代码预览编译版，停止后运行 `./install.sh update`。Docker 用户请在另一个目录开发。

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

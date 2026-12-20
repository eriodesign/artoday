# 本机安装 Artoday

[English](../../INSTALL.md) · **简体中文**

[快速步骤](#快速步骤) · [AI 安装](#ai-安装) · [本地开发](#本地开发) · [日常维护](#日常维护)

## 快速步骤

这是单机体验版。首次下载和构建需要联网，无需模型密钥。Windows 可选择 [Docker Compose](../../README.zh-CN.md#直接使用-docker-compose)，或在 WSL2 的 Linux 文件系统中尝试安装脚本。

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
- 构建阶段报 `load metadata ...: 401 Unauthorized`：通常是过期 Docker Hub 登录态（先 `docker logout`），或旧版 Docker Compose（如 `v2.2.x`）的 BuildKit 鉴权缺陷——升级 Docker Desktop，或先手动 `for image in golang:1.24-alpine alpine:3.21 node:24-alpine nginx:alpine; do docker pull "$image" || break; done` 后再执行构建。

始终在同一目录用同一方式管理。开发模式、备份升级和模型配置见下文的[本地开发](#本地开发)与[日常维护](#日常维护)。

## AI 安装

适用于具备终端执行能力的本地编程助手，用于搭建全新的私密单用户实例（英文规范步骤亦见根目录 [INSTALL.md](../../INSTALL.md#ai-installation)）。

1. 使用干净的 https://github.com/eriodesign/artoday 代码目录，或克隆到新目录中。运行安装器前先检查其内容，保留已有文件。如果该目录已通过安装器安装，先运行 `./install.sh status`。如检测到手动 Compose 或旧版开发实例，保持其数据与启动方式独立，不要混用。
2. 检查操作系统和 Python 3.9+，在 macOS 或 Linux 下使用普通用户权限。执行 `./install.sh doctor` 检查本机工具；如有缺失，再检查 `docker compose version` 及 Docker 是否正在运行。只要 Compose v2 可用，缺少部分本机工具也没有问题。
3. 若本机与 Docker 两条路径都未就绪，向用户说明缺失的依赖。征得同意后，仅安装缺失的软件包或启动 Docker。在 macOS 上使用 Homebrew 时，本机所需软件包为 `go node mysql@8.4 redis ffmpeg`，无需启动系统数据库服务。在 Linux 上请核对版本，尤其是 Node 22.13+、Go 1.24+、Redis 6+（或 Valkey）以及 MySQL 8 服务端和客户端。若仅有 Docker 可用且无法安装 Python，请改用[直接使用 Docker Compose](../../README.zh-CN.md#直接使用-docker-compose)。全程不要在对话或日志中泄露凭据。
4. 在仓库根目录执行 `./install.sh auto`。新安装时优先选择本机模式，否则回退到 Docker 模式。等待首次构建完成，保持回环地址监听和演示模式默认配置。不要导入凭据、修改系统服务或执行真实模型生成。
5. 运行 `./install.sh status`。使用输出的本地地址确认 `GET /api/health` 返回含 `ok: true` 的 JSON，且 `GET /login` 正常返回应用页面。向用户汇报准确的登录地址、`.artoday/.env` 路径、停止命令，以及 `./install.sh status` 报告的未配置能力（如演示模式下尚未配置模型密钥）。切勿打印密码、令牌、原始日志或环境变量文件内容。若检查失败，说明失败步骤并在修正原因后重试，切勿重置数据库或删除数据卷。

## 本地开发

在具备本机依赖的代码目录中运行 `./install.sh doctor` 和 `./install.sh dev`。安装器会编译后端 API、安装锁定版本的 Node 依赖，并在回环地址启动带热更新的 Vite。开发模式沿用本机安装器的已有数据库和密钥。Docker 用户请在另一个独立目录开发；旧版使用 `backend/.env` 的手动环境使用独立的服务和数据。

切换模式前，先等现有任务完成，再执行 `./install.sh stop`。修改 Go 代码后，停止并重新执行 `./install.sh dev` 以重新编译后端。要用最新代码预览常规编译版，停止后运行 `./install.sh update`。运行日志位于 `.artoday/install.log`，请勿外传。

## 日常维护

- 始终在同一目录沿用同一方式管理。`./install.sh` 会按已选模式重新启动；全新安装时可用 `./install.sh docker` 明确指定 Compose 模式；用 `./install.sh status` 查看当前访问地址。本机模式通过 Vite preview 在回环地址提供构建后的界面，仅供本机使用。
- 等现有任务完成后执行 `./install.sh stop`。私下备份整个 `.artoday` 目录；在安装器管理的 Docker 模式下，还要一并备份 `.artoday/compose-project` 所指定项目对应的数据卷（数据库、Redis、存储与密钥）。不要删除 `.artoday`、更换 `APP_KEY` 或切换到手动 Compose——直接 Compose 使用不同的项目名与数据卷。升级时切勿执行 `down -v`。
- 更新源码前先查看发布说明，就地更新代码后运行 `./install.sh update` 重新构建并启动（该命令不会自动拉取代码）。保留 `APP_KEY` 与原始凭据；修改文件中的初始密码不会重置已创建账号的密码。
- 如需使用真实模型，参考[模型配置说明](providers.md)修改 `.artoday/.env` 并停止后重启（`./install.sh stop && ./install.sh`）。实际请求可能产生费用。安装器使用独立的配置文件，与手动 Docker 和开发配置相互隔离。

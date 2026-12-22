<h1 align="center"><img src="docs/showcase/mark.svg" alt="" width="36" height="36"> Artoday</h1>

<p align="center">
  <strong>从参考图到商品图，从原片到带货短视频。</strong><br>
  开源 AI 设计工作室，内置创作应用、无限画布和逐镜剪辑。
</p>

<p align="center">
  <a href="https://github.com/eriodesign/artoday/actions/workflows/ci.yml"><img src="https://github.com/eriodesign/artoday/actions/workflows/ci.yml/badge.svg?branch=main" alt="主分支持续集成"></a>
  <a href="https://github.com/eriodesign/artoday/releases/latest"><img src="https://img.shields.io/github/v/release/eriodesign/artoday?color=556b12" alt="最新版本"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--or--later-202712" alt="AGPL-3.0-or-later"></a>
</p>

<p align="center"><a href="README.md">English</a> · <strong>简体中文</strong> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.de.md">Deutsch</a></p>

<p align="center">
  <a href="#快速开始"><strong>快速开始</strong></a> · <a href="#交给-ai-安装">AI 安装</a> · <a href="#在画布里创作">看画布</a> · <a href="https://artoday.app">在线体验</a>
</p>

<a href="docs/showcase/lune.mp4"><img src="docs/showcase/lune.gif" alt="同一段香水短片，左侧是暖光原片，右侧是冷蓝色影棚改拍。水滴落下，两侧水面泛起涟漪。" width="100%"></a>

**参考视频 · LUNE 07** &nbsp; 左边是原片，右边是 AI 换景。留意水滴落下的瞬间，以及瓶底的倒影怎样随光线变化。

[原片 · 5 秒](docs/showcase/lune-source.mp4) &nbsp; / &nbsp; [有声对照 · MP4](docs/showcase/lune.mp4) &nbsp; / &nbsp; [镜头续拍 · 10 秒](docs/showcase/lune-extended.mp4)

<details>
<summary>展开查看换景和续拍的提示词</summary>

两次操作都从上面的原片开始。选择支持对应视频输入的模型，再填入提示词。

**原片换景**

> 将背景改为冷蓝色影棚，保留原来的香水瓶和运镜。

**镜头续拍**

> 无缝延续同一镜头。摄影机缓慢拉远，水面上的波纹逐渐平息。

示例来自已保存的生成结果。不同模型的效果会有差异，发布前请核对瓶身文字、动作和切点。

</details>

| 草图渲染 | 商品改色 | 模特试穿 |
| :---: | :---: | :---: |
| [![台灯线稿和橙色台灯效果图](frontend/public/market/sketch_render-example.webp)](frontend/public/market/sketch_render-example.webp) | [![同一款手袋的蓝色和橙色版本](frontend/public/market/product_recolor-cover.webp)](frontend/public/market/product_recolor-cover.webp) | [![红色外套和上身试穿效果](frontend/public/market/outfit_series-cover.webp)](frontend/public/market/outfit_series-cover.webp) |

**参考图生图** · 以上是应用中心的三组内置示例。上传自己的商品图，直接写想改的地方，例如“保留拍摄角度和金属扣，只把蓝色皮革换成橙色”。

## 快速开始

**不填密钥也能体验流程。** 演示模式使用占位图片、示例短片和模拟回复。要生成上面这样的原创素材，需要接入真实模型。

### 交给 AI 安装

把下面这段话复制给能在你电脑上执行终端命令的编程助手。

> 请从 https://github.com/eriodesign/artoday 获取 Artoday，按照 INSTALL.md 的 AI installation 步骤安装到本机。保留已有数据，不要输出密钥或密码。使用演示模式验证 /api/health 和 /login，完成后告诉我登录地址、密码文件路径和停止命令。不要调用付费模型。

### 本机安装器

适用于 macOS 或 Linux，需要 Python 3.9+。安装器优先用本机已有的工具，依赖不齐时会尝试已启动的 Docker 和 Compose v2。首次构建需要联网。

```bash
git clone https://github.com/eriodesign/artoday.git
cd artoday
./install.sh auto
```

1. 打开终端显示的登录地址。默认端口被占用时，安装器会另选空闲端口，并在完成后列出已就绪项与尚未配置项（如模型密钥和可选功能）。
2. 用本机编辑器打开隐藏文件 `.artoday/.env`，查看 `ADMIN_EMAIL` 和 `ADMIN_PASSWORD`。请勿分享这个文件。
3. 进入**应用中心**或新建画布。使用真实模型时，在 `.artoday/.env` 配置[算汐](https://suanxi.app)或[自己的密钥](docs/zh-CN/providers.md)，然后重启（`./install.sh stop && ./install.sh`）。实际调用可能产生费用。

用 `./install.sh status` 查看地址与未配置项，`./install.sh doctor` 体检依赖，`./install.sh stop` 停止，`./install.sh` 再次启动。详见[安装、备份与升级](docs/zh-CN/INSTALL.md)。

<details>
<summary>不用 Docker，直接在本机运行</summary>

准备 Go 1.24+、Node.js 22.13+ 和 npm、MySQL 8 服务端及客户端、Redis 6+（或 Valkey）、FFmpeg 和 ffprobe。先执行 `./install.sh doctor` 检查环境，再执行 `./install.sh` 完成全新安装。安装器会单独启动本机数据库服务。

</details>

### 直接使用 Docker Compose

只装了 Docker 的用户可用 Compose v2 新建实例，无需在宿主机安装 Python。这条路径使用独立的数据卷，已有实例请沿用原来的方式管理。

```bash
git clone https://github.com/eriodesign/artoday.git
cd artoday
docker compose up -d --build --wait
docker compose logs backend
```

私下保存日志中 `first account` 所在行的初始密码。打开 [localhost:5173/login](http://localhost:5173/login)，使用 `admin@localhost` 登录。仅在空数据库首次启动时创建初始账号。

<details>
<summary>端口、模型密钥与数据备份</summary>

- 5173 被占用时，在根目录 `.env` 中设置 `WEB_PORT=5174` 后重新启动。用 `docker compose ps` 查看服务状态。
- 启用真实模型前先保存初始密码。仅在没有 `.env` 时复制 `.env.example` 为 `.env`，按[模型配置说明](docs/zh-CN/providers.md)填写并执行 `docker compose up -d --wait`。也请检查终端已导出的变量。
- 用 `docker compose stop` 停止，用 `docker compose start` 恢复。升级前备份数据库、素材和密钥，保留项目名与 `APP_KEY`。执行 `docker compose down -v` 会删除数据卷。

</details>

## 在画布里创作

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/showcase/canvas-dark.png">
  <img src="docs/showcase/canvas-light.png" alt="Artoday 本地画布上，同一个商品拍摄要求连接到生图节点，旁边并排显示两张香水照片。" width="100%">
</picture>

**同一份需求，两种拍法。** 这张本机画布把同一提示词生成的两张作品放在一起。左边的磨砂玻璃更柔和，右边的光影更锐利。[查看左图原尺寸](docs/showcase/lune-07.webp)。

<details>
<summary>复制商品摄影提示词，或用成图继续改</summary>

> Square premium commercial photograph. On pale cream travertine stands one frosted olive-green glass perfume bottle with a brushed brass cap. Centered white label, exact black typography on two lines: LUNE then 07. Exactly two fresh green pears sit to its right. Long diagonal late-afternoon sunlight, translucent glass caustics, crisp contact shadows, realistic imperfections. No other type, no watermark.

想尝试参考图编辑，可以把[这张香水图](docs/showcase/lune-07.webp)连到生图节点，输入“把两颗梨换成两颗柠檬，保留瓶身、标签、拍摄角度和阴影”。

</details>

- **直接用应用。** 上传商品，选择换背景、模特试穿或批量主图等任务。关掉标签页后，服务器上已经提交的任务会继续运行。
- **策划商品详情页。** 分开上传品牌标识、字体样张和风格参考，先确认逐屏文案，再出图并导出三列展板。[查看图文指南（英文）](docs/commerce-art-direction.md)
- **在画布上改。** 在对话里用 `@` 引用素材，查看智能体创建的节点。从喜欢的结果另开分支，只重跑改动的步骤，再把整套流程保存为应用。
- **逐镜看成片。** 同步对照原片与成片，点击镜头跳转，在时间轴上精修切点。
- **交给团队复用。** 多人协作、回看历史版本，导出 PNG、PSD、PPTX 或 DOCX，也可通过 [API](docs/zh-CN/api.md) 或 [MCP](docs/zh-CN/mcp.md) 连接外部工具。

<details>
<summary>查看应用中心截图</summary>

![本地运行的应用中心，包含视频制作和图片编辑工具](docs/showcase/apps.png)

</details>

## 本地开发

使用具备上述本机依赖的目录。切换到开发模式前，先等现有任务完成，再停止正在运行的预览服务。

```bash
./install.sh dev
```

前端修改由 Vite 热更新。修改 Go 代码后，请执行 `./install.sh stop` 再运行 `./install.sh dev`。另见[贡献与测试](CONTRIBUTING.md)和[版本记录](CHANGELOG.md)。

| 模块 | 技术栈 | 文档 |
| --- | --- | --- |
| [工作室](frontend/) | React、TypeScript、Vite、React Flow | [画布格式](docs/zh-CN/canvas-schema.md) |
| [接口与工作流](backend/) | Go、MySQL、Redis、FFmpeg | [模型网关](docs/zh-CN/gateway-protocol.md) |
| [画布连接器](mcp/) | Node.js | [MCP 使用说明](docs/zh-CN/mcp.md) |

请[私下报告安全问题](SECURITY.md)。Artoday 使用 [AGPL-3.0-or-later](LICENSE) 许可，详见[第三方声明](NOTICE)。

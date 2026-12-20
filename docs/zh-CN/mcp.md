# Artoday 画布 MCP

> [English](../../mcp/README.md) · **简体中文**

## 连接助手

1. 在画布右上角打开 MCP，默认只授权当前画布。也可以选择「整个工作空间」。从「我的项目」进入时使用当前工作空间。
2. 首次选择客户端时，名称选填。如需为同一客户端新增独立授权，请填写不同的名称。点击「复制连接指令」，将完整指令发给这个可信助手。它会按 [安装说明](../../frontend/public/mcp.txt) 使用本机连接器。复制失败可以重试或手动复制。指令包含授权信息，请勿公开。
3. 保持已登录的 Artoday 标签页打开并允许访问本地网络。可以关闭弹窗。重新打开 MCP 可查看「已接入」「使用中」或「离线」状态。要连接下一个助手，点「添加助手」。
4. 工作空间授权最长 365 天，且不会超过当前工作空间授权的截止时间。同一客户端的授权会合并显示，展开后点助手旁的「…」可查看有效期、重新授权并复制新指令，或仅撤销该助手。重启后可重连。旧版共享授权仍然兼容。
5. 仅当前画布的连接在刷新或离开画布时结束。一个标签页同时使用一种授权范围。要结束本次画布连接或撤销本环境下此工作空间的全部授权，使用底部的「…」。已提交的付费任务不会自动取消。

## 首次安装与重连

助手校验同站点单文件连接器的 SHA-256 后，注册用户级 STDIO 服务。工具列表未刷新时可以在当前对话用 Node.js 22+ 直接连接。以下命令假定 FILE 指向已验证文件，CODE 已从指令安全取得。

```sh
export ARTODAY_ORIGIN=http://127.0.0.1:5173
export ARTODAY_CLIENT=codex
export ARTODAY_AGENT='Codex · 分镜'
printf '%s\n' "$CODE" | node "$FILE" --pair
node "$FILE" --call canvas_list '{}'
```

多个命令行助手应各自设置不同且稳定的 `ARTODAY_AGENT`。相同站点和客户端的原生 MCP 可沿用上一次 CLI 配对，用 `canvas_connect({agentName})` 说明新分工。工作空间接入使用各自指令中的 token，临时接入传入 code 和 agentName。多个原生进程各有独立会话 ID，后续调用不会互相覆盖。没有站点配置时默认使用 `http://127.0.0.1:5173`。

## 授权与并发

工作空间配对号保存在本机本站的浏览器存储中。连接器在 `~/.artoday/mcp/run/` 保存端口、派生密钥、截止时间及身份。派生密钥也能授予访问权限，请保护本机账号，不要共享或提交这些文件。配对号不出现在本机 WebSocket 地址中。连接器与浏览器先验证站点和双向 HMAC，再转发指令。

工作空间授权会在本站浏览器中保存最近 100 个助手会话的名称、客户端、ID 和最后活动时间。历史记录没有授权能力。面板中的「已接入」表示当前连接器登记过该会话，不保证客户端进程仍在运行。标签页断开后连接器最多等待 60 秒，退出后可让原助手调用 `canvas_connect({})` 恢复有效配对。同一浏览器、站点、账号和工作空间下，支持 Web Locks 和 BroadcastChannel 的窗口共享连接状态。只有一个窗口执行指令，关闭它后其他窗口可自动接手。刷新或短时断网无需重新生成，退出账号或切换空间会断开本页连接，已保存的工作空间授权可以恢复。明确撤销才会取消对应的服务端授权。仅当前画布的授权不会写入浏览器存储。

同一配对号对应一个回环转发进程和一个活动标签页。读取和后台任务可以并行，画布编辑和切换按顺序执行。多个助手操作同一项目时请分工，避免同时修改同一图层。所有助手都能在授权范围内读写、删除、访问素材及启动计费任务。

## 开发与部署

前端的 `npm run dev` 和 `npm run build` 会通过 `frontend/scripts/build-canvas-mcp.mjs` 生成单文件连接器和 SHA-256 校验值。首次缺少依赖时脚本会根据 `mcp/package-lock.json` 执行 `npm ci`。部署时请同时发布 `dist/mcp.txt`、`dist/mcp/artoday-canvas.mjs` 和 `dist/mcp/artoday-canvas.mjs.sha256`，确保三个 URL 均直接返回文件内容。连接器只监听本机 127.0.0.1 的临时端口，浏览器主动发起连接。站点必须与 ARTODAY_ORIGIN 完全相符。

从源码运行连接器时，先在仓库根目录执行 `npm ci --prefix mcp`。将 MCP 客户端配置为在该目录下通过 stdio 启动 `node mcp/server.mjs`。如果客户端使用其他工作目录，请传入 [server.mjs](../../mcp/server.mjs) 的绝对路径。

| 工具 | 能力 |
| --- | --- |
| canvas_connect | 使用 Artoday 配对号和助手名称接入，或查看当前连接状态 |
| canvas_list | 工作空间授权下分页返回项目 ID、名称和当前项目 ID。每页 100 项，使用 offset 翻页 |
| canvas_open | 工作空间授权下用 projectId 在配对标签页打开画布并等待加载 |
| canvas_inspect | 分页读取图层摘要、文字、选区和连接关系。每页 100 项，使用 offset 翻页。不提供媒体文件、签名链接和对话记录 |
| canvas_create / canvas_trash | 工作空间内创建画布或将非当前项目移入回收站 |
| canvas_catalog / canvas_add / canvas_update | 查节点目录，新增文字、画板和工具，编辑属性和连线 |
| canvas_delete / canvas_undo | 删除图层并清理连线，撤销或重做编辑 |
| canvas_select / canvas_reorder | 选中定位、调整层级 |
| canvas_search / canvas_import | 检索账号素材、可用模特、全部视觉参考库及内置音效/音色库(sfx/voices)，按编号、商品页或图片链接导入 |
| canvas_upload | 上传 PNG、JPEG、WebP 图片或 MP3、WAV 音频，也可用已配对的 CLI 执行 `--upload 路径 项目ID` |
| canvas_run | 运行节点及所需上游，按正常规则计费。用 canvas_inspect 检查状态和输出 |
| canvas_notes | 一次新增 1 到 24 张文字便签 |
| canvas_arrange | 将选中的独立图片和文本按 1 到 8 列整理 |
| canvas_workflow | 指定 imageId 和 brief，创建图像解析 → 撰写提示词 → 生图草稿，提供 motion 时继续连接视频节点 |
| film_open / film_inspect | 打开/新建影视创作台或继承设定开下一集；读取项目总览、逐镜状态、台词本或导出 FCPXML v1.10 |
| film_setup / film_bible | 修改剧集设定与音视频模型；维护角色(≤12)/场景/道具、绑定演员多视角、生成/采用设定图 |
| film_scene / film_voices | 编辑场次、场面调度、分镜与剧本导入；查音色目录、人设捏音色、授权克隆干声、实测对白语速并自动对齐秒数 |
| film_mix / film_produce | 四总线配乐/环境音/转场音效、跨场自动 J/L-Cut 衔接、同期声纹锚点；同步画布、渲染、连戏质检、尾帧接戏、审核及合成导出 |
| video_analyze / video_measure_curve | 参考视频确定性拆镜分析（切点、12 类转场、动效事件、交错序列、主色板，可一键落影视分镜/画布便签）与单元素 44 种 GSAP 缓动曲线拟合/RMSE 对比（0 积分） |
| motion_templates | 检索与导出内置 60 套开源 HTML/GSAP 动效场景模板（HyperFrames Apache-2.0），读取结构化动效人格/时长/缓动/SFX 与 LUFS 规范（LottieFiles MIT + HyperFrames） |

在工作空间模式下，编辑工具必须携带和当前画布一致的 `projectId`。服务端仅向已配对的浏览器转发请求，浏览器在每次操作前通过现有项目列表与团队角色核对权限。

在 mcp 目录内执行 `npm test` 验证 stdio 通信、来源限制、共享配对、身份隔离和断开连接。单画布和工作空间连接均可访问账号的可用素材与模特，不能执行任意代码。示例见 [安装与调用说明](../../frontend/public/mcp.txt)。

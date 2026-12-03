# Denia

Electron + TypeScript 的本地 agent 桌面端，复用 `web/` 的 React 控制台。
宿主在进程内启动 HTTP/SSE 服务，窗口加载 `http://127.0.0.1:<port>`；前端只通过
相对 `/api` 与事件流通信，构建产物由宿主同源提供。

## 目录

- `electron/`：主进程、HTTP/SSE 宿主、agent loop、工具、MCP、子代理、
  浏览器、会话存储与桌面打包
- `web/`：React 控制台；Vite 开发服务器把 `/api` 代理到本地宿主
- `mobile/`：Flutter Android 远程客户端，扫码配对后在外网/LAN 调用桌面端
- `scripts/`：本地检查与联调脚本

权威的宿主说明、能力范围与目录细节见 [electron/README.md](electron/README.md)。
远程访问与移动端接入的接口契约见
[electron/REMOTE-ACCESS.md](electron/REMOTE-ACCESS.md)，Android 客户端实现见
[mobile/README.md](mobile/README.md)。

## 开发

要求 Node.js 22+。

```bash
cd electron
npm install
npm run dev        # 宿主 + Vite HMR + Electron；主进程/preload 改动自动重建重启
```

`npm run dev` 会自行在 `127.0.0.1:5173` 启动 Vite，并让 Electron 直接加载它；
`DENIA_VITE_PORT` 可换端口，已有前端地址时可用 `DENIA_WEB_URL` 跳过内置 Vite。

开发服务会监听 `electron/src`：主进程或 preload 改动会重新打包并自动重启 Electron。
`web/public` 下的静态资源（例如桌宠素材）变更也会重启 Electron；`web/src` 内的
前端代码走 Vite HMR，不需要重启。

只跑宿主（不启动 Electron，适合浏览器联调）：

```bash
cd electron
node scripts/serve.ts
```

前端单独开发（需要另开宿主）：

```bash
cd web
pnpm install
pnpm dev           # http://127.0.0.1:5173
```

宿主默认监听 `127.0.0.1:43655`，Vite 默认把 `/api` 代理到同一端口；
可用 `DENIA_API_URL` 覆盖。`DENIA_HOME` 默认为 `~/.denia`，会话、设置、凭据、
项目记录与记忆都存放在这里。

## 引用对话

- 点输入框左侧 **＋**，在 **项目会话** 中选择其他会话。可快捷引用该会话最近的对话，也可加载更早的消息、在已加载的内容中搜索并多选。
- 点输入框上的引用标签，可以预览、改标题、删减正文；也可以移除或叠加其他引用。不写问题直接发送时，Denia 会请模型概括这些引用。
- 发送后的引用以快照保存在新消息中，可以展开查看；源对话后续修改或删除不会改变已发送内容。运行时排队和对话回退也会保留引用。

对话引用只包含用户与助手的可见正文，不复制内部指令、推理、工具结果或附件。单条引用最多 64 KiB，每次发送合计最多 256 KiB、最多 32 条。引用作为参考材料发送给当前模型；请在发送前核对内容。

## 桌宠

在桌面端打开 **设置 → 外观 → 桌面宠物**，可直接选择像素猫 **墨团（Inkling）**、月牙白鲸 **月汐（Moontide）**，或背着暖色灯笼的 **提灯蜗蜗（Lantern Snail）**，无需安装。点击互动，按住拖动，右键可回到 Denia 或收起桌宠。

默认不显示，初始角色为墨团。切换角色、大小、位置或播报模式都会立即保存并在重启后恢复；浏览器和移动端不会弹出桌宠。

想创建自己的桌宠，直接在 Denia 对话里描述，例如：“做一只奶油色小狐狸，戴蓝围巾，绘本风；开心时眯眼笑。”内置技能 `desktop-pet-creator` 会按描述绘制角色和三种表情。安装到本机后，在 **设置 → 外观 → 桌面宠物** 点击 **刷新角色列表** 并选用。自创角色不会覆盖内置角色，也不会自动切换当前桌宠。

**任务播报**只控制桌宠气泡：主会话一轮完成、未能完成、等待审批或需要回答时，点气泡可以回到对应会话。取消不报喜，子代理和历史事件不播报。提示音在 **设置 → 通用 → 消息提示音** 中单独开关，关闭桌宠也会生效；完成与失败使用不同音调，不朗读任何内容。

## 检查与构建

```bash
powershell -NoProfile -File scripts/check.ps1             # Electron 类型检查 + 测试；前端测试 + 类型检查 + 构建
powershell -NoProfile -File scripts/check.ps1 -SkipBuild  # 跳过前端构建
```

Windows 安装包：

```bash
cd web
pnpm build                          # 测试、类型检查、Vite 构建与预压缩
cd ../electron
npm run dist                        # esbuild 打包宿主 + NSIS 安装器
```

产物在 `electron/release/Denia-v<version>-windows-x64-setup.exe`。
发布流程见 `.github/workflows/electron-release.yml`：手动 dispatch，或推送与
`electron/package.json` 版本一致的 `v*` 标签。

测试网关：`node scripts/mock-gateway.mjs` 在 `127.0.0.1:8788` 提供 OpenAI
兼容接口，注册 `http://127.0.0.1:8788/v1` 即可在没有真实密钥的情况下跑通
agent loop。

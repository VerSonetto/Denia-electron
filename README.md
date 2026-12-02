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
npm run dev        # 启动宿主 + Vite HMR + Electron，前端改动即时生效
```

`npm run dev` 会自行在 `127.0.0.1:5173` 启动 Vite，并让 Electron 直接加载它；
`DENIA_VITE_PORT` 可换端口，已有前端地址时可用 `DENIA_WEB_URL` 跳过内置 Vite。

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

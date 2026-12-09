# Denia Electron（进行中）

Electron + TypeScript 版的 Denia。前端 `web/` 原样复用：它只通过
HTTP/SSE 与宿主通信，因此宿主在进程内起一个本地 HTTP 服务，窗口直接加载
`http://127.0.0.1:<port>`，相对 `/api` 路径与事件流都不需要改。

## 当前范围

已经跑通的主链路：

- **agent loop**：turn/step、流式 chunk、工具调用、并行执行、取消、死循环检测
- **LLM 适配器**：`openai-completions`、`openai-responses`、`anthropic-messages`、
  `gemini-generate-content`，共享 `StreamAssembler` 保证四条流发出同一套 `StreamChunk`
- **会话存储**：沿用旧版的 `~/.denia`，`sessions/<id>/session.jsonl` 格式
  对齐（header version 0 / UUID id / seq 连续）；崩溃遗留轮次加载时补
  `turn-end {aborted, disposed}`
- **共享配置**：读取 `settings.yaml` 的 `llm-openai.providers`、从
  `.credentials.yaml` / 环境变量解析 `apiKeyEnv`；项目读写 `projects.json` 的 map+order 结构（一个项目可包含多个目录）；随附 preset（standard / creator / minimal）与旧版对齐
- **工具**：`bash`、`read_file`、`write_file`、`edit`、`ls`、`glob`、`grep`、
  `todo_write`、`exit_plan`、`skill`
- **bash 运行体验**：stdin 关闭、非交互默认环境（`GIT_PAGER`/`PAGER`/
  `GIT_TERMINAL_PROMPT`/`NO_COLOR`）；默认前台等待到期后仍在运行的命令自动
  转入后台任务（显式 `timeout_ms` 仍按超时终止），后台任务 `timeout_ms: 0`
  表示不超时；`job_output` 支持有界等待，大输出走产物分页
- **shell 选择**：`bash` 工具与后台任务跟随系统默认终端——Windows 读取
  Windows Terminal 默认 profile 的 commandline（PowerShell / cmd / Git Bash /
  WSL 都识别），Windows Terminal 不是默认终端或配置不可读时回退 `ComSpec`；
  PowerShell 命令自动加 UTF-8 前导，避免 `>` 写出 UTF-16
- **权限（三层模型）**：四个预设 = 沙箱档案 × 审批策略 × 审批人——
  只读 / 项目编辑 / 自动审批（Approve for me）/ 完全访问；四值决策
  （allow / prompt / prompt-user / forbid）；五值审批（accept、accept-for-session、
  accept-with-rule、decline、cancel）；execpolicy 命令前缀规则
  （`<home>/execpolicy.json`，批准时可持久化 allow 规则）；自动审批用模型
  按严格 JSON 审查，超时/失败一律拒绝；项目记忆写入是独立的 memory-write 类
- **审查面板**：按项目目录聚合 Git 状态；同一仓库自动去重；可切单个目录审查、Diff、提交与推送，也可对全部目录批量提交/推送；非 Git 目录显式标注
- **HTTP/SSE 宿主**：会话列表/创建/快照/分页/发消息/取消/引导、follow SSE、
  全局事件 SSE、模型目录与流式 chat（提示词优化 / 连通性探测）、设置、项目、
  文件树/文件读取/HTML 预览资源、审批应答
- **MCP**：stdio / Streamable HTTP / HTTP+SSE 三种传输；`mcp__<server>__<tool>`
  命名与冲突过滤；已连接工具的完整参数定义直接声明在工具面上（首次调用即执行），
  `mcp_list` 仅作清单发现；`tools/list` 游标翻页、按字符分页与
  `result_id` 续读（续读不重新执行外部工具）；`/api/mcp` 管理端点（增删改、
  启停、重连、逐工具开关）与 `settings.yaml` 的 `mcp` 命名空间持久化
- **子代理 / 后台任务**：内置 explore / develop / verify + 用户级/项目级定义
  （YAML frontmatter + Markdown）；`spawn_agent` / `fork_agent` /
  `create_subagent` / `send_message` / `list_agents` / `wait_agent` /
  `interrupt_agent` / `session_trace`；冻结工具授权、只读权限上限、禁止再派遣、
  后台执行；两者共用同一完成生命周期：结果先落 `agent-inbox`，模型动作中
  等待、`step` 边界转 `agent-delivery`，模型空闲则立即唤醒；
  fork 只复制已闭合历史；`/api/subagent-profiles`、`/api/subagent-tools`
  与 `/api/sessions/:id/agents`
- **计划模式的委派边界**：计划模式隐藏并拒绝 `spawn_agent` / `fork_agent` /
  `create_subagent`，只开放 `spawn_plan_agent`。该工具没有可配置面（只收
  `prompt` 与可选 `description`），固定使用内置只读调研角色与只读工具集
  （读取、检索、知识库、轨迹、向父代理汇报），不支持 profile、inline、模型或
  权限参数，退出计划后也不升级。父会话切入 plan 会暂停已有执行型子代理、
  取消其当前轮次并清理后台任务；`send_message` 不能唤醒它们，重启恢复也不会
  自动续跑。子代理的执行授权以持久化 descriptor 为准，实际派发前统一复核，
  隐藏工具被模型直接调用时会得到可读拒绝。
- **技能**：项目/用户/内置分层发现，`SKILL.md` + 资源读取，`skill` 工具，
  `<available_skills>` 目录注入，`/api/skills` 管理端点与 `disabled-skills.json`
- **项目记忆**：`<home>/memories/projects/<slug>-<sha16>/memory/` 桶；
  `MEMORY.md` 索引注入（剔除历史区、行/字节预算）；memory-write 权限类；
  `/api/memories/projects` 列表/读写/检索/重建/体检
- **项目指令**：`AGENTS.md` 每个所选项目目录根各读一个（外加全局 `~/AGENTS.md`），
  子代理仅项目级；按正文变化幂等注入；`/api/global-rules` 读写
- **标题 / 上下文**：首轮后后台生成 `session-title`；`/context-breakdown`
  近似 token 拆分与压力；手动/自动压缩按方法链归档或摘要并落
  `compaction-summary`
- **终端**：右侧面板交互式 PTY（Windows ConPTY / Unix pty）；`/api/terminals`
  管生命周期、WebSocket 双向传字节；回滚缓冲、重连 replay、尺寸同步、
  退出码、32 个上限，服务端代答 shell 的光标位置查询
- **Electron 壳**：主进程起宿主，窗口加载 UI
- **窗口**：无边框自绘标题栏支持最小化、最大化、关闭与原生拖动。桌面端的「设置 → 外观」可开启像素桌宠；它使用独立的透明置顶窗口，本机偏好存放在 `<home>/desktop-pet.json`。

尚未迁移：渠道（微信 / QQ Bot）；真实 OS 沙箱仍未实现（只读档靠命令
证明 + 工具层路径限制兜底）。渠道端点返回空状态或 501，不影响已迁移的能力。

远程访问（局域网直连 / 设备配对）已实现，接口契约见
[REMOTE-ACCESS.md](REMOTE-ACCESS.md)。对外地址由设置中的 `publicUrl` 提供，
可用于反向代理或隧道；宿主本身不内置隧道进程。

## agent 内核

agent 内核是 Denia 自己的 turn/step 循环，不依赖外部 agent 框架：

- `agent/loop.ts`：从会话日志重建模型可见历史，执行注入、microcompact、
  自动摘要、冻结 system 前缀、工具调用、并行执行、权限 gate、审批、
  loop guard 与最大步数收束；
- `llm/`：三套协议适配器共享 `StreamAssembler`，把 provider 事件统一成
  `StreamChunk`；
- `agent/prefix.ts`：冻结 system 前缀；提示词变化以注入消息追加，避免破坏
  provider 的前缀缓存。

关键设计：

- **日志是唯一事实源**：每个 turn 从 `sessions/<id>/session.jsonl` 重建上下文，
  rewind、重启和子代理投影都沿用同一规则。
- **文件回退历史**：`session/file-history.ts` 用 SHA-256 内容寻址 + zstd 字典
  delta 保存写前版本，同一内容跨会话去重；旧 v1 索引在访问或启动维护时自动
  迁移，孤儿版本、子代理历史和已删会话残留由 GC 回收。回退先校验全部 blob，
  再原子替换文件；子代理写入归属根会话，父会话回退能恢复它们。
- **工具面与执行面分离**：只向模型声明当前权限可见的 schema；执行期仍保留
  隐藏工具，越权调用会得到 Denia 的可读拒绝，而不是“工具不存在”。
- **MCP 工具面**：已连接、已启用的 MCP 工具带完整参数定义进入工具面，模型第一次
  调用就真正执行；连接快照变化（重连、启停、逐工具开关）时重建工具包装。
- **Prompt cache**：OpenAI 发送 `prompt_cache_key`；Anthropic 在 system、最后一个
  tool、消息尾部与历史检查点放置 `cache_control`，并尽量冻结 system 与工具前缀。
- **提供商兼容**：继续读 `settings.yaml` 的 `llm-openai.providers`；自定义
  OpenAI 兼容端点只在 `defaultMaxTokens` 显式配置时发送 `max_tokens`
  （Anthropic 的 `max_tokens` 必填，保留默认值），不主动发送 `store`，避免
  严格网关拒绝请求。Gemini 原生协议走 `:streamGenerateContent?alt=sse`，
  密钥用 `x-goog-api-key`，并按 `thoughtSignature` 原样回放思考/工具调用 part。

- **同一模型的步骤编排**：不额外调用规划器或评审模型。固定提示保留决策、验证与权限约束，只为当前工具集提供路由指引；简单问题可直接回答。Responses 与 Anthropic 分别按原生项续接加密或签名的推理块；Gemini 把签名挂在对应的推理块或工具调用块上回放；Completions 的明文推理回放仍由提供商开关控制。
- **每步工具证据**：普通读取、搜索和命令输出在该步结算时分配共享预览预算，短结果照录，命令保留首尾；超额正文落为本会话产物，可用 `read_tool_output` 定点分页。用户决策、显式分页、报错及未完成诊断不参与额外缩减。没有分页权限或存储失败时退回原单工具上限；这是字符软预算，不是整个请求的 token 上限。
- **长会话**：压缩只读取模型可见的历史，最近两轮始终保留；在 `console.compaction.keepRecentTokens` 预算内尽量多保留原文；同一摘要窗口不重复请求。旧工具结果清理后仍可看到已有的退出码、后台状态和产物 ID。

### 上下文压缩

手动 `/compact` 按 `console.compaction.methodOrder` 选择方法，默认顺序
`remote → snapcompact → handoff → shake → soft`；裸命令只运行适合摘要/归档的
`remote → snapcompact → soft`，并以 `soft` 兜底。显式模式（`/compact soft`
等）只运行指定方法，失败不会偷偷改走别的路径。

- **模型能力**：`inputModalities` 可写在模型或提供商上。没有声明图片能力的模型
  不会被要求读取归档图片；视觉能力未知时也不会默认启用图片归档。
- **snapcompact**：旧历史在本地序列化、排版并渲染成 PNG 页，正文两端保留文字，
  中间放图片；不调用模型。工具结果默认裁剪到头尾，工具参数有独立上限。归档
  写入 `sessions/<id>/compaction-<id>.json`，日志事件只保存 `payload_id`。切换
  到文本模型时改读有界的文字视图，不会把图片发给不支持图片的端点。
- **soft / handoff**：`soft` 是独立的九节结构化摘要；`handoff` 复用当前请求的
  冻结前缀和工具面，在安全边界提交交接文档。两者都拒绝空摘要、工具调用和
  未完成输出。
- **remote**：配置 `compaction.remoteEndpoint` 后把转录文本发给远程摘要端点；
  同源端点复用当前提供商密钥，跨域端点只使用 `compaction.remoteApiKeyEnv`
  声明的凭据，避免把聊天密钥发给陌生域名。
- **失败与溢出**：提供商报上下文溢出时会压缩一次并重试该轮；图片/媒体超限
  和限流不会被误判为 token 溢出。压缩失败保留原始历史，不写入半份摘要。

```yaml
console:
  compaction:
    methodOrder: [remote, snapcompact, handoff, soft]
    keepRecentTokens: 20000
    # 可选：远程摘要端点；同源复用当前密钥，跨域需单独声明凭据引用。
    # remoteEndpoint: http://127.0.0.1:8788/summarize
    # remoteApiKeyEnv: DENIA_COMPACTION_KEY
```



在 `electron/` 下运行 `node --test test/step-evidence.test.ts test/summary-evidence.test.ts test/adapters.test.ts test/system-prompt.test.ts` 可用本机模拟网关复查输入规模、证据分页与协议续接。估算 token 不是供应商账单，模拟响应也不是任务正确率；测真实质量应固定模型、推理档位与任务，先比较验收通过率，再比较重复步骤、延迟和实际用量。

## 权限模型

每个会话存一份权限状态（`permission-selection` 事件），它是三个正交字段：

| 预设 | 沙箱档案 | 审批策略 | 审批人 |
| --- | --- | --- | --- |
| `read-only` | `read-only` | `on-request` | 用户 |
| `project-write` | `project-write` | `on-request` | 用户 |
| `approve-for-me` | `project-write` | `on-request` | 自动审查 |
| `full-access` | `danger-full-access` | `never` | 用户 |

- **沙箱档案决定“能做到什么”**：只读档拒绝一切写与网络，命令必须能被静态证明只读；
  项目档目录内写直接执行，区外写、删除、有写副作用的命令与网络访问走审批；
  完全访问无限制。没有真实 OS 沙箱，只读档由命令证明 + 工具层路径限制兵底。
- **审批策略决定“问了怎么办”**：`never` 不再询问，需审批的动作直接拒绝；
  计划模式（collaboration = plan）禁止一切写，`exit_plan` 必须人审。
- **审批人决定“谁答”**：`user` 走审批卡；`auto-review` 先给审查子代理，
  只把高风险/不确定的升级给用户。自动审批的审查请求不落 `approval-asked`
  （不弹审批卡），而是落 `auto-review` 事件（含风险等级、授权评分、理由）。
- **规则引擎**：`<home>/execpolicy.json` 可放命令前缀规则（allow / prompt /
  prompt-user / forbidden），多条命中取最严；批准时选“以后同类都允许”
  会把 allow 前缀写回该文件。
- **项目记忆写入**：`write_file` / `edit` 落在记忆目录内的 `.md` 归为
  memory-write，四档权限均放行；这些调用不受 `confined` 限制，也不触发审批。

旧的三档事件 `permission-mode`（read-only / auto-edit / plan / full）仍然写入，
现有 Web UI 不改也能正常工作；`approve-for-me` 在旧 UI 中显示为“自动编辑”。

## 上下文注入

模型看到的自动上下文走 `user-message {injected:true, channel}`，每个 step
开始时按通道刷新，内容未变则不重复发送：

- `project-instructions`：`AGENTS.md` 全文（system-reminder 框架）
- `skill-catalog`：`<available_skills>` 摘要列表
- `project-memory`：`MEMORY.md` 索引（仅主代理；子代理不注入）
- `agent-delivery`：子代理 / 后台任务完成通知、父子消息

`deriveHistory` 对上述基线通道只保留最新一条进入模型面；日志仍 append-only。
子代理目录与 MCP 纪律段在系统提示里，不占注入通道。

## 运行

```bash
cd electron
npm install
npm run typecheck
npm test
npm run build
npm start
```

开发模式用 `npm run dev`：它会构建宿主、启动 Vite（默认 5173）并让窗口加载
Vite 地址，前端热更新直接生效。`electron/src` 内的主进程 / preload 改动会自动
重建并重启 Electron；`web/public` 静态资源改动也会重启；`web/src` 走 Vite HMR。
`DENIA_VITE_PORT` 可换 Vite 端口，`DENIA_WEB_URL` 可复用已有前端地址；宿主端口由
`DENIA_PORT` 决定，默认 43655。

宿主默认监听 `127.0.0.1:43655`，home 为 `~/.denia`；项目注册表首次启动会把旧的 `workspaces.json` 迁移为 `projects.json`。可用环境变量覆盖：

- `DENIA_HOME`：会话、配置、项目记录的根目录
- `DENIA_INSTALL_DIR`：程序安装目录（打包版默认取 Denia.exe 所在目录；开发版取应用包目录）
- `DENIA_PROJECTS_ROOT`：未选择目录的项目的默认根目录（默认 `<DENIA_INSTALL_DIR>/projects`）
- `DENIA_PORT`：监听端口（`0` 表示随机）
- `DENIA_WEB_DIR`：前端构建产物目录（默认 `../web/dist`）
- `DENIA_WEB_URL`：开发时改加载 Vite 地址（`web/` 的 `/api` 代理需指向本宿主）
- `DENIA_SHELL`：覆盖 `bash` 工具与后台任务使用的 shell（默认跟随 Windows
  Terminal 的默认 profile；Windows Terminal 不可用时回退到 `ComSpec`，
  macOS/Linux 用 `bash -c`）
- `DENIA_OPENAI_BASE_URL` / `DENIA_OPENAI_API_KEY` / `DENIA_OPENAI_MODELS`：
  在既没有 `settings.yaml` 也没有 `config.json` 时构造默认提供商

提供商解析顺序：`<home>/config.json`（本地覆盖，测试/联调用）→
`<home>/settings.yaml` 的 `llm-openai.providers` → 环境变量/内置默认。密钥按
`apiKeyEnv` 先查进程环境、再查 `<home>/.credentials.yaml` 的 `refs`。
这三个文件由宿主监听：外部编辑后模型目录与下一轮对话立即使用新配置，无需重启进程。

本地覆盖文件示例（不存在时不需要创建）：

```json
{
  "providers": [
    {
      "id": "mock",
      "name": "Mock",
      "baseURL": "http://127.0.0.1:8787/v1",
      "protocol": "openai-completions",
      "apiKey": "",
      "models": [{ "id": "mock-1", "name": "Mock 1", "contextWindow": 128000 }]
    }
  ],
  "default": { "provider": "mock", "model": "mock-1" }
}
```

MCP 服务器配置写在 `settings.yaml` 的 `mcp.servers`（也可在设置页编辑）：

```yaml
mcp:
  servers:
    - id: fs
      transport: stdio
      command: npx
      args: ["-y", "@modelcontextprotocol/server-filesystem", "D:/work"]
      enabled: true
      disabledTools: []
```

## 构建安装包

```bash
# 1) 构建前端产物（在 web/ 下）
cd web
pnpm install
pnpm typecheck
pnpm exec vite build
node scripts/precompress.mjs

# 2) 打包 Windows NSIS 安装器
cd ../electron
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ \
ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/ \
npm run dist
```

产物：`electron/release/Denia-v<version>-windows-x64-setup.exe`。

安装器行为由 `build.nsis` 与 `build/installer.nsh` 控制:

- 全新安装显示目录选择页;已有安装记录时跳过目录页,覆盖到原来的位置。
- 安装/卸载前自动结束正在运行的 Denia(含内置服务)。
- 应用内更新静默安装并自动拉起新版本;手动安装由完成页启动。

说明：

- 应用身份是 `Denia` / `dev.denia.app`，安装到 `%LOCALAPPDATA%\Programs\Denia`。
  用户数据仍在 `~/.denia`，与旧版共用。
- 更新检查指向本仓库的 Release（`VerSonetto/Denia-electron`）：拉最新版本、
  校对 `SHA256SUMS.txt`，然后启动安装包。
- `pnpm build` 会先跑前端 QA 套件；若本机缺少联调环境导致个别套件失败，
  直接跑 `pnpm exec vite build && node scripts/precompress.mjs` 仍可生成产物。
- 打包使用 `build/icon.ico`（由 `128x128@2x.png` 生成的 256×256 图标）。
- 静默安装：`Denia-v0.6.1-windows-x64-setup.exe /S`（默认按用户安装，无需管理员）。

## 目录

```
src/
  main.ts                 Electron 主进程（起宿主 + 开窗口）
  host/server.ts          本地 HTTP/SSE 宿主与静态资源
  host/services.ts        loop ↔ MCP / 子代理 / 技能 / 记忆 / 注入的接缝
  agent/loop.ts           turn/step 主循环
  agent/history.ts        会话事件 → 模型消息（基线通道折叠、压缩区间）
  agent/system-prompt.ts  基础提示 + 子代理角色/约束 + 额外段
  agent/session-title.ts  标题生成
  agent/compact.ts        压缩方法链（soft / handoff / snapcompact / remote）
  agent/compaction/       切点、归档布局、序列化与方法配置
  mcp/                    协议、三种传输、客户端、进程池、设置
  subagents/              定义仓库、派遣解析、后台运行时
  skills/                 分层发现、解析、管理、内置技能
  context/                项目记忆、项目指令
  llm/                    三个协议适配器 + 共享 SSE/块组装
  terminal/               交互式 PTY 会话、回滚缓冲与事件流
  session/store.ts        JSONL 会话日志
  tools/                  bash / 文件 / 搜索 / todo / mcp / skill
  config.ts               提供商、home、设置描述
builtin-skills/           随包内置技能（skill-creator / denia-guide / browser-guide）
scripts/
  build.mjs               esbuild 打包
  dev.mjs                 打包后启动 Electron
  serve.ts                只跑宿主（浏览器联调用）
  mock-gateway.ts         UI 联调用的 OpenAI 兼容 mock
```

## 验证现状

- `npm run typecheck` 通过
- `npm test`：264 个用例全部通过，覆盖 turn/step 主循环、三种协议的
  桥接、权限/审批、MCP 三种传输、父子代理派遣/完成投递/fork、技能、
  项目记忆、项目指令、标题与手动压缩、shell 解析、交互式终端与取消收尾
- 前端 `cd web && npx tsc -b && npx vite build` 通过
- `DENIA_SMOKE_SHOT=<png>`：Electron 启动后自动截图退出，用于验证真实窗口
  加载（本次迁移已用真实构建产物截图确认）

## 下一步建议

1. 渠道（微信 / QQ Bot）
2. 真实 OS 沙箱
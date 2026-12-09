# Denia Mobile

Denia 的 Android 远程客户端，用 Flutter 编写。手机通过桌面端已经提供的远程访问端口，使用配对换来的设备令牌访问同一套 `/api/*`，因此会话、模型、工具执行与审批都留在电脑上，手机只负责查看、输入与确认。

服务端契约以 [`electron/REMOTE-ACCESS.md`](../electron/REMOTE-ACCESS.md) 为准；本目录是它的原生客户端实现。

## 功能

- 扫码配对：解析 `denia://connect?v=2&p=…`，按 `priority` 逐个探测候选地址，先核对 `serverId` 再兑换令牌。
- 私有中继：端到端加密的 WebSocket 隧道；中继只看到密文。手机仍用普通 HTTP/SSE 客户端访问本地回环代理。
- 候选刷新：连接成功后重读 `/api/remote/status` 的 `relayCandidate` / `publicUrl`，桌面重启或隧道换地址后自动更新。
- 手动配对：输入桌面端地址（可省略 `http://`）与 8 位配对码；大小写、连字符不敏感。
- 多台电脑：保存多组配对记录，启动时连接上次使用的一台，可随时切换或解除配对。
- 会话：最近会话列表、运行状态、新建会话（选择项目）、删除会话、下拉刷新。
- 工作区：新建托管工作区，或浏览电脑目录、新建文件夹后指定工作目录；创建后可直接开始会话。
- 对话：历史尾部加载、更早消息分页、SSE 实时增量、Markdown/代码块、思考过程折叠、工具调用与输出、中止与「引导当前轮次」。
- 提示词优化：用当前会话模型重写输入框草稿，带最近五轮上下文；支持取消和一键撤销，优化结果不会自动发送。
- 知识库：创建知识库，从手机选择 Markdown 文件或输入网页地址导入，查看来源进度、重试/取消/删除和文档章节；在对话输入区选用后按轮检索。检索命中的原文片段会作为本轮上下文发送给当前模型。
- 审批：`approval-asked` 卡片直接回到手机，支持允许一次 / 本会话允许 / 拒绝。
- 权限档位：只读、自动编辑、计划、自动审批、完全访问；改动立即在桌面端生效。
- 模型：读取 `/api/llm/catalog`，按会话选择模型，也可沿用桌面端默认。
- `/命令`：输入 `/` 显示 `/plan`、`/compact`、`/goal` 和当前会话允许用户调用的技能。
- 计划审批：在手机查看 Markdown 计划，提交批准、修订反馈或退出计划模式；审批结果在同一会话同步。
- 目标模式：可创建或编辑目标和预算、暂停、恢复、清除，并查看宿主记录的迭代、用量和校验历史。
- 上下文占用：圆环和详情使用与桌面端相同的宿主投影；会话事件、重连和回退会触发刷新。
- 断线：SSE 指数退避重连；SSE 被中间层缓冲时改用 25 秒长轮询（服务端事件到达即返回），不再每 2–3 秒短轮询；连续失败会并行探测 LAN / 私有中继 / 隧道候选，首个通过身份校验的地址胜出；令牌被撤销时停止重试并回到配对页。
- 断线判定：只认「持续没有确认过的帧」。握手成功不算连通记录，链路换成轮询时的 25 秒挂起也不算断线；重连期间的抖动有 6 秒宽限期，窗口内的恢复不产生任何提示。只有超过宽限期的中断才在顶部提示「重连中」，且恢复由后台完成，按钮只是用来跳过剩余退避。首屏快照失败会先自动补试三次，再展示宿主原话。
- 重连：中继 WebSocket 从 300 ms 起退避（上限 8 s）；回到前台立即唤醒中继并重建 SSE，不等退避计时器；线路切换在后端静默完成，不重建页面，也不打断正在输入的内容。
- 带宽：中继对 JSON / 文本响应按 `Accept-Encoding: gzip` 压缩后再加密，长会话历史和大目录明显少传字节。
- 安全存储：设备令牌与安装 id 只写入 Android Keystore 支持的 `flutter_secure_storage`，不落 SharedPreferences。

## 目录

```
lib/
  core/           JSON 读取、错误类型、格式化
  models/         配对载荷、服务器记录、会话 DTO、事件折叠
  data/           HTTP/SSE 客户端、配对流程、私有中继 E2EE/代理、安全存储、服务器仓库
  state/          AppController（连接、列表、全局事件）
                  ChatController（单会话快照、流、审批、发送）
  ui/             配对、扫码、会话列表、聊天、设置、组件
test/             纯逻辑单测 + 本地 HttpServer 协议测试 + 首屏 widget 测试
```

关键设计：

- 对话界面沿用 Denia 的黑白配色，但借用参考项目的阅读优先层级：浮动标题件、无框正文、思考胶囊、单行工具调用、已完成回合折叠、分组工具过程和浮动输入岛。输入框只有一个主键：空闲有文字时发送；运行中无文字时停止；运行中有文字时发送引导。
- 结束的一轮会收成「已完成 · N 个工具调用 · M 条消息」一行，点开才显示思考、工具和中间消息；最终回答始终留在折叠外面。会话列表也使用同一套浮动标题和渐变页面。
- `DeniaApi` 对一个 base URL + 一个 Bearer 令牌；候选地址的探测与切换在 `PairingService` / `AppController` 中完成，不会把令牌发到身份不匹配的主机。
- `RelayTransport` 对上层暴露一个 `127.0.0.1:<随机端口>` 的本地 HTTP origin：把请求拆成加密隧道帧，
  再把响应/SSE 块写回本地 `HttpResponse`。所以会话、SSE、审批代码不需要知道中继的存在。
- `relay_crypto.dart` 与宿主 `relay-crypto.ts` 使用同一套 X25519 + HKDF-SHA256 + AES-256-GCM 帧格式；
  `test/relay_crypto_test.dart` 固定了密钥派生方向、计数器与篡改拒绝。
- `SseParser` 是增量解析器，支持分块、CRLF 跨包、多行 data、注释与 `retry:`；`/api/sessions/:id/follow` 和 `/api/events` 共用它。
- `ToolGroupView` 把连续 3 个以上工具调用收成一行，展开后以细线串联；`MarkdownView` 缓存解析树，流式重建不重复解析未变消息。
- 流式渲染分三层，与桌面端控制台同构：`stream_reveal`（纯函数：段落边界、围栏/表格安全点、字符积分、排空速率）、`reveal_pumps`（把增量喂进揭示节奏）、`stream_follow`（二阶阻尼弹簧跟随、预留落底空间、闭环背压、按读者滚动判定归属）。正文按段落揭示，从不切进未闭合的代码围栏或表格；思考正文按字符匀速吐出。
- 正文与思考用不同的揭示单位：Markdown 必须成段出现，否则半个围栏会让解析器重写读者已读的文字；思考是纯文本，逐字节奏恰好是「还在想」的信号。思考块折叠时显示最后一行摘要，展开后在自己的 260px 框内吸底跟随，长推理不会把答复顶出屏幕。
- 思考耗时由 `assistant-chunk` 的 `block-start`/`block-end` 事件时间测量，并跨 `assistant-message` 的整块替换保留，定稿后显示真实秒数而不是「持续了几秒」。
- `TranscriptFolder` 把 append-only 事件折叠为 UI 行：`assistant-chunk` 只用于实时预览，`assistant-message` 是最终权威；工具调用/结果按 `call_id` 配对；`approval-asked`/`approval-decided` 维护待审批状态。
- 工作区创建走 `/api/fs/dirs` + `/api/fs/mkdir` 在手机内浏览电脑目录；宿主拒绝带分隔符、`..` 和 Windows 保留名的文件夹名。
- 知识库导入用 Android 系统文件选择器读取 Markdown，再按私有中继 4 MiB 请求上限分批上传；宿主仍负责 2 MB/文件、20 MB/次的最终校验。导入进度复用 `knowledge-updated` 事件，仅在导入中做低频兜底刷新。
- 对话底部留白由输入区实际测量高度决定，知识库标签、审批卡、计划卡和大字体会一起改变留白，不再依赖固定估算。

## 开发

要求 Flutter 3.50+（Dart 3.14+）与 Android SDK（compileSdk 36）。

```bash
cd mobile
flutter pub get
flutter run                 # 连接真机或模拟器
flutter analyze
flutter test
flutter build apk --debug   # build/app/outputs/flutter-apk/app-debug.apk
flutter build apk --release # build/app/outputs/flutter-apk/app-release.apk
flutter build apk --release --split-per-abi --split-debug-info=build/symbols  # 每 ABI 约 20–26MB
```

Release 走 R8（`isMinifyEnabled` + `isShrinkResources`），规则在 `android/app/proguard-rules.pro`。
混淆关闭，`--split-debug-info` 把 Dart 符号拆到 `build/symbols/`，崩溃栈需要 `flutter symbolize` 还原时用它。

扫码默认用 mobile_scanner 内置的 MLKit 模型，装完即可扫码，不依赖 Google Play Services。
如果愿意用「首次扫码时下载模型」换取每个 ABI 少 ~5MB，在 `android/gradle.properties` 里加一行：

```properties
dev.steenbakker.mobile_scanner.useUnbundled=true
```

代价是没有 GMS 的机型、或下载模型时断网，扫码会停在「等待下载」；此时仍可粘贴配对链接或手输配对码。

> Windows 下如果 bash 直接调用 `flutter.bat` 出现 CRLF 错误，用
> `cmd.exe /c` 包一层再执行。

## 配对

1. 桌面端打开「设置 → 远程访问」，启用监听（默认主端口 + 1，例如 `43656`）。
2. 点「开启私有中继」，等状态变成「私有中继已连接」。
3. 点「生成配对码」，得到二维码 / 8 位码 / 指纹。二维码候选里 relay 优先，LAN 作为回家后的兜底。
4. 手机打开 Denia：扫码，或粘贴链接，或输入电脑地址与配对码。
5. 首次连接会核对 `serverId` 与二维码一致，再兑换令牌；成功后手机记住候选地址，断线时按优先级回退。

私有中继通过 Cloudflare Quick Tunnel 暴露宿主中继，Cloudflare 只能看到密文。也可以不用中继：
局域网 `http://` 可用但不保密；跨公网直连需要自己配置 HTTPS 反向代理或隧道。App 为此在
manifest 中开启了 `usesCleartextTraffic`，仅用于局域网直连。

## 远程被禁用的能力

与桌面端一致，以下端点在远程来源一律 403，手机端不提供入口：

- 原生文件选择器（会弹在电脑屏幕上）
- 在电脑上打开 GUI 应用
- 安装宿主机更新
- 宿主机的 CDP 浏览器

图片/附件的**发送**暂未实现（桌面端契约支持 `images`，手机输入区只发送文本）。历史消息里的图片会显示。

## 测试覆盖

- 配对链接解析、候选排序/去重、过期与损坏载荷；relay 候选刷新与 LAN 保留
- 私有中继加密：X25519/HKDF 双向密钥、AES-GCM 往返、篡改/重放/跳号拒绝、隧道帧边界
- 磁盘/安全存储仓库的往返与损坏容忍
- SSE 分块/CRLF/多行 data/心跳/关闭冲刷
- 链路状态：未确认的连接不算断线；宽限期内的重连抖动保持静默；长时间中断降级提示后自行恢复；SSE 换长轮询期间不报断线；首屏失败自续重试
- 事件折叠：流式合并、权威消息替换、工具配对、审批、权限、失败收尾
- 本地 `HttpServer` 上的真实 HTTP/SSE：Bearer 头、状态、会话分页、prompt、401 错误映射
- 配对流程：错误身份跳过、正确身份兑换、429、手动码归一化
- 工作区：目录浏览器路径拼接、项目列表与托管根目录、创建请求
- 知识库：Markdown 分批上限、名称/大小校验、来源进度与文档预览解析
- 提示词优化：请求取消、模型/会话参数、返回正文清洗
- 大字体小屏：工作区创建、知识库选择与输入区标签不溢出
- 未配对首屏 widget 测试

模拟器端到端（真实 relay）：

```bash
# 宿主另开终端启动，并开启远程访问/私有中继后生成配对链接
adb install -r build/app/outputs/flutter-apk/app-x86_64-release.apk
adb shell am start -n dev.denia.mobile/.MainActivity
# 在 App 里粘贴 denia://connect?v=2&p=…；创建会话并发一条消息
```

已验证：模拟器扫码/粘贴链接配对 → 中继 E2EE → 会话列表分组 → 新建会话 → prompt →
reasoning / todo_write / bash 工具卡 → 最终回复全部经 relay 实时到达；重启 App 后从安全存储恢复并重连。

## 已知限制

- App 在后台时系统可能挂起 SSE；回到前台会立即唤醒中继并重建尾部流、补齐事件。没有接入 FCM 推送。
- 一次只连接一台电脑；切换时根页面会重新连接。
- 解锁依赖设备系统锁屏；未额外加生物识别。
- release 构建目前沿用 debug 签名，正式分发前需要配置自己的 keystore。

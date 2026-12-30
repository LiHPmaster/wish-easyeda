# wish-easyeda 独立桌面界面 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 对外交付一个独立窗口的桌面软件界面（自有品牌、自有引导与模型配置、自有许愿对话 + 板子看板），不再把 DSH Web UI 直接展示给用户；DSH 仅作为后台框架（SDK stdio 协议）驱动。

**Architecture:** 新增 `packages/wish-desktop`：Node 无依赖后端（自有 HTTP/SSE 服务）+ 原生前端静态资源；后端以 `DSH_HOME=<appHome>/dsh-home` 启动 `dsh --profile wish-app --patch <model.patch.yml>`（`dsh-base` + `dsh-sdk-app` + `wish-easyeda-bundle`），实现 `dsh-sdk-protocol` 的 JSON-RPC 行协议（initialize / session/query / session.event / session.status / shutdown）；模型通过 `@deepseek-ai/dsh-llm-pi-ai/provider` 插入路由 `wish-model`（OpenAI 兼容 = `openai-completions`，Anthropic 兼容 = `anthropic-messages`），API Key 只通过子进程环境变量 `WISH_MODEL_API_KEY` 传入，不写入 profile 配置。桌面窗口用本机 Edge/Chrome 的 `--app=http://127.0.0.1:<port>/` 无地址栏窗口（窗口标题/图标/界面全部自有，独立 user-data-dir）。

**Tech Stack:** Node 24 原生 TypeScript（`.ts`，import 带后缀），`node --test`，原生 HTML/CSS/JS 前端（无构建、无 CDN、无 npm 新依赖），Edge/Chrome app 模式窗口。

**Spec:** 用户需求（2026-12-30）：独立软件独立窗口；不要 DSH 界面、不要登录 DeepSeek；模型配置支持 OpenAI 兼容 / Anthropic 兼容两种接口格式（二选一 URL、API Key、模型名）；顶多显示/引导立创 EDA 本机状态；DSH 只作为框架跑在后端。接口事实来自 `node_modules/@deepseek-ai/dsh-sdk-protocol`、`dsh-sdk-jsonrpc-server`、`dsh-llm-pi-ai` 的 README 与实机探针验证。

## Global Constraints

- 不新增 npm 依赖；不改 DSH 内核；纯血 DSH（DSH 作为运行时框架，模型配置走官方 `dsh-llm-pi-ai` 扩展点 / SDK 协议）。
- 不调真实大模型做测试（无用户 Key）；自动化测试用 stub DSH 子进程或在 `WISH_DESKTOP_STUB=1` 下模拟 SSE 事件；界面截图用本机 Edge headless。
- 应用数据目录默认 `~/.wish-easyeda`，可用 `WISH_EASYEDA_HOME` 覆盖；测试必须用临时目录并清理，不污染用户真实 `~/.wish-easyeda`。
- API Key 不回传前端（GET 返回 `hasApiKey`），不落日志、不写进 patch/profile 文件；`config.json` 以 0600 权限写入。
- 不修改既有 `packages/eda-engine` / `eda-bridge` / `eda-pipeline` / `wish-easyeda-bundle` 行为（可复用 `detectLceda`）；不改 `bin/wish-easyeda.mjs` 的 DSH web 启动（作为 `start:dsh-web` 保留）。
- 中文界面文案专业中性；不出现 “DeepSeek Harness / DSH” 等品牌字样（后端代码/文档除外）。
- 只关闭自己打开的 lceda-pro 会话；临时目录用 `%TEMP%` 并清理。
- 不切分支 / 不 merge / 不 push / 不派生对话。
- 界面不能长得像 DSH：独立配色、排版、品牌、引导流程；允许参考常见桌面聊天+看板布局。

---

### Task 1: 后端基础 — 配置、DSH profile 引导、provider patch、SDK 客户端、HTTP/SSE 服务

**Files:**
- Create: `packages/wish-desktop/package.json`（`"name":"wish-desktop","type":"module"`）
- Create: `packages/wish-desktop/src/config.ts`
- Create: `packages/wish-desktop/src/dsh.ts`（profile 引导 + patch 生成 + SDK JSON-RPC 客户端）
- Create: `packages/wish-desktop/src/server.ts`（HTTP/SSE + 看板/导出）
- Create: `packages/wish-desktop/test/config.test.ts`、`packages/wish-desktop/test/server.test.ts`、`packages/wish-desktop/test/dsh.test.ts`

**实现要求：**

1. `config.ts`
   - `appHome()`：`process.env.WISH_EASYEDA_HOME || path.join(os.homedir(), '.wish-easyeda')`。
   - `ModelConfig { format: 'openai' | 'anthropic'; baseURL: string; apiKey: string; model: string; onboarded: boolean }`。
   - 默认 URL 建议：openai → `https://api.openai.com/v1`，anthropic → `https://api.anthropic.com/v1`（前端可预填/切换，但用户可改）。
   - `loadConfig()` / `saveConfig()` 读写 `<home>/config.json`（0600；不存在返回 null）；`sanitizeConfig(cfg)` 去掉 apiKey，返回 `{format, baseURL, model, onboarded, hasApiKey}`。
   - `validateModelConfig(input, existing?)`：format 只能是 `openai|anthropic`；baseURL 必须 `http(s)://`；model 非空；apiKey 若输入为空且 existing.hasApiKey 则沿用旧 Key，否则必须非空；`onboarded` 由保存时置 true。错误信息中文、中性。

2. `dsh.ts`
   - `DSH_BIN`：`resolveRepoRoot()`（从 `import.meta.url` 向上找到含 `packages/wish-easyeda-bundle` 的目录）下的 `node_modules/@deepseek-ai/dsh/lib/bin.js`。
   - `ensureProfile(homeDshDir)`：`<appHome>/dsh-home/profiles/wish-app/package.json` 不存在或 bundles 里没有 `wish-easyeda-bundle` 时执行：
     - `node <DSH_BIN> --profile wish-app --from-default-profile sdk --help`（env `DSH_HOME=<appHome>/dsh-home`，超时 120s；创建 profile；忽略 help 退出码但检查 profile 目录生成）
     - `node <DSH_BIN> plugin --profile wish-app add <绝对路径 packages/wish-easyeda-bundle>`（同样 env，超时 180s；幂等：已包含则跳过）。
     - 实测这两个命令可离线成功（`link:` 依赖，约 100ms）；失败时抛带 stderr 的中文错误。
   - `writeModelPatch(file, cfg)`：写 YAML 文件（不含密钥）：
     ```yaml
     - insert:
         - id: wish-easyeda-model
           name: '@deepseek-ai/dsh-llm-pi-ai/provider'
           config:
             provider: wish-model
             displayName: 用户模型
             apiKeyEnv: WISH_MODEL_API_KEY
             api: openai-completions   # anthropic 时 anthropic-messages
             baseURL: <cfg.baseURL>
             models:
               - id: <cfg.model>
     ```
     （字符串做 YAML 单引号转义，防止 URL/model 中含特殊字符破坏 YAML。）
   - `DshSdkClient` 类：`start({homeDshDir, patchFile, apiKey, cwd})`：spawn `node <DSH_BIN> --profile wish-app --patch <patchFile>`，env `DSH_HOME`、`WISH_MODEL_API_KEY`、继承 PATH；stdin/stdout 按行 JSON-RPC（忽略非 JSON 行，例如 bundle 的 `[wish-easyeda] domain-lock loaded` 日志；stderr 收集到环形缓冲用于诊断）；`request(method, params, timeoutMs)` 按 id 匹配响应；`onNotification(cb)`；`initialize({cwd, provider:'wish-model', model})` 必须等待成功返回；`query(sessionId, text)` 发送 `session/query { sessionId, contentBlocks: [{ type: 'text', text }] }`；`shutdown()` 发 `shutdown` 后 kill 子进程；子进程意外退出时通知 onExit（前端显示可重试错误）。
   - 事件归一化函数 `normalizeSessionEvent(evt)`（从 `session.event` 的 `event` 字段）：
     - `user/message`（source.kind==='user'）→ `{ kind:'user', text }`（提取 content 中 text block）
     - `assistant/message` → `{ kind:'assistant', text, toolCalls? }`（从 message.content 提取 text / tool-call blocks；若目前只靠它也可，txt 流式由 `assistant/attempt` 的 `stream[].chunk` 处理）
     - `assistant/attempt` → 遍历 `stream[].chunk`：`text-delta` → `{ kind:'delta', text }`，`reasoning-delta` 可忽略或 `{kind:'reasoning-delta'}`；`finish.reason.kind==='error'` → `{ kind:'error', message }`
     - `tool/call` → `{ kind:'tool-call', callId, name, arguments }`（arguments 是 JSON 字符串）
     - `tool/result` → `{ kind:'tool-result', callId, isError, summary }`（summary：从 message.content 提取 text，截断 400 字）
     - `turn/end` → `{ kind:'turn-end', reason }`
     - 其他事件忽略。
     - `session.status` notification（running/idle）→ `{ kind:'status', status }`。
     - 单测用人工构造的事件对象断言归一化结果（不依赖真实模型输出）。

3. `server.ts`
   - 无依赖 Node `http` 服务；监听 `127.0.0.1`（端口参数，默认 3210，若占用测试传 0 用随机端口）。
   - 静态资源：`GET /` `/app.js` `/style.css` `/assets/*` 从 `packages/wish-desktop/public` 读取，正确 content-type，禁止路径穿越。
   - API（JSON，`Content-Type: application/json`；未知路由 404；错误统一 `{ok:false,error:'中文'}`）：
     - `GET /api/status` → `{ ok:true, onboardingRequired, config: sanitized, easyeda: LcedaInfo, workspace, home, stub }`；`easyeda` 通过 `detectLceda` 获取（超时 8s，失败返回 `{ detected:false, reason }` 不抛错）。
     - `PUT /api/config` → 校验保存 config；若 DSH 子进程在跑则重启（下次聊天时懒启动即可：直接 kill 现有 child 并置空）；返回 sanitized。
     - `POST /api/chat` body `{ sessionId?, text }` → 校验 text 非空且 config 完整；确保 SDK 子进程已启动并 initialize（cwd = `<appHome>/workspace`，先 mkdir）；生成/沿用 sessionId（`crypto.randomUUID()`）；调用 `query`；返回 `{ ok:true, sessionId }`；事件通过 SSE 广播。需要串行化：同一时刻只允许一个进行中 turn（若 status=running 返回 409 中文提示）。
     - `GET /api/events` → SSE（`text/event-stream`，`Cache-Control: no-cache`，`Connection: keep-alive`）；连接时先发 `event: snapshot`（当前归一化消息列表、sessionId、running 状态）；随后 `event: message` 推送每个归一化事件；每 15s 发 `: ping` 心跳；客户端断开清理。
     - `GET /api/board` → 扫描 `<workspace>/wish-out/*/report.json`（按 mtime 最新），返回 `{ ok:true, board: { planId, dir, projectPath, artifacts: { schPng, pcbPng, schBom, pcbBom }, checks, generated, exports } | null }`；artifacts URL 用 `/api/board/artifact?name=...`（按白名单文件名映射到最新 dir/artifacts，禁止任意路径）；exports 读取 `<dir>/exports/manifest.json` 摘要（files 数/目录）。
     - `POST /api/export` → 若无构建则使用 `<workspace>/wish-out/ui-case1`；spawn `node <repo>/packages/eda-pipeline/src/cli.ts case1 --out <dir> --export`（超时 300s，可注入 runner 供测试），返回 `{ ok, dir, stdout, stderr, exits }` 并广播 `board` 刷新事件；失败返回 `{ok:false,error}`（包含 stderr 末 500 字）。
     - `POST /api/open-folder` 可省略；不提供。
   - 模块导出 `createAppServer(opts)` 返回 `{ server, url, close, deps }` 供测试注入 `dsh` stub（`opts.runner?`/`opts.dshClientFactory?`）与 `opts.home`/`workspace`；测试用临时目录 + 假 DSH 客户端或 stub 模式，不调真实模型。
   - `WISH_DESKTOP_STUB=1` 模式：不启动 DSH；`/api/chat` 用内置脚本按 200ms 间隔通过 SSE 推送 user → delta → tool-call(wish_build) → tool-result → assistant → turn-end 假事件（仅用于界面开发/截图；`/api/status.stub=true`）；导出/看板仍需真实文件或返回无构建。
   - 单测覆盖：无配置时 onboardingRequired=true；PUT config 校验/保存/脱敏；chat 需要 config；stub 模式下 SSE 收到完整事件序列；board 扫描临时目录中的 report.json 并返回白名单 artifacts；路径穿越 404。

- [ ] Step 1: 写失败测试（config/dsh 归一化/server），跑 `node --test packages/wish-desktop/test/*.test.ts` 确认失败
- [ ] Step 2: 实现 config.ts / dsh.ts / server.ts
- [ ] Step 3: `npm test` 全量通过（不破坏现有 95 项）
- [ ] Step 4: 提交 `git add packages/wish-desktop && git commit -m "feat(desktop): 自有后端与 DSH SDK 接入"`

---

### Task 2: 自有前端界面（引导 + 许愿对话 + 板子看板）

**Files:**
- Create: `packages/wish-desktop/public/index.html`
- Create: `packages/wish-desktop/public/style.css`
- Create: `packages/wish-desktop/public/app.js`

**界面要求（不得出现 DSH 品牌/样式）：**

1. **首屏引导 / 模型配置（`onboardingRequired` 时全屏显示，可随时从右上角“模型设置”重新打开）：**
   - 品牌区：自绘制 SVG 图标 + 「许愿式硬件开发」+ 副标题「一句话，出规范原理图与 PCB」。
   - 环境检测卡片：显示本机嘉立创EDA专业版状态（已检测到 + 版本/路径，或未检测到 + 说明需安装 4.1.70+；提供“重新检测”按钮）；明确不要求登录 DeepSeek/任何账号（可写“本软件无需注册或登录账号；模型使用你自己的 API”）。
   - 模型配置卡片：
     - 「接口格式」二选一分段控件：`OpenAI 兼容` / `Anthropic 兼容`（切换时若 URL 为空或仍是另一格式默认值，自动填充该格式默认 URL，用户可改）。
     - 「接口地址（Base URL）」输入框（占位显示当前格式默认 URL）。
     - 「API Key」密码输入框（右侧眼睛切换可见；编辑时若已有 Key 显示占位“已保存，留空保持不变”）。
     - 「模型名」输入框（占位如 `gpt-4o-mini` / `claude-sonnet-4-5`）。
     - 「开始使用」主按钮：调用 PUT /api/config；成功后进入主界面；失败在卡片内红字显示后端错误（中文）。
   - 保存后把 onboardingRequired 置 false（后端 config.onboarded=true）。
2. **主界面（三栏：左侧边栏 + 中间对话 + 右侧板子看板）：**
   - 顶栏/左栏：品牌 logo + 「许愿式硬件开发」、模型徽标（显示格式 + 模型名）、「模型设置」按钮、“新建设计”按钮（清空当前会话 ID 并清空消息/板子视图，后端 session 新建）。左栏历史可只做当前会话条目（MVP）。
   - 中间：消息流：用户气泡（右对齐/浅色）、助手消息（带品牌头像）、工具活动卡片（`wish_plan` / `wish_build` / `board_inspect` / `board_check` / `board_export` 中文名映射，状态 spinner→完成/失败，小字显示参数/结果摘要）、错误提示条；底部输入框（多行自适应，Enter 发送 Shift+Enter 换行，发送中禁用并有停止外观）、快捷许愿 chips（如「做一个 USB-C 充电 555 呼吸灯板」）。
   - 右侧「板子看板」：空状态插画/文案（说一句话开始许愿 / 构建后显示原理图与 PCB 预览）；有构建后显示：
     - 两个预览图（原理图 `sch-sheet.png`、PCB `pcb-board.png`，点击放大 lightbox，支持重新加载缓存 bust）。
     - 校验清单（5 项 checks 通过/失败徽标、generated components/lines/vias、BOM 下载链接 sch-bom/pcb-bom）。
     - 工程路径（只读文本 + 复制按钮）与「导出制造文件」按钮（POST /api/export，进行中显示 spinner，完成后列出导出文件数与目录）。
   - 对话事件接入：启动时 `GET /api/status` + `EventSource('/api/events')`；收到 `user/assistant/delta/tool-call/tool-result/turn-end/error/status/board` 更新界面；`tool-result` 名称含 wish_build/board_export 后刷新 `GET /api/board`；delta 追加到当前助手消息（assistant 完整消息到达时以完整文本替换，避免重复）。
   - 视觉：自定义配色（例：暖白纸感背景 + 深墨蓝文字 + 电路橙/青绿点缀；或深色实验室风均可，但不能像 DSH）；清晰的卡片、圆角、阴影、状态色；中文字体系统栈；窗口 1280×840 下不溢出、可滚动；预览图 contain；全部静态资源本地内联 SVG，无外链。
3. **截图自检**：`WISH_DESKTOP_STUB=1 WISH_EASYEDA_HOME=<temp> node packages/wish-desktop/src/server.ts --port <p>` 启动后，用本机 Edge headless（`msedge.exe --headless=new --disable-gpu --screenshot=<png> --window-size=1360,860 --virtual-time-budget=3000 http://127.0.0.1:<p>/`）截取引导页；再用 PUT /api/config 保存临时配置后截主界面（可加 `?demo=1` 或先写 config.json 跳过引导；stub 模式下点发送或自动演示展示对话+看板）。Read 截图检查文字不重叠、布局不破损，至少迭代 2 轮。截图放 `%TEMP%` 不提交。

- [ ] Step 1: 写 index.html / style.css / app.js 初版
- [ ] Step 2: 真实启动 stub 服务，Edge headless 截图引导页与主界面，Read 检查并迭代 ≥2 轮
- [ ] Step 3: 跑 `npm test` 全量通过
- [ ] Step 4: 提交 `git add packages/wish-desktop && git commit -m "feat(desktop): 自有桌面界面（引导+许愿对话+板子看板）"`

---

### Task 3: 独立窗口启动器与文档、端到端验证

**Files:**
- Create: `bin/wish-easyeda-app.mjs`
- Create: `wish-easyeda.cmd`（Windows 双击入口，ASCII 内容：切到脚本目录后 `node bin\wish-easyeda-app.mjs`）
- Modify: `package.json`（`start` 改为 `node ./bin/wish-easyeda-app.mjs`；新增 `start:dsh-web`: `node ./bin/wish-easyeda.mjs`；可加 `desktop:dev`）
- Modify: `README.md`（对外启动方式改为独立窗口；旧 DSH Web 仅作为开发调试说明；说明模型两种接口格式、无需登录、数据目录）
- Create: `packages/wish-desktop/test/launcher.test.ts`（可测部分：Edge 路径探测纯函数、端口选择/参数解析；不真的弹窗）

**实现要求：**
- `bin/wish-easyeda-app.mjs`：
  1. 解析 `--port`（默认 3210，占用则自动找下一个空闲端口）；设置 `WISH_EASYEDA_HOME`（若未设）。
  2. 启动 `packages/wish-desktop/src/server.ts`（可用 `spawn(process.execPath, [serverTs, '--port', port])` 或直接 import 若用 .mjs 能 import .ts——Node 24 支持；简单起见 spawn 子进程并转发日志；退出时清理子进程）；等待 `GET /api/status` 200（最多 15s）。
  3. 找本机 Edge（`Program Files (x86)/Microsoft/Edge/Application/msedge.exe`、`Program Files/Microsoft/Edge/Application/msedge.exe`、`%LOCALAPPDATA%/Microsoft/Edge/Application/msedge.exe`）或 Chrome；以 `--app=http://127.0.0.1:<port>/ --window-size=1360,860 --user-data-dir=<appHome>/window --no-first-run --no-default-browser-check` 启动；等待其退出后关闭服务并退出（用户关闭窗口即退出程序；用 `spawn` 非 detached 监听 exit）。若找不到浏览器，打印 URL 并尝试系统默认打开（`start`/`cmd /c start`）。
  4. 不自动打开额外浏览器标签；app 模式无地址栏、无标签页，标题由页面 `<title>许愿式硬件开发</title>` 决定。
- 端到端验证（可写 `scripts/verify-desktop-ui.mjs`）：
  - 用临时 `WISH_EASYEDA_HOME` + `WISH_DESKTOP_STUB=1` 启动 server，断言 `/` HTML 含「许愿式硬件开发」且不含 `DeepSeek Harness`/`DSH` 可见品牌字样（可检查 HTML+JS 字符串）、`/api/status` onboardingRequired=true、PUT `/api/config`（伪造 key）后 onboardingRequired=false、POST `/api/chat` 后 SSE 在 5s 内收到 delta/tool-call/tool-result/turn-end、`/api/board` 返回 null（无构建）；再用临时目录伪造 `wish-out/case1/report.json` + artifacts 断言看板返回白名单 URL；输出 `VERIFY_DESKTOP_UI_OK`。
  - 用真实 `node bin/wish-easyeda-app.mjs` 无法在无交互测试中保持窗口；改为验证 `--print-url`/`--no-window` 或只测 server + Edge headless 截图即可（报告说明）。
  - 真实 DSH 握手验证（不调模型、不花钱）：在临时 `WISH_EASYEDA_HOME` 下调用 `ensureProfile` + `writeModelPatch` + 启动 `DshSdkClient` + `initialize`（指向 `http://127.0.0.1:9/v1` 假端点），确认返回 `serverInfo.name === 'deepseek-harness-sdk-runtime'` 后 `shutdown`；可写成 `scripts/verify-desktop-dsh-handshake.mjs` 输出 `VERIFY_DESKTOP_DSH_OK`。不要发送真实 prompt。
- 收尾：`npm test` 全量通过；跑上述两个 verify 脚本输出 OK；报告写进 `.superpowers/sdd/2026-12-30-desktop-ui/report.md`。

- [ ] Step 1: 实现启动器 + cmd + package.json/README 更新
- [ ] Step 2: 写并跑 `scripts/verify-desktop-ui.mjs`（输出 `VERIFY_DESKTOP_UI_OK`）
- [ ] Step 3: 写并跑 `scripts/verify-desktop-dsh-handshake.mjs`（输出 `VERIFY_DESKTOP_DSH_OK`，不调真实模型）
- [ ] Step 4: `npm test` 全量通过 + `git status` 干净（临时目录已清理）
- [ ] Step 5: 提交 `git add bin wish-easyeda.cmd package.json README.md scripts/verify-desktop-*.mjs packages/wish-desktop && git commit -m "feat(desktop): 独立窗口启动器与端到端验证"`

---

## 备注（给实现者）
- 实机已确认：`dsh --profile X --from-default-profile sdk --help` 创建 profile；`dsh plugin --profile X add <绝对路径 bundle>` 可离线 link；`--patch` 叠加 provider 路由可用；`initialize` 返回 `{"serverInfo":{"name":"deepseek-harness-sdk-runtime","version":"0.0.1"}}`；`session/query` 返回 `{kind:'prompt', messageId}`；事件通过 `session.event`（payload `{sessionId, event:{type,seq,time,data}}`）与 `session.status`（`{sessionId,status}`）通知；bundle 会在 stdout 打印 `[wish-easyeda] domain-lock loaded`，解析 JSON-RPC 时必须忽略非 JSON 行。`+` `assistant/message` 的 `message.content` 是 ContentBlock 数组（`type:'text'` 有 `text`）；`tool/result` 的 `message.content` 同样提取文本；`tool/call.arguments` 是 JSON 字符串。
- 路径基于 `import.meta.url` 解析，不依赖 cwd；Windows 下路径用 `path.join`。
- Node 24 无构建直接跑 .ts；测试文件用 `node --test`。

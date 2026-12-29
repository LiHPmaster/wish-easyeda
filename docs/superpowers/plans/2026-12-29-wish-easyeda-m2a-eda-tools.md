# M2a DSH 工具层（wish_plan / wish_build / board_inspect / board_check）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 DSH 里的 wish-easyeda Agent 首次能通过模型工具完成“许愿 → 用例 1 原理图 + PCB + DRC 0 + 报告/制品”，并把“方案卡 → 构建 → 查看/复验”串成一个真实可用的最小闭环。

**Architecture:** `eda-engine` 新增纯函数 `plan.ts`（请求文本 → 用例 1 方案卡）；`wish-easyeda-bundle` 新增 `tools.ts` 用 DSH `defineTool` 注册 4 个工具（`wish_plan`、`wish_build`、`board_inspect`、`board_check`），内部调用 `planCase1` 与 `eda-pipeline` 的 `buildCase1`；`index.ts` 在 `apply(ctx)` 中注册工具并保留域锁定钩子。工具状态（in-memory plans / last build）保存在插件闭包，单进程会话内有效。

**Tech Stack:** Node 24 原生 TypeScript，`@deepseek-ai/dsh-tools` 的 `defineTool`，`node --test`。

**Spec:** `docs/superpowers/specs/2026-12-29-wish-easyeda-design.md`（§3 组件职责 eda-tools、§4.1 模型可见工具、§4.2 build 流程）

## Global Constraints

- 纯血 DSH：不改内核；工具必须用 `defineTool`（不要手写裸 JSON schema）。
- 不新增 npm 依赖；不调用真实大模型；单元测试不调真实 `lceda-pro`（注入 fake build）。
- `wish-easyeda-bundle` 现状：`inject = ['tools', 'systemPrompt']`、`domain-lock.ts` 的白名单 `EDA_TOOLS` 保持 6 个名字不变（`wish_revise`、`board_export` 本任务暂不注册，后续里程碑补）。
- 工具返回规范 JSON 值（`output.schema` 用 `{ type: 'object', additionalProperties: true }` 的宽松对象）；`output.render` 生成简洁中文模型可见文本（含结构化 JSON 片段）。
- 工具 `execute` 遵守 `exec.signal` 取消（传递给 build 无需额外处理，但每次 await 前检查 `exec.signal?.throwIfAborted?.()` 可选；至少不要吞掉 `AbortError`）。
- 路径/输出目录：`outRoot = deps.outRoot ?? process.env.WISH_OUT_ROOT ?? join(process.cwd(), 'wish-out')`；构建目录为 `join(outRoot, planId)`。

---

### Task 1: 引擎 `plan.ts`（用例 1 方案卡）

**Files:**
- Create: `packages/eda-engine/src/plan.ts`
- Create: `packages/eda-engine/test/plan.test.ts`
- Modify: `packages/eda-engine/src/index.ts`（追加导出 `planCase1, type PlanCard`）

**Interfaces:**
- Produces（Task 2 依赖）：

```ts
export interface PlanCard {
  design: 'case1'
  title: string
  request: string
  blocks: Array<{ id: string; type: string; title: string; params: Record<string, number> }>
  parts: Array<{ ref: string; value: string; device: string; footprint: string }>
  nets: string[]
  assumptions: string[]
  warnings: string[]
}
export function planCase1(request: string): PlanCard
```

- [ ] **Step 1: 写失败测试 `packages/eda-engine/test/plan.test.ts`**

1. `planCase1('做一个 USB-C 充电的 555 呼吸灯')`：
   - `design === 'case1'`、`title` 为非空字符串含 `USB` 或 `呼吸灯`（断言 `/USB|呼吸灯/`）；
   - `blocks.length === 5`，`blocks.map(b => b.type)` 深等 `['usb-c-input','tp4056-charger','battery-1s','ne555-astable','led-indicator']`，每个 block 的 `id/type/title` 为非空字符串，`params` 为对象（`tp4056-charger.params.iCharge === 500`）；
   - `parts.length === 16`，`parts` 与 `resolveDesign('case1', case1(), CASE1_TEMPLATES).parts` 的 `ref/value/device/footprint` 逐项一致（`lcsc` 不要求）；
   - `nets` 深等 `Object.keys(design.nets)`（顺序与 resolveDesign 一致）；
   - `assumptions` 数组非空且至少含“充电电流/500mA”“1S”之类关键词（断言每项非空且至少 2 条）；
   - `warnings` 深等 `[]`（请求未提未支持功能）。
2. `planCase1('要 3.3V Buck + STM32 + WiFi 的板子')` → `warnings` 至少 2 条，且每条非空、文本里提到至少一个未支持关键词（如 `3.3V`/`Buck`/`STM32`/`WiFi` 大小写按实现）；仍返回完整 `case1` 方案卡（`blocks.length === 5`）。
3. 确定性：同一 `request` 调用两次结果（除 `request` 原样保留外）`deepEqual`。
4. 空字符串/纯空白请求 → 不抛错，`assumptions` 里有一条提示未描述具体需求、默认采用用例 1 方案（或等价中文，断言包含 `默认`）。

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test packages/eda-engine/test/plan.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 `packages/eda-engine/src/plan.ts`**

要点：
- 复用 `case1()`、`CASE1_TEMPLATES`、`resolveDesign('case1', case1(), CASE1_TEMPLATES)`（从 `./blocks/index.ts` 与 `./design.ts` 导入）。
- `blocks`：由 `case1()` 返回的块实例（`{ id, type, params? }`）映射，`title = CASE1_TEMPLATES[type]?.title ?? type`，`params = { ...(b.params ?? {}) }`。先核对 `packages/eda-engine/src/blocks/case1.ts` 末尾 `case1()` 实际返回结构再写映射（block 实例可能没有 `title`，都必须保证字段齐全）。
- `parts`：`design.parts.map(p => ({ ref: p.ref, value: p.value, device: p.device, footprint: p.footprint }))`。
- `nets`：`Object.keys(design.nets)`。
- `assumptions`（中文，2~3 条）：
  - `'充电电流按默认 500mA（R_PROG=2.4kΩ）'`（若实际 `R4` 值不是 2.4k 请按模板真实派生值写，先读 `case1()` 结果核对）；
  - `'电池按单节 1S 锂电（JST-PH-2P 接口）'`；
  - `'未指定板框，按 6000×4000 mil 双层板布局布线'`。
- `warnings`：对 `request.toLowerCase()` 扫描未支持功能关键词表，例如
  `[['3.3v|3v3|ldo|buck|稳压', '3.3V 稳压/电源转换'], ['stm32|mcu|单片机|esp|wifi|蓝牙|无线', 'MCU/无线通信'], ['i2c|spi|uart|串口', '数字接口'], ['按键|开关|tactile', '按键输入']]`
  命中则 push `当前块模板未包含：<中文功能名>，本方案仅生成用例 1（USB-C 5V 输入 + TP4056 充电 + 1S 电池 + NE555 呼吸灯 + LED）`。空请求 push `请求未描述具体需求，默认采用用例 1 方案`（可同时保留默认假设）。
- `title`：固定中文标题如 `'USB-C 5V 输入 → TP4056 充电 → 1S 锂电 → NE555 呼吸灯'`。
- `index.ts` 追加：
  ```ts
  export { planCase1 } from './plan.ts'
  export type { PlanCard } from './plan.ts'
  ```

- [ ] **Step 4: 跑测试**

Run: `node --test packages/eda-engine/test/plan.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/eda-engine/src/plan.ts packages/eda-engine/src/index.ts packages/eda-engine/test/plan.test.ts
git commit -m "feat(engine): 用例 1 方案卡生成 planCase1"
```

---

### Task 2: bundle 工具层 `tools.ts` + 注册到插件

**Files:**
- Create: `packages/wish-easyeda-bundle/src/tools.ts`
- Create: `packages/wish-easyeda-bundle/test/tools.test.ts`
- Modify: `packages/wish-easyeda-bundle/src/index.ts`（注册工具）
- Modify: `packages/wish-easyeda-bundle/test/index.test.ts`（fakeCtx 需提供 `tools.register`，断言注册了 4 个工具）

**Interfaces:**
- Consumes：`planCase1, type PlanCard`（`../../eda-engine/src/index.ts`）；`buildCase1, type BuildReport`（`../../eda-pipeline/src/build.ts`）；`defineTool`（`@deepseek-ai/dsh-tools`）。
- Produces：

```ts
export interface ToolDeps {
  build?: (opts: { outDir: string }) => Promise<BuildReport>
  outRoot?: string
  now?: () => number
}
export function createTools(deps?: ToolDeps): {
  defs: ReturnType<typeof buildToolDefs>
  getLastBuild: () => { planId: string; outDir: string; report: BuildReport } | null
}
export function buildToolDefs(deps?: ToolDeps): Array<ReturnType<typeof defineTool>>
```

（实现时可以把 `buildToolDefs` 合进 `createTools` 内部；对外只需导出 `createTools`，返回 `{ defs, state }` 让测试能读 last build。工具名：`wish_plan`、`wish_build`、`board_inspect`、`board_check`。）

各工具行为：
1. `wish_plan`
   - 参数：`request: { type: 'string', required: true, description: '用户原话（中文许愿内容）' }`
   - `execute`（async 或 sync 均可，统一 async）：`const plan = planCase1(args.request)`；生成 `planId = 'plan-' + (++counter)`（counter 在 createTools 闭包内，从 1 开始；或 `plan-${now()}-${counter}` 用 `deps.now ?? Date.now`；测试只断言前缀/唯一，不写死具体值）；存入 `plans: Map<string, PlanCard>`；返回 `{ planId, ...plan }`。
   - `output.render`：中文多行摘要：标题、块列表（type/title/参数）、假设、警告（若有）、以及 `planId` 提示“用户确认后调用 wish_build 并传入 planId”；末尾附 `JSON.stringify(value)` 一行（便于模型读取精确字段）。
2. `wish_build`
   - 参数：`planId: { type: 'string', required: true, description: 'wish_plan 返回的 planId' }`
   - `timeoutMs: 300000`（DSH 工具调用超时预算，构建含 lceda-pro 实际约 40~60 秒）
   - `execute`：查 `plans.get(args.planId)`，未找到抛 `new Error('未知 planId: ...，请先调用 wish_plan')`；`outRoot = resolved deps.outRoot ?? process.env.WISH_OUT_ROOT ?? join(process.cwd(), 'wish-out')`（`resolve()` 处理）；`outDir = join(outRoot, args.planId)`；`const report = await build({ outDir })`；保存 `last = { planId, outDir, report }`；返回 `report` 原样（已是规范 JSON 对象）。
   - `output.render`：中文摘要：`用例 1 构建: OK/FAILED`、工程目录、报告路径、`generated`（lines/vias/components）、逐条 `checks`（ruleId=通过/失败 + 前 3 条 violation message）、format validate 结果、errors 逐行、artifacts 说明；末尾附 `JSON.stringify({ ok, report: report.outputs.report, checks: report.checks.map(c => ({ ruleId: c.ruleId, ok: c.ok, total: c.total })), errors: report.errors })`。
3. `board_inspect`
   - 参数：`{}`（可在 `parameters` 传空对象）
   - `execute`：无 last → 返回 `{ built: false, message: '尚未构建任何板子，先调用 wish_plan 与 wish_build' }`；有 last → 返回 `{ built: true, planId, outDir, ok: report.ok, generated: report.generated, project: report.project, checks: report.checks, errors: report.errors, reportPath: report.outputs.report, artifactsDir: report.outputs.artifactsDir }`。
   - `output.render`：中文摘要 + JSON 行。
4. `board_check`
   - 参数：`{}`；`timeoutMs: 300000`
   - `execute`：无 last → 返回 `{ ok: false, checks: [], errors: ['尚未构建，先调用 wish_build'] }`；有 last → 重新 `const report = await build({ outDir: last.outDir })`，更新 `last`，返回 `{ ok: report.ok, checks: report.checks, validate: { schematic: report.validations.schematic?.ok ?? false, pcb: report.validations.pcb?.ok ?? false }, errors: report.errors, reportPath: report.outputs.report }`。
   - `output.render`：中文逐条校验结果 + JSON 行。

- `packages/wish-easyeda-bundle/src/index.ts` 修改：
  ```ts
  import { createTools } from './tools.ts'
  ...
  export function apply(ctx: Context, config: Config = {}) {
    ...
    const { defs } = createTools()
    for (const def of defs) ctx.tools.register(def)
    ...
  }
  ```
  注意：现有 `index.test.ts` 的 `fakeCtx` 没有 `ctx.tools.register`，必须补上 `tools: { register: (d:any) => defs.push(d) }`，并在测试中断言注册了 4 个工具且名字深等 `['wish_plan','wish_build','board_inspect','board_check']`；既有 4 个域锁定测试保持通过。

- [ ] **Step 1: 写失败测试 `packages/wish-easyeda-bundle/test/tools.test.ts`**

用 stub build（绝不调真实 lceda-pro）：
```ts
const report: BuildReport = { ok: true, design: 'case1', generatedAt: 'T', elapsedMs: 1,
  outDir: 'X', project: { dir: 'X/project', eprj3: 'X/project/Proj.eprj3', sheet: 'X/s', pcb: 'X/p' },
  generated: { schRecords: 1, pcbRecords: 2, lines: 81, vias: 48, components: 16 },
  validations: { schematic: { ok: true, errorCount: 0, problems: [], summary: null, docs: null }, pcb: { ok: true, errorCount: 0, problems: [], summary: null, docs: null } },
  checks: [{ ruleId: 'drc-zero', ok: true, total: 0, violations: [] }],
  readback: { pages: 1, pcbs: 1, errors: [], bomFiles: [], imageFiles: [] },
  outputs: { report: 'X/report.json', artifactsDir: 'X/artifacts', projectDir: 'X/project', eprj3: 'X/project/Proj.eprj3' },
  errors: [] }
```
（直接构造符合 `BuildReport` 的字面量，类型导入自 `../../eda-pipeline/src/build.ts`；如字段类型不匹配按实际 `BuildReport` 接口补齐。）
- 用 `createTools({ build, outRoot: tmpDir, now: () => 123 })` 得到 `defs`。
- 找定义：`const byName = Object.fromEntries(defs.map(d => [(d as any).name ?? d.name, d]))`——先用 `console.log(Object.keys(defs[0]))` 或查看 `defineTool` 返回结构（可能字段名 `name`/`schema`/`execute` 直接在对象上；按实际写测试），并调用 `await def.execute({ request: ... }, fakeExec)`（fakeExec 需带 `{ signal: new AbortController().signal }` 以及 defineTool 可能传递的字段；若 execute 签名要求 `exec` 有 `agent` 等可选字段就传最小对象）。**若 defineTool 包装导致不便直接调用，则改由 `createTools` 同时返回 `handlers` 纯函数对象供单测直接调用（推荐做法：`createTools` 返回 `{ defs, handlers, state }`，`defs` 的 execute 委托给 handlers，测试既测 handlers 也测 defs 注册结构）。**
- 用例：
  1. `wish_plan` 返回 `planId` 前缀 `plan-`、含 `blocks.length === 5`、连续两次调用 `planId` 不同。
  2. `wish_build` 未知 `planId` → reject，错误含 `未知 planId`。
  3. `wish_build` 合法 `planId` → 调用 stub build 且 `outDir === join(outRoot, planId)`；返回 report；`board_inspect` 返回 `built: true`、`checks` 等。
  4. 未 build 时 `board_inspect` → `{ built: false, ... }`；`board_check` 未 build → `ok: false` 且 errors 提示先构建。
  5. `board_check` 在 build 后调用 stub build 第二次（同一 outDir），返回 `{ ok, checks, validate, ... }`；stub 返回 `ok:false` 时 `board_check.ok === false`。
  6. `wish_plan` 的 `output.render` 输出含 `planId`；`wish_build` 的 render 含 `OK` 与 report 路径。

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test packages/wish-easyeda-bundle/test/tools.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 `tools.ts` 与 `index.ts` 注册**

- `tools.ts`：
  - 所有 `defineTool` 的 `output.schema` 使用 `{ type: 'object', additionalProperties: true }`，`render: (_args, value) => [{ type: 'text', text: <中文摘要 + '\n' + JSON.stringify(value)> }]`。
  - 用 `import { defineTool } from '@deepseek-ai/dsh-tools'`；`import { planCase1, type PlanCard } from '../../eda-engine/src/index.ts'`；`import { buildCase1, type BuildReport } from '../../eda-pipeline/src/build.ts'`。
  - `resolution outRoot` 用 `resolve()`；确保 build 前不需要 `mkdirSync`（buildCase1 自己会建）。
  - 中文文案风格：中性专业，写“系统做了什么”，不写“注意/建议你”。例如渲染函数写 `'方案已生成（用例 1）。块: ...\n请用户确认后调用 wish_build(planId=...)` 可以；避免教训口吻。
- `index.ts`：按上面代码注册工具；保留原有 domain-lock 逻辑与 `lock:false` 早退（早退时是否注册工具？工具注册应始终进行，仅跳过 pre-execute 拦截——把工具注册放在 `if (config.lock === false) return` 之前，避免关闭锁定后工具消失；同步更新/新增 index 测试验证 lock:false 时仍注册工具）。
- 注意现有 `index.test.ts` 里 `lock:false` 测试只需 `sections` 与钩子不拦截；补 `tools.register` 到 fakeCtx 后所有旧测试应仍过。

- [ ] **Step 4: 跑单测**

Run:
- `node --test packages/wish-easyeda-bundle/test/tools.test.ts packages/wish-easyeda-bundle/test/index.test.ts packages/wish-easyeda-bundle/test/domain-lock.test.ts`
- `node --test packages/eda-engine/test/plan.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/eda-engine/src/plan.ts packages/eda-engine/src/index.ts packages/eda-engine/test/plan.test.ts \
  packages/wish-easyeda-bundle/src/tools.ts packages/wish-easyeda-bundle/src/index.ts \
  packages/wish-easyeda-bundle/test/tools.test.ts packages/wish-easyeda-bundle/test/index.test.ts
git commit -m "feat(bundle): wish_plan/wish_build/board_inspect/board_check 工具"
```

---

### Task 3: 全量回归与文档

**Files:**
- Modify: `README.md`（开发节或启动节后补一行“工具”说明，说明已注册 4 个工具与当前仅支持用例 1）

- [ ] **Step 1: 跑全量测试**

Run: `npm test`
Expected: 全部 PASS（新增 plan/tools 测试均通过，无旧测试回归）。

- [ ] **Step 2: 冒烟真实插件加载（不调用模型）**

用 fake ctx 加载 `packages/wish-easyeda-bundle/src/index.ts` 的 `apply` 已在单测覆盖；再检查 profile 链接可用（只读检查，不重装、不发模型请求）：
Run: `node --input-type=module -e "import('./packages/wish-easyeda-bundle/src/index.ts').then(m=>console.log(m.name, typeof m.apply))"`
Expected: 输出包含 `wish-easyeda-bundle function`。

- [ ] **Step 3: README 更新**

在 `## 开发` 下补一行：
`模型可在会话中调用 wish_plan / wish_build / board_inspect / board_check 完成用例 1 构建（当前仅内置用例 1 方案；产物默认在 <cwd>/wish-out/<planId>，可用 WISH_OUT_ROOT 覆盖）。`

- [ ] **Step 4: 提交**

```bash
git add README.md
git commit -m "docs: 说明已注册的用例 1 构建工具"
```

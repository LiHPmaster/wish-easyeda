# M1c 端到端用例 1 构建管线 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 一条命令离线生成用例 1 的原理图 + PCB 工程，调用 `lceda-pro` 校验与无头回读，产出校验报告 `report.json`、BOM 与原理图/PCB 截图，失败时返回非零退出码。

**Architecture:** `eda-engine` 增加纯函数校验器 `verify.ts`；`eda-bridge` 增加 `validateFile`（复用 `run.ts` 的 CLI 封装）并把 envelope 解析工具从 `readback.ts` 提到 `run.ts` 复用；新增 `packages/eda-pipeline` 编排“生成工程 → format validate → 无头回读 → 校验 → 写报告”，附 CLI 入口；最后用真实 `lceda-pro` 的验证脚本冒烟。

**Tech Stack:** Node 24 原生运行 TypeScript（import 带 `.ts` 后缀），`node --test`，无构建步骤。

**Spec:** `docs/superpowers/specs/2026-12-29-wish-easyeda-design.md`（W1：命令行端到端用例 1：原理图 + PCB + DRC 0；§5.5 校验器 ruleId）

## Global Constraints

- 纯血 DSH：不改 DSH 内核；不新增 npm 依赖。
- 测试不调用真实大模型；单元测试全离线（fake runner / stub deps）。
- `lceda-pro` 调用统一走 `packages/eda-bridge/src/run.ts` 的 `runLceda`/`Runner`，便于测试注入。
- 复用 `scripts/verify-case1-pcb.mjs` 已证实的确定性 UUID：schematicUuid `e29c1d7709c34a2e`、sheetUuid `ea6d0c40a1576515`、pcbUuid `31fcc6617aca97ff`、boardUuid `b928e3404d112d89`。
- 传入 `lceda-pro` 的路径一律把 `\` 换成 `/`。
- 本任务只跑校验器中的：`netlist-equivalent`、`connectivity`、`drc-zero`、`sch-drc-zero`、`bom`；不实现丝印/几何/DFM/热/原理图风格校验（后续迭代）。

---

### Task 1: 引擎校验器 `verify.ts`

**Files:**
- Create: `packages/eda-engine/src/verify.ts`
- Create: `packages/eda-engine/test/verify.test.ts`
- Modify: `packages/eda-engine/src/index.ts`（追加导出）

**Interfaces:**
- Produces（后续 Task 3 依赖）：

```ts
export interface VerifyViolation { message: string; object?: string }
export interface CheckResult { ruleId: string; ok: boolean; total: number; violations: VerifyViolation[] }
export interface VerifyReport { ok: boolean; checks: CheckResult[] }
export function verifyNetlistEquivalent(design: Design, netlist: unknown): CheckResult
export function verifyConnectivity(design: Design): CheckResult
export function verifyPcbDrc(pcbDrc: unknown): CheckResult
export function verifySchDrc(schDrc: unknown): CheckResult
export function verifyBom(design: Design): CheckResult
export function verifyAll(design: Design, readback: { netlist: unknown; pcbDrc: unknown; schDrc: unknown }): VerifyReport
```

- `package.json` 与已有包一致：`{ "name": "eda-engine", ... }` 已存在，无需改。

- [ ] **Step 1: 写失败测试 `packages/eda-engine/test/verify.test.ts`**

从 `../src/index.ts` 导入 `CASE1_TEMPLATES, case1, resolveDesign` 与 `../src/verify.ts` 的校验函数（或从 index 导入最终导出的）。测试内构造合成网表：

```ts
function netlistFrom(design: Design) {
  const components: Record<string, unknown> = {}
  design.parts.forEach((p, i) => {
    const pinInfoMap: Record<string, { net: string }> = {}
    for (const [pin, net] of Object.entries(p.pins)) pinInfoMap[pin] = { net }
    components[`c${i}`] = { props: { Designator: p.ref, Value: p.value }, pinInfoMap }
  })
  return { components }
}
```

覆盖用例：
1. case1 合成网表 + `pcbDrc = { state: 'passed', totalCount: 0, violations: [] }` + `schDrc = []` → `verifyAll(...).ok === true`，`checks.map(c => c.ruleId)` 深等 `['netlist-equivalent','connectivity','drc-zero','sch-drc-zero','bom']`。
2. 改网表里 `R1.1` 的 net 为 `'WRONG'` → `verifyNetlistEquivalent` 失败且 violation `object === 'R1.1'`。
3. 删除网表里一个器件 → 失败且 violation `object` 为该位号；网表多出一个未在设计中的器件 → 失败且 violation 含 `object` 该位号。
4. `verifyPcbDrc({ state: 'failed', totalCount: 2, violations: [{ ruleName: 'Common', errorType: 'No Connection', explanation: 'x' }] })` → 失败；`verifyPcbDrc({ state: 'passed', totalCount: 0 })` → 通过；`verifyPcbDrc(null)` → 失败。
5. `verifySchDrc`：`[]`、`[{ severity: 'warning' }]` → 通过；`[{ severity: 'error', message: 'E' }]`、`[{ isError: true }]`、`[{ success: false }]` → 失败。
6. `verifyConnectivity`：构造 design 副本把一个网络 pins 截成 1 个 → 失败；构造某 part 的 pin 指向不在 `design.nets` 的网 → 失败。
7. `verifyBom`：清空某 part 的 `value`（或 `footprint`）→ 失败。

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test packages/eda-engine/test/verify.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 `packages/eda-engine/src/verify.ts`**

要点：
- `check(ruleId, violations)` 返回 `{ ruleId, ok: violations.length === 0, total: violations.length, violations }`。
- `verifyNetlistEquivalent`：
  - 从 `netlist.components` 的对象值中按 `props.Designator` 建 Map（非对象/非字符串跳过）。
  - 每个 `design.parts`：缺失 → violation `{ object: ref, message: `${ref}: 网表中缺少器件` }`；`props.Value !== undefined && String(props.Value) !== part.value` → violation；逐个 pin 用以下规则取实际网：
    ```ts
    const map = comp.pinInfoMap ?? props.pinInfoMap ?? comp.pins
    const entry = map?.[pin]
    const got = entry && typeof entry === 'object' ? String(entry.net ?? '') : typeof entry === 'string' ? entry : ''
    ```
    不等 → violation `{ object: `${ref}.${pin}`, message: ... }`。
  - 网表多出的位号（不在 design）→ violation `{ object: ref, message: `${ref}: 网表存在设计外器件` }`。
- `verifyConnectivity`：
  - 每个 net：`pins.length < 2` → violation（悬空/单端网络）`object: net`。
  - 每个 part 的每个 pin：net 为空或 `!Object.hasOwn(design.nets, net)` → violation `object: `${ref}.${pin}``。
- `verifyPcbDrc`：读取对象字段 `state`（string）、`totalCount`（number|null）、`violations`（数组，元素取 `ruleName/errorType/explanation` 拼 `message`，`object: errorType`）。当 `state === 'passed' && totalCount === 0` → 通过；否则若 violations 为空补一条 `状态/总数` 摘要 violation 再返回。
- `verifySchDrc`：若数组，筛 error 项后映射为 violation（`message` = `item.message ?? JSON.stringify(item).slice(0, 200)`；判定：`String(item?.severity ?? item?.level ?? item?.type ?? '').toLowerCase()` 为 `error` 或 `err`，或 `item?.isError === true`，或 `item?.success === false`）。非数组按 `[]`。
- `verifyBom`：每个 part 的 `ref/value/device/footprint` 均为非空字符串，否则 violation（`lcsc` 缺失不算错误，用例 1 块模板未带料号）。
- `verifyAll`：按顺序调用上述 5 个校验器（`verifyPcbDrc(readback.pcbDrc)`、`verifySchDrc(readback.schDrc)`），返回 `{ ok: checks.every(c => c.ok), checks }`。
- `packages/eda-engine/src/index.ts` 追加：
  ```ts
  export { verifyAll, verifyBom, verifyConnectivity, verifyNetlistEquivalent, verifyPcbDrc, verifySchDrc } from './verify.ts'
  export type { CheckResult, VerifyReport, VerifyViolation } from './verify.ts'
  ```

- [ ] **Step 4: 跑测试**

Run: `node --test packages/eda-engine/test/verify.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/eda-engine/src/verify.ts packages/eda-engine/src/index.ts packages/eda-engine/test/verify.test.ts
git commit -m "feat(engine): 校验器（网表等价/连通/DRC/BOM）"
```

---

### Task 2: bridge `validateFile` + envelope 工具复用

**Files:**
- Modify: `packages/eda-bridge/src/run.ts`（从 readback 迁入 envelope 解析与 `checkRun`）
- Modify: `packages/eda-bridge/src/readback.ts`（改为从 `./run.ts` 导入）
- Create: `packages/eda-bridge/src/validate.ts`
- Create: `packages/eda-bridge/test/validate.test.ts`

**Interfaces:**
- `run.ts` 新增导出：`interface Envelope { ok?: boolean; value?: unknown; error?: { code?: string; message?: string } }`、`summarize(res: RunResult): string`、`parseEnvelope(stdout: string): Envelope`、`envelopeError(env: Envelope, what: string): Error`、`checkRun(res: RunResult, what: string): unknown`（原 readback 中实现原样平移，行为不变）。
- `validate.ts` 产出（Task 3 依赖）：

```ts
export interface ValidateOptions { runner?: Runner; timeoutMs?: number }
export interface ValidateProblem { severity: string; message: string }
export interface ValidateResult { ok: boolean; errorCount: number; problems: ValidateProblem[]; summary: unknown; docs: unknown }
export function validateFile(bin: string, filePath: string, opts?: ValidateOptions): Promise<ValidateResult>
```

- [ ] **Step 1: 写失败测试 `packages/eda-bridge/test/validate.test.ts`**

用 fake `Runner`（参考 `test/readback.test.ts` 的 `ok(value)` 辅助）：
1. 返回 `{ ok: true, value: { ok: true, summary: { error: 0, warning: 1 }, docs: [{ name: 'x' }], problems: [{ severity: 'warning', message: 'W' }] } }`，调用 `validateFile('lceda-pro', 'C:\\tmp\\a.epcb2', { runner, timeoutMs: 5000 })` → `{ ok: true, errorCount: 0, problems: [{ severity: 'warning', message: 'W' }], summary: { error: 0, warning: 1 }, docs: [{ name: 'x' }] }`；断言收到的 args 为 `['format', 'validate', '--file', 'C:/tmp/a.epcb2']`。
2. 含 `{ severity: 'error', message: 'bad' }` → `ok === false`, `errorCount === 1`；`severity` 大小写不敏感（`'ERROR'` 也算）。
3. inner 缺 `ok` 字段但无 error → `ok === true`；inner `ok: false` 且无 error problem → `ok === false`。
4. runner 返回 timedOut / 非 JSON / 外层 `ok:false` → Promise reject。

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test packages/eda-bridge/test/validate.test.ts`
Expected: FAIL（validate.ts 不存在）。

- [ ] **Step 3: 重构与实现**

1. 把 `readback.ts` 中 `Envelope`、`summarize`、`parseEnvelope`、`envelopeError`、`checkRun` 原样移到 `run.ts` 并 `export`；`readback.ts` 改为 `import { checkRun, envelopeError, parseEnvelope, summarize, runLceda, ... } from './run.ts'`（仍用到哪个导哪个），删除本地重复定义。跑 `node --test packages/eda-bridge/test/readback.test.ts` 确认既有测试仍全过。
2. 新建 `packages/eda-bridge/src/validate.ts`：
   ```ts
   import { checkRun, runLceda, type Runner } from './run.ts'

   export interface ValidateOptions { runner?: Runner; timeoutMs?: number }
   export interface ValidateProblem { severity: string; message: string }
   export interface ValidateResult { ok: boolean; errorCount: number; problems: ValidateProblem[]; summary: unknown; docs: unknown }

   export async function validateFile(bin: string, filePath: string, opts: ValidateOptions = {}): Promise<ValidateResult> {
     const res = await runLceda(bin, ['format', 'validate', '--file', filePath.replace(/\\/g, '/')], {
       runner: opts.runner,
       timeoutMs: opts.timeoutMs ?? 120000,
     })
     const value = (checkRun(res, 'format validate') ?? {}) as Record<string, unknown>
     const raw = Array.isArray(value.problems) ? value.problems : []
     const problems: ValidateProblem[] = raw.map((p) => {
       const item = (p && typeof p === 'object' ? p : {}) as Record<string, unknown>
       const severity = String(item.severity ?? 'error').toLowerCase()
       const message = typeof item.message === 'string' ? item.message : JSON.stringify(p).slice(0, 500)
       return { severity, message }
     })
     const errorCount = problems.filter((p) => p.severity === 'error' || p.severity === 'err').length
     return {
       ok: errorCount === 0 && value.ok !== false,
       errorCount,
       problems,
       summary: value.summary ?? null,
       docs: value.docs ?? null,
     }
   }
   ```

- [ ] **Step 4: 跑测试**

Run: `node --test packages/eda-bridge/test/readback.test.ts packages/eda-bridge/test/validate.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/eda-bridge/src/run.ts packages/eda-bridge/src/readback.ts packages/eda-bridge/src/validate.ts packages/eda-bridge/test/validate.test.ts
git commit -m "feat(bridge): format validate 封装并复用 envelope 解析"
```

---

### Task 3: 端到端构建管线 `packages/eda-pipeline` + CLI

**Files:**
- Create: `packages/eda-pipeline/package.json`（`{ "name": "eda-pipeline", "version": "0.1.0", "type": "module", "main": "src/build.ts" }`）
- Create: `packages/eda-pipeline/src/build.ts`
- Create: `packages/eda-pipeline/src/cli.ts`
- Create: `packages/eda-pipeline/test/build.test.ts`
- Modify: `package.json`（scripts 增加 `"build:case1": "node packages/eda-pipeline/src/cli.ts"`）

**Interfaces:**
- Consumes：`eda-engine` 的 `CASE1_TEMPLATES, case1, resolveDesign, emitSchematic, emitPcb, serializeRecords, writeProject, verifyAll`（`verifyAll` 在 Task 1 加）；`eda-bridge` 的 `readbackProject, ReadbackOptions, ReadbackResult`（`packages/eda-bridge/src/readback.ts`）与 `validateFile, ValidateResult`（`validate.ts`）；类型 `Runner`（`run.ts`）。
- Produces：

```ts
export interface BuildDeps {
  validate: (bin: string, filePath: string, opts?: { runner?: Runner; timeoutMs?: number }) => Promise<ValidateResult>
  readback: (bin: string, opts: ReadbackOptions) => Promise<ReadbackResult>
}
export interface BuildOptions {
  outDir: string
  lcedaBin?: string
  runner?: Runner
  timeoutMs?: number
  deps?: Partial<BuildDeps>
}
export interface BuildReport {
  ok: boolean
  design: string
  generatedAt: string
  elapsedMs: number
  outDir: string
  project: { dir: string; eprj3: string; sheet: string; pcb: string }
  generated: { schRecords: number; pcbRecords: number; lines: number; vias: number; components: number }
  validations: { schematic: ValidateResult | null; pcb: ValidateResult | null }
  checks: CheckResult[]
  readback: {
    pages: number
    pcbs: number
    errors: string[]
    bomFiles: Array<{ kind: string; file: string; saved: boolean; exists: boolean }>
    imageFiles: Array<{ kind: string; file: string; saved: boolean; exists: boolean }>
  }
  outputs: { report: string; artifactsDir: string; projectDir: string; eprj3: string }
  errors: string[]
}
export function buildCase1(opts: BuildOptions): Promise<BuildReport>
```

`cli.ts`：`node packages/eda-pipeline/src/cli.ts --out <dir> [--bin <lceda-pro>]`（容忍第一个位置参数 `case1`；`--out`/`-o`/`--out=`；未知参数或缺少 `--out` 打印用法到 stderr 并 `process.exit(2)`；成功后 stdout 打印中文摘要与 `report.json` 绝对路径、退出码 0，`ok === false` 退出码 1）。

- [ ] **Step 1: 写失败测试 `packages/eda-pipeline/test/build.test.ts`**

用 `mkdtempSync(join(tmpdir(), 'wish-pipeline-'))`，注入 `deps` 桩（不碰真实 lceda），参考已有测试风格并在 `finally` 清理临时目录：
- 帮助函数从 `design` 合成 netlist（同 Task 1 测试的 `netlistFrom`）。
- 桩 `validate` 返回 `{ ok: true, errorCount: 0, problems: [], summary: { error: 0 }, docs: [] }` 并记录调用参数。
- 桩 `readback`：在 `outDir/artifacts` 写 4 个小文件（`sch-bom.csv` 与 `pcb-bom.csv` 写 utf-16le BOM 内容、`sch-sheet.png` 与 `pcb-board.png` 写 `89504e47` 开头 4+ 字节），返回对应 `ReadbackResult`（`pages` 1 项、`pcbs` 1 项、`netlist: netlistFrom(design)`、`netlistProtel: ''`、`consistent: { ok: true }`、`schDrc: []`、`pcbDrc: { state: 'passed', totalCount: 0, violations: [] }`、`bomFiles` 两条、`imageFiles` 两条、`errors: []`；`saved: true`）。
- 用例 1 成功：`buildCase1({ outDir, deps, lcedaBin: 'fake-lceda' })` → `ok === true`；`errors` 空；`checks` 5 条且都 ok；`validations.schematic.ok && validations.pcb.ok`；`generated.lines > 0 && generated.vias > 0 && generated.components === 16`；`validate` 桩被调用 2 次且文件路径含 `P1.esch2` / `PCB1.epcb2` 且 `\` 已不在传给 lceda 的路径？——`validateFile` 内部才做替换，桩只断言收到的是 `written.sheetPath`/`written.pcbPath` 绝对路径；`report.json` 存在且 `JSON.parse` 后 `ok === true`、`checks.length === 5`；工程目录存在 `Proj.eprj3`。
- 用例 2 网表/DRC 失败：桩 `readback` 返回 `pcbDrc: { state: 'failed', totalCount: 1, violations: [{ ruleName: 'Common', errorType: 'No Connection', explanation: 'x' }] }` → `ok === false`，`checks` 里 `drc-zero` 的 `ok === false`，`report.json` 仍写出且 `ok === false`。
- 用例 3 缺截图/BOM：桩 `readback` 返回 `imageFiles: []`、`bomFiles: []`、其他正常 → `ok === false` 且 `errors` 含缺失说明（`sch`/`pcb` 截图、BOM 之一或合并成多条）。
- 用例 4 validate 抛错/返回 ok:false：桩 `validate` 对 `pcb` 抛 `new Error('boom')` → 不抛出，`ok === false`，`errors` 含 `validate` 与 `boom`，报告仍写出；桩返回 `{ ..., ok: false, errorCount: 1, problems: [{severity:'error',message:'bad'}] }` 时 `validations.schematic.ok === false` 且 `ok === false`。
- 用例 5 CLI 参数：可以仅导出一个 `parseCliArgs(argv)` 并测试（未知参数抛错/返回 null），或直接 `spawnSync(process.execPath, ['packages/eda-pipeline/src/cli.ts'], ...)` 断言缺 `--out` 退出码 2（二选一，保持简单）。

注意：`verifyAll` 里 `verifyBom(design)` 对 case1 应通过（模板均有 ref/value/device/footprint）；若发现 `device/footprint` 缺失按实际模板调整断言前先核对 `packages/eda-engine/src/blocks/case1.ts`。

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test packages/eda-pipeline/test/build.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 `build.ts`**

流程（全部路径用 `resolve(outDir)`，用前 `mkdirSync(..., { recursive: true })`）：
1. `const bin = opts.lcedaBin ?? process.env.WISH_LCEDA_BIN ?? 'lceda-pro'`；`const deps = { validate: validateFile, readback: readbackProject, ...opts.deps }`。
2. 生成工程：
   ```ts
   const design = resolveDesign('case1', case1(), CASE1_TEMPLATES)
   const schematicUuid = 'e29c1d7709c34a2e', sheetUuid = 'ea6d0c40a1576515'
   const pcbUuid = '31fcc6617aca97ff', boardUuid = 'b928e3404d112d89'
   const schRecords = emitSchematic(design, { title: 'case1', schematicUuid, sheetUuid })
   const pcbRecords = emitPcb(design, { pcbUuid, boardUuid, title: 'PCB1' })
   const written = writeProject(join(outDir, 'project'), {
     name: 'Proj', boardUuid, schematicUuid, sheetUuid,
     schematicName: 'Schematic1', sheetName: 'P1', sheetTitle: 'P1', schRecords,
     pcbUuid, pcbTitle: 'PCB1', pcbRecords: serializeRecords(pcbRecords),
   })
   ```
   `generated` 统计：`lines = pcbRecords.filter(r => r.type === 'LINE').length`、`vias = ... 'VIA'`、`components = pcbRecords.filter(r => r.type === 'COMPONENT').length`。
3. 校验两个文件（各自 try/catch，错误 message 用 `e instanceof Error ? e.message : String(e)` 推入 `errors` 前缀 `validate schematic:` / `validate pcb:`；异常项为 `null`）：
   ```ts
   for (const [key, file] of [['schematic', written.sheetPath], ['pcb', written.pcbPath]] as const) {
     try { validations[key] = await deps.validate(bin, file, { runner: opts.runner, timeoutMs: opts.timeoutMs }) }
     catch (e) { errors.push(`validate ${key}: ${msg(e)}`) }
   }
   ```
4. 无头回读：`const artifactsDir = join(outDir, 'artifacts')`；`mkdirSync(artifactsDir, { recursive: true })`；try `rb = await deps.readback(bin, { eprj3Path: written.eprj3Path, outDir: artifactsDir, timeoutMs: opts.timeoutMs ?? 120000 })`，失败推入 `errors`（前缀 `readback:`），`rb = null`。
5. 若 `rb`：
   - `rb.errors` 全部加入 `errors`（前缀 `readback: `）。
   - `const checks = verifyAll(design, { netlist: rb.netlist, pcbDrc: rb.pcbDrc, schDrc: rb.schDrc }).checks`。
   - 输出文件存在性：`bomSummary = rb.bomFiles.map(f => ({ kind: f.kind, file: f.file, saved: Boolean(f.saved), exists: existsSync(f.file) }))`；`imageSummary` 同理。
   - 缺失时推入 `errors`：
     * `sch`/`pcb` 截图：`imageFiles` 中没有对应 kind 且 `saved && exists` → `missing ${kind} screenshot`；若存在文件再检查 PNG 签名前 4 字节 `89504e47`，不符 → `invalid ${kind} screenshot`。
     * BOM：`bomFiles` 中 `saved && exists && statSync(file).size > 0` 的条数 `< 2`（预期 sch+pcb 各一）→ `missing BOM export`；实际只要 `rb.bomFiles` 中至少一条 `sch` 且至少一条 `pcb` 有效即可。
6. `ok = errors.length === 0 && validations.schematic?.ok === true && validations.pcb?.ok === true && checks.length > 0 && checks.every(c => c.ok)`。
7. 写报告：`reportPath = join(outDir, 'report.json')`，`writeFileSync(reportPath, JSON.stringify(report, null, 2))`；report 含 `generatedAt: new Date().toISOString()`、`elapsedMs: Date.now() - started`、上述全部字段。返回 report。
   - `readback` 字段在 `rb === null` 时用 `{ pages: 0, pcbs: 0, errors: [], bomFiles: [], imageFiles: [] }`。
   - 若 `writeProject` 本身抛错，让异常抛出（调用方处理）；CLI catch 后 stderr 打印错误并退出 1。

- [ ] **Step 4: 实现 `cli.ts`**

```ts
#!/usr/bin/env node
import { resolve } from 'node:path'
import { buildCase1, type BuildReport } from './build.ts'

function usage(): never { console.error('用法: node packages/eda-pipeline/src/cli.ts --out <dir> [--bin <lceda-pro>]'); process.exit(2) }

export function parseCliArgs(argv: string[]): { outDir: string; bin?: string } {
  let outDir = ''; let bin: string | undefined; let positional = 0
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--out' || a === '-o') { outDir = argv[++i] ?? '' }
    else if (a.startsWith('--out=')) { outDir = a.slice('--out='.length) }
    else if (a === '--bin') { bin = argv[++i] ?? '' }
    else if (a.startsWith('--bin=')) { bin = a.slice('--bin='.length) }
    else if (a === 'case1' && positional === 0) { positional++ }
    else usage()
  }
  if (!outDir || bin === '') usage()
  return bin !== undefined ? { outDir, bin } : { outDir }
}
```

打印（`console.log`）：
```
用例 1 端到端构建: OK / FAILED
  工程: <project.dir>
  报告: <report.outputs.report>
  校验: netlist-equivalent=通过 ...（逐条 ruleId=通过/失败）
  校验器: 原理图 format validate=通过, PCB format validate=通过
  产物: <artifactsDir>（sch-bom.csv / pcb-bom.csv / sch-sheet.png / pcb-board.png）
```
有 `report.errors` 时逐行打印 `  错误: ...`；`process.exitCode = report.ok ? 0 : 1`。顶层 `if (import.meta.url === pathToFileURL(process.argv[1]).href)` 或直接执行（Node 24 下直接执行即可；测试用 spawn 时不直接 import cli，避免副作用——若导出 `parseCliArgs` 则用 `import.meta.url` 判定入口）。为保持简单：**测试只 spawn CLI 验证缺参退出码 2**，`parseCliArgs` 不导出也行。

- [ ] **Step 5: 跑测试**

Run: `node --test packages/eda-pipeline/test/build.test.ts` 与全量 `npm test`
Expected: PASS（全量测试数增加）。

- [ ] **Step 6: 提交**

```bash
git add package.json packages/eda-pipeline
git commit -m "feat(pipeline): 用例 1 端到端构建管线与 CLI"
```

---

### Task 4: 真实 lceda-pro 端到端验证脚本 + README

**Files:**
- Create: `scripts/verify-case1-e2e.mjs`
- Modify: `README.md`（开发节加 2 行用例 1 命令）

**Interfaces:**
- Consumes：`buildCase1`（`packages/eda-pipeline/src/build.ts`）。

- [ ] **Step 1: 写验证脚本 `scripts/verify-case1-e2e.mjs`**

仿 `scripts/verify-case1-pcb.mjs` 风格：
- `const bin = process.env.WISH_LCEDA_BIN || 'lceda-pro'`
- `workDir = mkdtempSync(join(tmpdir(), 'wish-e2e-'))`，`outDir = join(workDir, 'out')`
- `result = await buildCase1({ outDir, lcedaBin: bin })`（不要用 try/finally 吞掉失败摘要；用 try/finally 在结束时 `rmSync(workDir, { recursive: true, force: true })`，但在 finally 前打印 summary；失败时先打印 `JSON.stringify(result, null, 2)` 便于排查再 assert）。
- 断言：
  1. `result.ok === true`，`result.errors` 深等 `[]`。
  2. `validations.schematic.ok === true && validations.pcb.ok === true`。
  3. 5 条 checks ruleId 齐且全 ok；特别 `drc-zero` ok；`netlist-equivalent` ok。
  4. `report.json` 存在且解析 `ok === true`，`outputs.report` 指向它。
  5. artifacts 四个文件存在非空，png 前 4 字节 `89504e47`，csv 前 2 字节 `fffe`。
  6. 只检查自有会话已关闭：用 `spawnSync(bin, ['session', 'list'])` 解析所有 session，不要求全局 alive=0（避免误伤其他进程）；若脚本未直接产生 sessionId 则跳过这条断言，改为在 summary 里打印。
  7. 可选：用 spawn 跑 `node packages/eda-pipeline/src/cli.ts case1 --out <tmp>` 断言退出码 0、stdout 含 `OK` 与 `report.json`（这验证 CLI 入口本身；与真实构建一起做会多跑一次约 1 分钟，值得保留——直接让 CLI 作为唯一真实入口，脚本只 spawn CLI 然后读 `outDir/report.json` 校验断言，避免两遍）。**采用 spawn CLI 方案**：`spawnSync(process.execPath, ['packages/eda-pipeline/src/cli.ts', 'case1', '--out', outDir], { encoding: 'utf8', timeout: 300000 })`，断言 `status === 0`、stdout 含 `OK`；然后读 `outDir/report.json` 做上述断言 1-5。
- 输出精简 summary JSON（lines/vias/components/drc state/checks/artifact sizes）与 `VERIFY_CASE1_E2E_OK`。

- [ ] **Step 2: README 补充**

在 `## 开发` 的代码块后一行加：

```markdown
命令行端到端用例 1（需本机 `lceda-pro`）：`npm run build:case1 -- --out ./out-case1`，产出 `out-case1/report.json`、`artifacts/`（BOM 与截图）与 `project/` 工程目录。
```

- [ ] **Step 3: 跑真实验证**

Run: `node scripts/verify-case1-e2e.mjs`
Expected: 约 1 分钟内输出 `VERIFY_CASE1_E2E_OK`；检查 report 中 `drc-zero` 通过、`generated.lines/vias` 与 M1b6 基线一致（81 LINE / 48 VIA）、4 个 artifacts 非空。

同时确认无残留会话：`lceda-pro session list` 中本次会话已 closed（脚本断言自有会话）。

- [ ] **Step 4: 全量单测**

Run: `npm test`
Expected: 全部 PASS。

- [ ] **Step 5: 提交**

```bash
git add scripts/verify-case1-e2e.mjs README.md
git commit -m "test(e2e): 用例 1 命令行端到端验证脚本"
```


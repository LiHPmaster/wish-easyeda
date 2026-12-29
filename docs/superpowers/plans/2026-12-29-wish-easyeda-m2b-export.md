# M2b 完整导出封装与 board_export 工具 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在用例 1 已有原理图 + PCB + DRC 0 的构建之上，一次性无头导出完整制造文件（Gerber / BOM / PickAndPlace / STEP / 原理图 PDF·PNG·SVG / PCB PDF / DXF），并用 `board_export` DSH 工具与 CLI `--export` 暴露给用户和模型。

**Architecture:** `eda-bridge` 新增 `export.ts`：一次 `openProject → invokeCodeFile → closeSession` 批量调 `pcb_ManufactureData`/`sch_ManufactureData` 导出 API 并经 `saveFileToFileSystem` 落盘，Node 侧按文件存在/字节数/签名汇总 manifest；`eda-pipeline` 的 `buildCase1` 增加可选 `export` 步骤并在 CLI 暴露 `--export`；`wish-easyeda-bundle` 注册 `board_export` 工具（参数 `formats[]`，默认全部）；E2E 脚本真实跑 lceda-pro 并断言文件结构。

**Tech Stack:** Node 24 原生 TypeScript，`@deepseek-ai/dsh-tools` 的 `defineTool`，`node --test`。lceda-pro API 行为依据 `docs/notes/lceda-pro-export-probe.md`。

**Spec:** `docs/superpowers/specs/2026-12-29-wish-easyeda-design.md`（§3 eda-bridge、§4.1 board_export、§4.2 build 流程、§12 W2 用例 1 完整导出）

## Global Constraints

- 纯血 DSH：不改内核；把 `wish-easyeda-bundle` 新增工具用 `defineTool` 注册。
- 不新增 npm 依赖；单元测试不调真实 `lceda-pro`/不调真实大模型（注入 fake runner / stub export）。
- worktree 内无独立 node_modules：跨包导入统一用相对路径（如 `../../eda-engine/src/index.ts`）；`@deepseek-ai/dsh-tools` 从主仓库 node_modules 解析。
- 不干扰其他 lceda-pro 会话：只关闭自己 `openProject` 返回的 sessionId；临时 invoke 代码文件放 `tmpdir()` 并在 finally 删除；导出文件写到 `outDir`。
- 已验证 API 事实（不要改回 `getManufactureData()`——非私有化版本必抛错）：
  - Gerber：`eda.pcb_ManufactureData.getGerberFile('Gerber')` → `application/zip`，保存为 `.zip`。
  - BOM：`eda.pcb_ManufactureData.getBomFile(name,'csv'|'xlsx')`；csv 是 UTF-16LE BOM + 制表符。
  - PickAndPlace：`getPickAndPlaceFile(name,'csv'|'xlsx','mm')`；csv 同 UTF-16LE TSV。
  - STEP：`get3DFile(name,'step',['Component Model'],'Outfit',true)` → 文本 `ISO-10303-21;`。
  - PCB PDF：`getPdfFile('PCB_Documentation')` 默认单 PDF（`paged`）；DXF：`getDxfFile('Board_DXF', [{layerId:1,mirror:false},{layerId:2,mirror:false},{layerId:11,mirror:false}])`。
  - 原理图：`getExportDocumentFile('schematic','PDF',undefined,'Current Schematic Page')`（已标 deprecated 但实测可用）；`getPngFile('schematic')`；`getSvgFile('schematic')`。
  - 文件落盘：`eda.sys_FileSystem.saveFileToFileSystem(outDir + '/' + outName, file)` 返回 boolean；不自动建目录，Node 侧先 `mkdirSync(outDir,{recursive:true})`；不要用 `saveFile`（会弹对话框）。
  - 文档打开等待沿用 `scripts/probe-export.mjs` 的做法：轮询 `getAllSchematicPagesInfo`/`getAllPcbsInfo` 最多 20s → `openDocument` → `activateDocument` → `waitForDocumentReady(tab, 15000)` → `sleep(800|1000)`。
- 批次导出实测约 35s：`invokeCodeFile` 默认 `timeoutMs: 180000`，DSH 工具与 CLI 外层工具调用 `timeoutMs: 300000`。
- 中文文案中性专业，写“系统做了什么”，不写“注意/建议你”。

---

### Task 1: eda-bridge 导出封装 `export.ts`

**Files:**
- Create: `packages/eda-bridge/src/export.ts`
- Create: `packages/eda-bridge/test/export.test.ts`

**Interfaces:**
- Produces（Task 2 消费）：

```ts
export const EXPORT_FORMATS = ['gerber', 'bom', 'pnp', 'step', 'sch-pdf', 'sch-png', 'sch-svg', 'pcb-pdf', 'dxf'] as const
export type ExportFormat = (typeof EXPORT_FORMATS)[number]
export interface ExportFile {
  format: string        // 所属 format，如 'bom'
  id: string            // 导出项 id，如 'bom.csv'
  file: string          // 绝对路径
  name: string | null   // lceda 返回的 File.name
  type: string | null   // lceda 返回的 File.type
  size: number | null   // lceda 返回的 File.size
  saved: boolean
  exists: boolean       // Node 侧落盘后核对
  bytes: number | null
}
export interface ExportResult {
  ok: boolean
  outDir: string
  formats: string[]
  files: ExportFile[]
  errors: string[]
}
export interface ExportOptions {
  eprj3Path: string
  outDir: string
  formats?: string[]
  timeoutMs?: number    // invoke 超时，默认 180000
  waitMs?: number       // open 后等待，默认 2500
  runner?: Runner
}
export function normalizeFormats(formats?: string[]): ExportFormat[]
export function buildExportInvokeCode(outDir: string, formats: ExportFormat[]): string
export async function exportBoard(bin: string, opts: ExportOptions): Promise<ExportResult>
```

格式 → 导出项映射（固定）：

| format | 需打开 | id / 落盘文件名 | API 调用 |
|---|---|---|---|
| `gerber` | pcb | `gerber` / `pcb-gerber.zip` | `eda.pcb_ManufactureData.getGerberFile('Gerber')` |
| `bom` | pcb | `bom.csv` / `bom.csv`；`bom.xlsx` / `bom.xlsx` | `eda.pcb_ManufactureData.getBomFile('bom','csv'\|'xlsx')` |
| `pnp` | pcb | `pnp.csv` / `pnp.csv`；`pnp.xlsx` / `pnp.xlsx` | `eda.pcb_ManufactureData.getPickAndPlaceFile('PickAndPlace.csv'\|'PickAndPlace.xlsx','csv'\|'xlsx','mm')` |
| `step` | pcb | `step` / `board.step` | `eda.pcb_ManufactureData.get3DFile('Board_3D','step',['Component Model'],'Outfit',true)` |
| `pcb-pdf` | pcb | `pcb-pdf` / `pcb-doc.pdf` | `eda.pcb_ManufactureData.getPdfFile('PCB_Documentation')` |
| `dxf` | pcb | `dxf` / `pcb.dxf` | `eda.pcb_ManufactureData.getDxfFile('Board_DXF', [{layerId:1,mirror:false},{layerId:2,mirror:false},{layerId:11,mirror:false}])` |
| `sch-pdf` | sch | `sch-pdf` / `schematic.pdf` | `eda.sch_ManufactureData.getExportDocumentFile('schematic','PDF',undefined,'Current Schematic Page')` |
| `sch-png` | sch | `sch-png` / `schematic.png` | `eda.sch_ManufactureData.getPngFile('schematic')` |
| `sch-svg` | sch | `sch-svg` / `schematic.svg` | `eda.sch_ManufactureData.getSvgFile('schematic')` |

行为要求：
- `normalizeFormats`：`undefined` 或 `[]` → 全部 9 项（按 `EXPORT_FORMATS` 顺序）；去重、转小写；有未知项直接 `throw new Error('不支持的导出格式: <x>；可选: gerber, bom, ...')`。
- `buildExportInvokeCode`：生成 JS 字符串（无模板字符串嵌套错误），对每个导出项 try/catch 单独记录（一个失败不阻断其余），返回 `JSON.stringify({ items: [...], errors: [...] })`，item 字段 `{ format, id, outName, returnedName, type, size, saved, error }`；打开原理图失败只记 errors 并跳过 sch 项，PCB 同理。
- `exportBoard`：
  1. `formats = normalizeFormats(opts.formats)`；`mkdirSync(outDir,{recursive:true})`。
  2. `openProject(bin, eprj3Path, { runner, timeoutMs: 60000 })`；`waitMs` 后把 code 写入 `tmpdir()` 临时 `.js` 文件（`wish-export-${pid}-${Date.now()}-${rand}.js`）；`invokeCodeFile(bin, sid, codeFile, { runner, timeoutMs: opts.timeoutMs ?? 180000 })`；finally 中 `closeSession`（best-effort 吞异常）并 `rmSync(codeFile,{force:true})`。
  3. 解析 invoke 结果（字符串则 JSON.parse；非法则抛错）。
  4. 按映射顺序把每个请求项转为 `ExportFile`：`file = join(outDir, outName)`，`exists = existsSync(file)`，`bytes = exists ? statSync(file).size : null`。
  5. `errors` 汇总：invoke 级 errors + item.error + `saved !== true` 记 `'<id>: 保存失败'` + 落盘后 `!exists || !bytes` 记 `'<id>: 文件缺失或为空'` + 期望项完全未出现记 `'<id>: 未返回'`。
  6. `ok = errors.length === 0 && files.length === expectedCount && files.every(f => f.saved && f.exists && (f.bytes ?? 0) > 0)`。
  7. 返回 `{ ok, outDir, formats, files, errors }`（不写 manifest 文件，由上层决定）。

- [ ] **Step 1: 写失败测试 `packages/eda-bridge/test/export.test.ts`**

用 fake `Runner`（同 `packages/eda-bridge/test/readback.test.ts` 的 `ok()` 包装）：
1. `normalizeFormats()` 返回 9 项顺序；`normalizeFormats(['DXF','bom','dxf'])` 深等 `['bom','dxf']`；`normalizeFormats(['nope'])` 抛错含 `不支持的导出格式` 与 `nope`。
2. `buildExportInvokeCode(tmp, ['gerber','bom'])` 字符串包含 `getGerberFile`、`getBomFile`、`saveFileToFileSystem`、`pcb-gerber.zip`、`bom.csv`、`bom.xlsx`，不包含 `getPngFile`/`getExportDocumentFile`/`getManufactureData`/`getPickAndPlaceFile`；`buildExportInvokeCode(tmp, ['sch-png'])` 包含 `getPngFile` 不含 `getGerberFile`。
3. `exportBoard('lceda-pro', { eprj3Path, outDir, formats: ['gerber','bom'], runner })`：fake runner 收到 `open`（headless/offline，路径 `/`）→ `invoke --session ... --code-file ...` → `session close --session sid`；fake invoke 返回的 value 模拟两项成功且测试在 fake runner 内（当 args[0]==='invoke' 时）按 code 里出现的 outName 用 `writeFileSync` 写出占位文件（因为 invoke code 本身不在测试里真实执行）。断言 result.ok true、files 3 项、format/id/file/exists/bytes 正确、errors `[]`、且临时 code 文件已删除。
4. fake invoke 返回 `{ items: [...], errors: ['sch: no pages'] }` 且缺少某项 → `ok:false`、errors 非空含 `未返回`/`no pages`；session close 仍被调用一次。
5. `openProject` 失败（runner 返回 code 1 + stderr）→ `exportBoard` reject，且不抛 `closeSession` 错误。

（说明：fake runner 的 invoke 响应需根据 code 内容生成 `items`，或直接在测试里返回固定 `items` 并自行写盘；以测试可稳定断言为准。）

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test packages/eda-bridge/test/export.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 `packages/eda-bridge/src/export.ts`**

按 Interfaces 与表实现。参考 `scripts/probe-export.mjs` 中已验证的 invoke 代码写法（等待文档、`attempt` 封装、`saveFileToFileSystem`）。注意生成代码字符串时用数组 join 或转义模板字符串，避免 backtick 冲突；生成代码里不要含 `return` 之外的顶层 await 问题（沿用 probe 的 `return JSON.stringify(...)` 顶层写法）。

- [ ] **Step 4: 跑测试**

Run: `node --test packages/eda-bridge/test/export.test.ts packages/eda-bridge/test/readback.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/eda-bridge/src/export.ts packages/eda-bridge/test/export.test.ts
git commit -m "feat(bridge): 无头批量导出封装 exportBoard（Gerber/BOM/PnP/STEP/PDF/PNG/SVG/DXF）"
```

---

### Task 2: 管线 `--export` + `board_export` DSH 工具

**Files:**
- Modify: `packages/eda-pipeline/src/build.ts`
- Modify: `packages/eda-pipeline/src/cli.ts`
- Modify: `packages/eda-pipeline/test/build.test.ts`
- Modify: `packages/wish-easyeda-bundle/src/tools.ts`
- Modify: `packages/wish-easyeda-bundle/src/index.ts`（仅当无需改动则不改；工具注册循环已自动包含新增 def）
- Modify: `packages/wish-easyeda-bundle/test/tools.test.ts`
- Modify: `packages/wish-easyeda-bundle/test/index.test.ts`

**Interfaces:**
- Consumes（Task 1）：`exportBoard, type ExportResult, type ExportOptions` from `../../eda-bridge/src/export.ts`（pipeline）/ `../../eda-bridge/src/export.ts`（bundle）。
- Produces：

```ts
// eda-pipeline/src/build.ts
export interface BuildDeps {
  validate: (...)
  readback: (...)
  export?: (bin: string, opts: ExportOptions) => Promise<ExportResult>
}
export interface BuildOptions {
  outDir: string
  lcedaBin?: string
  runner?: Runner
  timeoutMs?: number
  deps?: Partial<BuildDeps>
  export?: boolean              // 新增：构建后执行完整导出
  exportFormats?: string[]      // 可选：限定格式
}
export interface BuildReport {
  ...原有字段...
  exports?: ExportResult | null // 新增（可选字段，避免破坏既有字面量）
  outputs: { report; artifactsDir; projectDir; eprj3; exportsDir?: string }
}
```

- `buildCase1` 改动：
  - `deps.export ?? exportBoard`（默认实现，仅在 `opts.export === true` 时调用）。
  - readback 校验之后：`if (opts.export)` 调 `deps.export(bin, { eprj3Path: written.eprj3Path, outDir: join(outDir,'exports'), formats: opts.exportFormats, timeoutMs: opts.timeoutMs ?? 180000, runner: opts.runner })`；抛错记 `export: <msg>`；结果中 `errors` 逐条记 `export: <msg>`；把结果或 `null` 写入 `report.exports`；`outputs.exportsDir = join(outDir,'exports')`（仅当 opts.export 时设置）。
  - `ok` 条件追加：`(!opts.export || (exports !== null && exports.ok && exports.errors.length === 0))`。
  - `report.json` 正常写入（含 exports）。
- `cli.ts` 改动：
  - `parseCliArgs` 支持 `--export` 布尔；返回 `{ outDir, bin?, export?: boolean }`；usage 更新为 `用法: node packages/eda-pipeline/src/cli.ts [case1] --out <dir> [--bin <lceda-pro>] [--export]`。
  - `main` 把 `export: parsed.export` 传给 `buildCase1`；`printReport` 当 `report.exports` 存在时打印：`导出: <ok ? OK : FAILED>（N 个文件）-> <exportsDir>`、逐 format 一行 `  <format>: <ok ? 文件数>...` 或错误，出错打印 `  导出错误: ...`。
- `tools.ts` 改动：
  - `ToolDeps` 增加 `export?: (opts: { eprj3Path: string; outDir: string; formats?: string[] }) => Promise<ExportResult>`。
  - `createTools` 内 `const exportFn = deps.export ?? ((o) => exportBoard(process.env.WISH_LCEDA_BIN ?? 'lceda-pro', o))`。
  - handlers 新增：
    ```ts
    async export(args: { formats?: string[] }): Promise<BoardExportResult> {
      if (!last) return { ok: false, formats: [], outDir: null, manifestPath: null, files: [], errors: ['尚未构建，先调用 wish_build'] }
      const outDir = join(last.outDir, 'exports')
      const res = await exportFn({ eprj3Path: last.report.project.eprj3, outDir, formats: args.formats && args.formats.length > 0 ? args.formats : undefined })
      const manifestPath = join(outDir, 'manifest.json')
      writeFileSync(manifestPath, JSON.stringify(res, null, 2))
      return { ok: res.ok, formats: res.formats, outDir, manifestPath, files: res.files, errors: res.errors }
    }
    ```
    其中 `BoardExportResult = { ok: boolean; formats: string[]; outDir: string | null; manifestPath: string | null; files: ExportFile[]; errors: string[] }`（从 `../../eda-bridge/src/export.ts` 导入 `ExportFile` 或 `ExportResult['files']`）。注意 `export` 是保留字不能作属性名？在对象字面量中 `export` 可作属性名但有风险——handler 取名 `exportBoard`（`handlers.exportBoard`），工具名仍为 `board_export`。
  - defs 追加（顺序在 `board_check` 之后）：
    ```ts
    defineTool({
      name: 'board_export',
      description: '对最近一次构建导出制造文件（Gerber、BOM、PickAndPlace、STEP、原理图 PDF/PNG/SVG、PCB PDF、DXF），返回导出清单。',
      timeoutMs: 300000,
      parameters: {
        formats: {
          type: 'array',
          items: { type: 'string' },
          description: '可选；要导出的格式子集，如 ["gerber","bom","pnp"]；省略=全部（gerber/bom/pnp/step/sch-pdf/sch-png/sch-svg/pcb-pdf/dxf）',
        },
      },
      output: { schema: OUTPUT_SCHEMA, render: (_args, value) => [{ type: 'text', text: renderExport(value as BoardExportResult) }] },
      async execute(args, exec) {
        exec.signal?.throwIfAborted?.()
        return handlers.exportBoard(args)
      },
    })
    ```
    `renderExport`：中文摘要（`制造文件导出: OK/FAILED`、目录、逐文件 `- <format>/<id> -> <file>（<bytes> 字节）`、错误列表）+ 末尾 JSON 行。
  - 注意：`formats` 参数选填；DSH 校验未传时应为 `undefined`，handler 需容忍 `undefined` / `null`。
- `index.test.ts`：断言注册 5 个工具名字顺序 `['wish_plan','wish_build','board_inspect','board_check','board_export']`；lock:false 时仍注册 5 个。
- `tools.test.ts` 新增（stub `export`，写临时文件不需要——stub 返回含 file/exists/bytes 的 ExportResult 即可，但 handler 会 `writeFileSync(manifestPath)` 到 `join(outRoot, planId, 'exports')`，测试用 `mkdtempSync` 的临时 outRoot；stub 不创建目录时 handler 需 `mkdirSync(outDir,{recursive:true})` 再写 manifest——加进实现）：
  1. 未 build 时 `handlers.exportBoard({})` → `ok:false`、errors 含 `尚未构建`。
  2. build 后 `handlers.exportBoard({ formats:['gerber'] })` → stub 收到 `eprj3Path === report.project.eprj3`、`outDir === join(outRoot, planId, 'exports')`、`formats` 深等 `['gerber']`；返回值含 files、manifestPath 存在且 JSON 可解析；`formats: []` 传给 stub 时为 `undefined`。
  3. stub 返回 `ok:false` + errors → handler 返回 `ok:false` 保留 errors。
  4. `defs` 含 `board_export`，render 输出含 `OK`/`FAILED` 与文件路径；`parameters.formats.type === 'array'`。

- [ ] **Step 1: 写测试**（更新 `index.test.ts`、追加 `tools.test.ts`、`packages/eda-pipeline/test/build.test.ts` 新增一例：注入 stub `deps.export`，`buildCase1({ outDir, export:true, deps:{ validate, readback, export: stub } })` 断言 stub 被调、`outDir === join(outDir,'exports')`、`report.exports.ok===true` 且 `report.ok===true`；stub 返回 `ok:false` 时 `report.ok===false` 且 `report.errors` 含 `export:`。先读现有 build.test.ts 的 stub 写法并复用）。
- [ ] **Step 2: 跑测试确认失败**

Run: `node --test packages/eda-pipeline/test/build.test.ts packages/wish-easyeda-bundle/test/tools.test.ts packages/wish-easyeda-bundle/test/index.test.ts`
Expected: FAIL（新断言失败/类型未实现）。

- [ ] **Step 3: 实现 build.ts / cli.ts / tools.ts 改动**

注意跨包相对导入；`tools.ts` 需要新增 `import { writeFileSync, mkdirSync } from 'node:fs'` 与 `import { exportBoard, type ExportResult, type ExportFile } from '../../eda-bridge/src/export.ts'`；`build.ts` 新增 `import { exportBoard, type ExportOptions, type ExportResult } from '../../eda-bridge/src/export.ts'`。

- [ ] **Step 4: 跑全量单测**

Run: `npm test`
Expected: 全部 PASS（含既有 74 + 新增）。

- [ ] **Step 5: 提交**

```bash
git add packages/eda-pipeline/src/build.ts packages/eda-pipeline/src/cli.ts packages/eda-pipeline/test/build.test.ts \
  packages/wish-easyeda-bundle/src/tools.ts packages/wish-easyeda-bundle/test/tools.test.ts packages/wish-easyeda-bundle/test/index.test.ts
git commit -m "feat: build --export 与 board_export 工具"
```

---

### Task 3: 真实 E2E 导出验证 + README

**Files:**
- Create: `scripts/verify-case1-export.mjs`
- Modify: `README.md`
- Modify: `package.json`（可选：加 `"verify:case1-export": "node scripts/verify-case1-export.mjs"`；若加，保持脚本风格与现有 `verify:case1-e2e` 一致，先读 package.json 现有 scripts）

**脚本行为（`scripts/verify-case1-export.mjs`）：**
- 用 `mkdtempSync(join(tmpdir(),'wish-export-e2e-'))` 建临时目录，`spawnSync(process.execPath, [cliPath, 'case1', '--out', outDir, '--export'], { encoding:'utf8', timeout: 300000 })`（`cliPath = join(root,'packages/eda-pipeline/src/cli.ts')`）。
- 断言 exit status 0、stdout 匹配 `用例 1 端到端构建: OK`。
- 读 `outDir/report.json`：`ok === true`、`errors` deepEqual `[]`、`exports.ok === true`、`exports.errors` deepEqual `[]`、`exports.formats` 长度 9；`exports.files` 长度 11。
- 按 id 查 11 个文件存在且字节 > 0，并断言文件头/结构：
  - `gerber` → `pcb-gerber.zip`：`504b0304`；解压（复用 `scripts/probe-export.mjs` 里的 `readZip` 思路，仅解 central dir + inflateRawSync）条目名包含 `Gerber_TopLayer.GTL`、`Gerber_BottomLayer.GBL`、`Gerber_BoardOutlineLayer.GKO`、`Drill_PTH_Through.DRL`。
  - `bom.csv`、`pnp.csv`：前两字节 `ff fe`（UTF-16LE BOM）；解出文本按 `\t` 切分行数 >= 2（且 bom.csv 文本含 `Designator`/`Comment`；pnp.csv 含 `Designator`/`Mid X`）。
  - `bom.xlsx`、`pnp.xlsx`：`504b0304`。
  - `step` → `board.step`：文本以 `ISO-10303-21;` 开头。
  - `sch-pdf` → `schematic.pdf`：以 `%PDF` 开头。
  - `pcb-pdf` → `pcb-doc.pdf`：以 `%PDF` 开头。
  - `sch-png` → `schematic.png`：`89504e47`。
  - `sch-svg` → `schematic.svg`：文本包含 `<svg`。
  - `dxf` → `pcb.dxf`：文本包含 `$ACADVER` 与 `AC1021`。
- 打印摘要 JSON（files 列表 + bytes + gerber 条目数）并输出 `VERIFY_CASE1_EXPORT_OK`；finally 清理临时目录（`WISH_EXPORT_KEEP=1` 时保留，便于排查）。
- 不检查其他进程 lceda-pro 会话。

**README 更新：**
- 开发节 `build:case1` 行更新为：`npm run build:case1 -- --out ./out-case1 [--export]`（`--export` 额外导出 Gerber/BOM/PnP/STEP/原理图 PDF·PNG·SVG/PCB PDF/DXF 到 `<out>/exports` 并写 `manifest.json`）。
- 工具行更新为 5 个：`wish_plan / wish_build / board_inspect / board_check / board_export`；说明 `board_export` 支持 `formats[]` 子集，默认全部。

- [ ] **Step 1: 写 `scripts/verify-case1-export.mjs`、更新 README.md（与 package.json scripts，如需）**
- [ ] **Step 2: 真实运行验证（需要本机 lceda-pro）**

Run: `node scripts/verify-case1-export.mjs`
Expected: 输出摘要与 `VERIFY_CASE1_EXPORT_OK`（约 60~120 秒）。若失败，按输出定位是 API/路径/断言问题并修复后重跑（不要放宽断言掩盖真实失败，除非 API 事实与 `docs/notes/lceda-pro-export-probe.md` 记录不符，需在报告中注明）。

- [ ] **Step 3: 回归单测**

Run: `npm test`
Expected: 全部 PASS。

- [ ] **Step 4: 提交**

```bash
git add scripts/verify-case1-export.mjs README.md package.json
git commit -m "test(e2e): 用例 1 完整导出真实验证脚本与 README"
```

---

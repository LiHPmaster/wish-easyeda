# M3a 原理图可读性重做（按 readable-schematic 规范）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 `emitSchematic` 生成的原理图按 `skills/readable-schematic/SKILL.md` 可读：分块左→右、电源在上/GND 在下、标注正立清晰不重叠、禁止隐形短桩、图幅不空，并通过真实 lceda-pro 渲染图逐项对照检查表验证。

**Architecture:** 重写 `packages/eda-engine/src/schematic/emit.ts` 的布局与连线部分（保持输出记录格式、库文档内嵌、COMPONENT/ATTR 结构不变）：先按符号实际包围盒做块内布局与块间排布，再按网络类型分两种画法——块内二端网络短直角导连；跨块/电源/地网络用引脚短线 + 可见网络名标签或电源/GND 符号。新增几何校验测试（文字框重叠、隐形线、长电源线、图幅填充率），并跑真实 lceda-pro 构建（netlist-equivalent 必须仍通过）后人工对照 `sch-sheet.png` 检查表。

**Tech Stack:** Node 24 原生 TypeScript，`node --test`，真实 `lceda-pro` 无头渲染。

**Spec:** `docs/superpowers/specs/2026-12-29-wish-easyeda-design.md`（§5.5 `schematic-style`、§4.2 build）+ `skills/readable-schematic/SKILL.md`（§1 规则、§2 检查表、§3 本项目落地）

## Global Constraints

- 纯血 DSH；不新增 npm 依赖；不改 DSH 内核；不改 `packages/eda-engine/src/lib/lib-docs.json` 里的库符号几何（符号引脚坐标固定，只能摆放/旋转/连线/标注）。
- 不调真实大模型。单元测试不调真实 `lceda-pro`；真实渲染验证在 Task 2 由脚本/命令行执行。
- worktree 内无独立 node_modules，跨包导入用相对路径；`npm test` = `node --test "packages/*/test/*.test.ts"`。
- 保持既有对外接口：`emitSchematic(design, opts)` 返回 `DocRecord[]`；文档块结构（内嵌 SYMBOL/DEVICE/FOOTPRINT 文档 + 一个 SCH_PAGE）不变；`COMPONENT` 的 `attrs`、`Designator`/`Value` ATTR、`WIRE`+`LINE`+`NET` ATTR 结构保持能通过 `format validate` 与编辑器回读网表。
- 只关闭自己打开的 lceda-pro 会话；临时目录用 `%TEMP%` 并清理；不干扰其他进程会话。
- 中文文案中性专业；不写“注意/建议你”。
- 不切分支/不 merge/不 push/不派生对话。

---

### Task 1: 重写原理图布局与连线（readable-schematic 落地）

**Files:**
- Modify: `packages/eda-engine/src/schematic/emit.ts`
- Modify: `packages/eda-engine/test/schematic.test.ts`
- Create: `packages/eda-engine/test/schematic-readability.test.ts`（几何可读性断言，可合并进 schematic.test.ts）

**现状问题（务必先看渲染图 `out-case1/artifacts/sch-sheet.png` 与代码）：**
- 5 个块框内元件挤在 220×220 固定小格（符号实际只有 ±20~60，字 7px 极小），块标题 12px 在块底部；块间没有信号流感知。
- 跨块网络（本用例几乎全部电源/地/信号网）只画 20 单位短桩，NET ATTR `valueVisible: false` → 图上是一堆**看不见名字的悬空短线**（正是 spec 说的“引脚短桩式偷懒”）。
- 图幅大半空白（内容高度远小于页面），文字与引脚/符号重叠，元件与线不成体系。

**设计要求（对照 `skills/readable-schematic/SKILL.md` §3，逐条落实）：**

1. **符号包围盒**：从 symbol 文档记录计算每个 device 的实际包围盒：所有 `PIN` 的 `(x,y)` + 图形记录（`RECT`：`dotX1/dotY1/dotX2/dotY2`；`CIRCLE`：中心+半径；`POLYLINE`/`PATH`/`ARC` 的坐标字段；字段名以 `lib-docs.json` 实际内容为准，先打印一个 device 的 symbol records 核对）。没有图形记录的二端器件（CAP/LED）用引脚坐标 ± 本体余量（如 30×20）估算。
2. **块内布局**：
   - 块标题放块框左上角，字号 ≥ 14；块框尺寸由内容包围盒 + 留白（≥ 80）算出，不再用固定小格。
   - 块内元件按格位摆：格宽/格高 ≥ 该元件包围盒对应尺寸 + 2×文字留白（位号/值各占约 20 高、最长文字约 len×7 宽）；先按 1~2 列排，尝试让元件本体互不重叠、引脚留出 ≥ 60 的走线/标注通道。
   - 两类器件可做语义排序（提高左→右信号流）：连接器 `kind==='J'` 放最左；IC（块内 pin 数 > 4 的 U）居中偏左；二端无源件在其右侧或下方成行排列（具体按块内引脚网络就近摆放也可，但必须稳定确定）。
   - 元件允许 `rotation`（0/90/180/270）以优化朝向，但**所有位号/值/网络名文字必须 `rotation: 0` 横排正立**，并随旋转后引脚位置正确摆放、不重叠。若旋转难以保证，可先保持 rotation 0 用间距解决。
3. **块间布局**：块按 `design.blocks` 顺序自左→右，块间间距 ≥ 160。块框与标题之间留空不压内容。
4. **网络画法**：
   - 判定：`GND` 类（网络名 `GND` 或以 `GND` 结尾/包含 `GND`）→ 向下 GND 符号；电源类（`VBUS`/`VBAT`/`VCC`/`+5V`/`+3V3` 等，或块模板 ports 中的电源名）→ 向上电源符号并写名字（如 `VBUS`/`VBAT`，命名保持设计网络名）。电源/GND 符号由短竖线 + 横杠/三角等简单 `LINE`/`RECT`/`CIRCLE`/`TEXT` 记录绘制，或至少短竖线 + 可见文字（`GND` 朝下、电源名朝上），并带可见 `NET` ATTR 使网络名可读。
   - **块内二端网络**（两端都在同一 block 且网络名以 `<blockId>_` 开头，如 `usb1_...`）：用正交短线直连两端（横竖走线，可 T 字分支；优先同一行水平直连或同列竖直直连，必要时 L 形；不得穿过任何元件本体或文字框；不得形成四向十字交点）。
   - **其余网络**（跨块信号如 `LED_IN`、以及跨块的电源/地）：在引脚外侧画 ≤ 40 单位短线，并在短线端放**可见网络名文字**（`ATTR key='NET'` `valueVisible: true`，另用 TEXT/ATTR 明确显示名字，字体 ≥ 10，横排正立，位置在引脚外侧、不压任何元件/文字/其它线）。同名网络靠网络名标签相连（EasyEDA net label 语义）。
   - 注意：EasyEDA 中 `NET` ATTR `valueVisible` 是否真的渲染为网络名、以及是否影响网表连接，需在 Task 2 真实运行中核实；若 `NET` ATTR 可见文字不渲染，则改为额外 `TEXT` 记录显示网络名（仍保留 NET ATTR 用于连接），并在报告中记录实测结论。
5. **文字不重叠**：计算每个文字的近似包围盒（宽 ≈ 字符数 × fontSize × 0.65，中文按 fontSize，高 ≈ fontSize × 1.2；集中常量函数），位号/值/网络名/块标题互不重叠、不压元件引脚与走线；测试用同一函数断言。
6. **图幅利用**：所有内容总包围盒应较充分地占据页面（当前页面尺寸由编辑器默认纸张决定；通过放大间距/字号或按页面比例排布，避免内容只占左上角一角）。真实渲染后看图调整，目标：内容在 PNG 中横向与纵向各占页面 60% 以上且无大块单侧空白。
7. **字号**：块标题 ≥ 14；位号/值 ≥ 10（当前 7 太小）；网络名 ≥ 10；所有文字 `rotation: 0`。
8. **保持连通**：`verifyAll` 的 `netlist-equivalent`、`connectivity`、`sch-drc-zero`、`format validate` 必须继续通过（Task 2 真实验证）。

**测试（`packages/eda-engine/test/schematic-readability.test.ts`）：**
- 用 `resolveDesign('case1', case1(), CASE1_TEMPLATES)` + `emitSchematic` 取 SCH_PAGE 记录（可复用 schematic.test.ts 的 docs() 拆分逻辑）。
- 断言：
  1. 16 个 COMPONENT 仍在且位号/值 ATTR `rotation === 0`、fontSize ≥ 10；块标题 TEXT fontSize ≥ 14；所有 TEXT/ATTR rotation 为 0。
  2. 所有 WIRE 至少满足其一：其 NET ATTR `valueVisible === true`，或存在覆盖其网络的可见网络名 TEXT，或它是同块二端网络直连线（网络名以 `<blockId>_` 开头且两端引脚在记录中可查）。不存在“隐形悬空短桩”。
  3. 所有网络（`design.nets` 的 key）都在记录中有至少一处可见出现（wire NET value 或 TEXT value 含网络名），含 `GND`、`VBUS`、`VBAT`、`LED_IN`。
  4. 近似文字包围盒两两不重叠（允许 0 容差；同一 COMPONENT 的位号与值也不重叠）。
  5. 块区域 RECT 从左到右按 `design.blocks` 顺序排列且相邻块间隙 ≥ 160；块标题位于各自块内左上部。
  6. 电源/地符号存在：GND 引脚处有向下符号（可用带 GND 可见标签的 wire/line/text 结构判定），电源引脚处有向上符号/标签。断言具体可检查即可（不要写死实现细节，允许合理结构）。
  7. 图幅：内容总包围盒宽高均 ≥ 800×500（按 case1 新布局下限；实现后按实际值收紧或放松到稳定值）。
- 更新 `schematic.test.ts` 中因布局改变而失败的断言（仅改坐标相关断言；结构断言保留），不得删减连通性覆盖。

- [ ] **Step 1: 先核对 lib-docs symbol 记录字段与包围盒，写失败测试**
- [ ] **Step 2: 跑 `node --test packages/eda-engine/test/schematic.test.ts packages/eda-engine/test/schematic-readability.test.ts` 确认失败**
- [ ] **Step 3: 重写 `emit.ts` 布局与连线实现**
- [ ] **Step 4: 跑单测 `npm test`（全量）确保不回归（包括 PCB/verify/plan 测试）**
- [ ] **Step 5: 提交**

```bash
git add packages/eda-engine/src/schematic/emit.ts packages/eda-engine/test/schematic.test.ts packages/eda-engine/test/schematic-readability.test.ts
git commit -m "feat(engine): 按 readable-schematic 规范重做原理图布局与标注"
```

---

### Task 2: 真实 lceda-pro 渲染验证与看图修订

**Files:**
- Modify: 按看图结果迭代 `packages/eda-engine/src/schematic/emit.ts`（及 Task 1 测试断言）
- Create: `scripts/verify-schematic-readability.mjs`（几何断言脚本，读 report/artifacts 或直接 emit 记录 + 真实 build 渲染）
- Update: 视需要 `README.md` 一行说明原理图遵循 `skills/readable-schematic/SKILL.md`

- [ ] **Step 1: 真实构建并保留截图**
  Run（在 worktree 根目录，用独立输出目录，不进 git）：
  `node packages/eda-pipeline/src/cli.ts case1 --out ./.schematic-preview`
  Expected：输出 `用例 1 端到端构建: OK`；5 项校验全通过；`.schematic-preview/artifacts/sch-sheet.png` 存在。
  若失败：查看 `report.json` 的 `errors` 与 `checks` 定位（`netlist-equivalent` 失败最常见：网络名标签未生效或 wire 断开 → 调整连线/标签实现后重建，不要放宽校验）。
- [ ] **Step 2: 用 Read 工具查看 `.schematic-preview/artifacts/sch-sheet.png`，逐项对照 `skills/readable-schematic/SKILL.md` §2 检查表**
  （若子对话无法查看图片，则至少用脚本对 PNG 尺寸、内容像素外接框做量化检查，并在报告里注明未人工看图，由主对话复核。）
  重点看：文字是否逐字可读、是否压线/压符号、隐形短桩是否消除、电源/GND 符号方向、块标题与布局、空白比例。
- [ ] **Step 3: 按看图结果修改布局参数（间距/字号/位置/符号）并重跑 Step 1-2，直到检查表通过（至少 2 轮迭代；每轮保留记录）**
- [ ] **Step 4: 回归全量验证**
  Run: `npm test`（全 PASS）
  Run: `node scripts/verify-case1-e2e.mjs`（输出 `VERIFY_CASE1_E2E_OK`；若脚本断言因原理图记录数/坐标假设失败，按新布局更新断言，不删真实性检查）
- [ ] **Step 5: 提交**

```bash
git add packages/eda-engine/src/schematic/emit.ts packages/eda-engine/test/schematic*.test.ts scripts/verify-case1-e2e.mjs scripts/verify-schematic-readability.mjs README.md
git commit -m "test(e2e): 真实渲染检查原理图可读性并迭代布局"
```

（`scripts/verify-schematic-readability.mjs`：可放在 Step 1 前先建：断言 `sch-sheet.png` 尺寸合理、内容像素包围盒占比 ≥ 60%×60%，外加可选几何规则；如像素分析太复杂可只做 PNG 尺寸/存在断言并在报告说明，主对话会自行看图。）

---

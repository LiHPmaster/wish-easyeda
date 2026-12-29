# M3b PCB 布局与丝印可读性重做 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 重做用例 1 的 PCB 布局与丝印：板框贴合内容、元件按功能块紧凑分区（USB 输入 → 充电 → 电池 / 555 振荡 → LED）、走线短直、位号/值丝印清晰可读且不压焊盘/不重叠，并通过真实 lceda-pro 渲染图检查与 DRC 0 验证。

**Architecture:** 只改 `packages/eda-engine/src/pcb/layout.ts`（新的 `CASE1_PLACEMENT` 与 `CASE1_BOARD`）与 `packages/eda-engine/src/pcb/emit.ts`（丝印 ATTR 字号/位置，必要时加元件外框或区块标注）。路由器 `router.ts` 不改，靠新布局让走线自然短直；若个别位置导致路由失败/DRC，调整元件坐标而不是放宽校验。真实渲染 `pcb-board.png` 看图至少 2 轮迭代。

**Tech Stack:** Node 24 原生 TypeScript，`node --test`，真实 `lceda-pro` 无头构建与渲染。

**Spec:** `docs/superpowers/specs/2026-12-29-wish-easyeda-design.md`（PCB 布局与制造约束）+ `skills/readable-schematic/SKILL.md` §1（#3 电源上/地在下、#9 相关元件放一起、#10 丝印横排正立不重叠、#11 不挤也不空）。

## Global Constraints

- 纯血 DSH；不新增 npm 依赖；不改 DSH 内核；不改 `lib-docs.json` 的封装几何。
- 不调真实大模型。单测不调真实 `lceda-pro`；真实构建/验证在 Task 2 执行。
- worktree 内无独立 node_modules，跨包导入用相对路径；`npm test` = `node --test "packages/*/test/*.test.ts"`。
- 不修改 `router.ts` 的路由算法/DRC 规则；`netlist-equivalent`、`connectivity`、`drc-zero`、`sch-drc-zero`、`bom` 与 PCB format validate 必须继续通过；`defaultPlacement` 对非用例 1 设计的兜底保持可用。
- 只关闭自己打开的 lceda-pro 会话；临时目录用 `%TEMP%` 并清理；`SERVER_SHUTTING_DOWN` 等几秒重试一次。
- 中文文案中性专业；不写“注意/建议你”。
- 不切分支 / 不 merge / 不 push / 不派生对话。
- 真实 e2e 断言 `report.generated.lines/vias` 是基线常量：布局变化后按新布局的确定值更新 `scripts/verify-case1-e2e.mjs` 与 `packages/eda-engine/test/pcb.test.ts` 中写死的数字（不删减连通性/DRC 检查）。

---

### Task 1: 重做用例 1 PCB 布局、板框与丝印

**Files:**
- Modify: `packages/eda-engine/src/pcb/layout.ts`
- Modify: `packages/eda-engine/src/pcb/emit.ts`
- Modify: `packages/eda-engine/test/pcb.test.ts`
- Create: `packages/eda-engine/test/pcb-layout.test.ts`（几何可读性断言）

**现状问题（先看 `out-case1/artifacts/pcb-board.png`）：**
- 板框 6000×4000 mil 远大于元件总规模（主要封装约 300×400 mil），元件散落在四个角，中间大片空板。
- 元件按功能块之间距离很远（J1 左上、J2 左下、D1 右中），走线横跨整板、绕远。
- 丝印位号/值 `fontSize: 45`、位置固定 `x±60, y+40`，常压焊盘或互相挨着/出界。

**设计要求：**
1. **板框**：按内容重算 `CASE1_BOARD`（参考 3000~4200 × 2200~3200 mil，四周留 150~300 mil 工艺边）；元件与焊盘必须全部在板框内且距边 ≥ 100 mil。
2. **分区布局**（参考 mil 坐标；允许按实际封装尺寸调整，必须满足下列相对关系）：
   - USB 输入块（J1、R1、R2）在板左缘，J1 接口朝板边（保留 angle 0 即可，放最左）；R1/R2 紧贴 J1 的 CC 引脚一侧。
   - 充电块（U1、R3、C1、C2）在 J1 右侧，U1 居中，R3 靠 PROG 脚，C1/C2 靠 U1 电源脚。
   - 电池接口 J2 靠近 U1 的 VBAT 脚一侧（下排左侧或上排右端），距板边留连接器操作空间。
   - 555 振荡块（U2、R4、R5、C3、C4、C5、R6）成组放在 U1 下方/右侧，U2 居中，R/C 围绕 U2 对应引脚排列（R4/R5 靠 DISCH/TRIG，C3/C4 靠 TRIG/CV，C5 靠 VBAT/GND，R6 靠 OUT）。
   - LED 块（D1）在 R6 右侧/下侧，靠近板边便于观察。
   - 同块元件中心间距建议 ≤ 900 mil；块与块之间不要出现 > 1200 mil 的无件空洞；板上元件覆盖的外接框宽、高均 ≥ 板框的 50%（即布局紧凑，不散落）。
   - 保持 angle 0（若为缩短走线旋转某二端件，需确保丝印不旋转/不重叠且路由仍 0 DRC；不确定就全部 angle 0）。
3. **走线短直**：尽量让相连焊盘同侧/同排，减少跨板长线；理想情况最长走线明显短于当前（当前有横跨 ~4000 mil 的线）。`routed.failures` 必须为空、DRC 0。
4. **丝印**：
   - 位号与值 `valueVisible: true`、`angle: 0`、`fontSize` 增大到清晰可读（例如 60~75；按真实渲染图调整，不与焊盘/其它丝印/板边重叠）。
   - 位号与值分两行放在元件本体上方（如 Designator 在 y+55、Value 在 y+55+fontSize，或按封装实际外框上沿 + 间距），不能压焊盘；对连接器/大封装按实际外框调整位置。
   - 同一元件位号与值不重叠；不同元件丝印不重叠；全部在板框内。
   - 可在每块附近加一个小号 `TEXT` 区块名（如 `USB-C 输入`、`TP4056 充电`、`电池`、`555 振荡`、`LED`）放在丝印层，字号 70~90、不压任何焊盘/丝印；若加则需避免与元件丝印重叠。
5. **保持确定性**：布局与丝印位置纯函数、无随机；两次生成完全一致。

**测试（`packages/eda-engine/test/pcb-layout.test.ts`）：**
- 用 `resolveDesign('case1', case1(), CASE1_TEMPLATES)` + `defaultPlacement` + 读取 `footprintPads`/封装外框计算每个元件近似外框，断言：
  1. 所有元件焊盘/外框在板框内，距边 ≥ 100 mil。
  2. 元件外框两两不重叠，且同块中心距 ≤ 900 mil（或块外接框紧凑）、整体元件外接框宽高 ≥ 板框 50%。
  3. `emitPcb` 中 Designator/Value 丝印 ATTR `valueVisible === true`、`angle === 0`、`fontSize >= 60`，文字近似包围盒两两不重叠、不压任何焊盘、在板框内。
  4. 走线：最长 track 长度 ≤ 2800 mil（按新布局实测收紧到稳定值），`routed.failures.length === 0`。
- 更新 `packages/eda-engine/test/pcb.test.ts` 中因板框尺寸/坐标/丝印变化失败的断言（仅改具体数值断言，保留结构与 DRC 覆盖）。
- 跑 `npm test` 全量通过后提交。

- [ ] **Step 1: 读取封装 pad/外框尺寸与当前 pcb-board.png，写失败测试**
- [ ] **Step 2: 跑 `node --test packages/eda-engine/test/pcb.test.ts packages/eda-engine/test/pcb-layout.test.ts` 确认失败**
- [ ] **Step 3: 重写 `layout.ts` 坐标/板框与 `emit.ts` 丝印（可加块名 TEXT）**
- [ ] **Step 4: `npm test` 全量通过**
- [ ] **Step 5: 提交**

```bash
git add packages/eda-engine/src/pcb/layout.ts packages/eda-engine/src/pcb/emit.ts packages/eda-engine/test/pcb.test.ts packages/eda-engine/test/pcb-layout.test.ts
git commit -m "feat(engine): 重做用例1 PCB 布局、板框与丝印"
```

---

### Task 2: 真实 lceda-pro 渲染验证与看图迭代

**Files:**
- Modify: 按看图结果迭代 `layout.ts`/`emit.ts` 及 Task 1 测试断言
- Modify: `scripts/verify-case1-e2e.mjs`（更新 `generated.lines/vias` 基线常量）
- Create: `scripts/verify-pcb-layout.mjs`（读取 `.pcb-preview/report.json`/artifacts 做量化检查：板框尺寸、元件数 16、lines/vias > 0 且与 report 一致、pcb-board.png 存在且非空且有内容像素，输出 `VERIFY_PCB_LAYOUT_OK`）
- Update: 视需要 `README.md` 一行

- [ ] **Step 1: 真实构建并保留截图**
  `node packages/eda-pipeline/src/cli.ts case1 --out ./.pcb-preview`
  Expected：`用例 1 端到端构建: OK`；5 项校验全通过；`.pcb-preview/artifacts/pcb-board.png` 存在。
  若 DRC/router 失败：调整元件坐标/间距，不要放宽校验。
- [ ] **Step 2: Read `.pcb-preview/artifacts/pcb-board.png`（必要时放大裁剪）看图**
  重点看：元件分区是否成组、是否散落/板大件小、走线是否短直少绕、丝印是否清晰可读不压焊盘不重叠、板框是否贴合。
- [ ] **Step 3: 按看图结果改坐标/丝印参数，重跑 Step 1-2，至少 2 轮迭代并记录每轮改了什么**
- [ ] **Step 4: 回归**：`npm test` 全 PASS；`node scripts/verify-case1-e2e.mjs` 输出 `VERIFY_CASE1_E2E_OK`（lines/vias 为更新后的新确定值）；`node scripts/verify-pcb-layout.mjs` 输出 `VERIFY_PCB_LAYOUT_OK`
- [ ] **Step 5: 提交**

```bash
git add packages/eda-engine/src/pcb/emit.ts packages/eda-engine/src/pcb/layout.ts packages/eda-engine/test/pcb*.test.ts scripts/verify-case1-e2e.mjs scripts/verify-pcb-layout.mjs README.md
git commit -m "test(e2e): 真实渲染检查 PCB 布局与丝印并迭代"
```

---

# 许愿式硬件开发 Agent（wish-easyeda）设计

- 日期：2026-12-29
- 状态：待用户审阅
- 赛事：嘉立创EDA「AI驱动硬件开发工具生态热身赛」— AI Agent 赛道
- 交付位置：`E:\项目\基于DSH的easyeda-agent`（GitHub 新公开仓库，暂定名 `wish-easyeda`）

## 1. 背景与目标

### 1.1 赛事硬要求（摘要）

- 端到端许愿式：一句话 / 想法 → 可编辑的原理图、PCB、BOM 与制造文件；增量改版保持锁定约束；闭环复验。
- ≥3 个可运行测试用例；中文 README + 验收表 + 安装/运行命令；演示视频（场景、操作、真实可验证结果、边界）；README 与视频开头带话题 `#嘉立创EDA AI生态热身赛`。
- 多模型兼容加分：同一作品版本、同一测试套件，每家厂商计一次，列明模型名/版本、样例、预期结果、运行命令。
- 赛事期间（2026-12-03 ~ 2027-02-12）新建公开 GitHub 仓库，原创项目，有从开始起的连续真实 commit / PR 记录；一人一项目。
- 评审：AI 评审 + 社区影响力 + 大众评审 + 专家评审。

### 1.2 已有失败证据（必须正视）

上一轮尝试用「嘉立创EDA CLI + 模型自由发挥」做 555 呼吸灯板，产物出现：

- 器件 0° 平放、不旋转，布局无分区、无流程顺序；
- 自动布线混乱，丝印压焊盘 / 出板，无热过孔（TP4056 EP 悬空）；
- 原理图是"引脚短桩 + 网络标签"式偷懒画法，不可读；
- BOM 多为扩展库器件，未做基础库优先。

结论：**画图质量不能靠提示词保证**，必须把"规范绘图"下沉到确定性、可单测的引擎；模型只做设计决策（理解许愿、选块、定参数、选型、改版决策、读校验报告后重规划）。

### 1.3 目标与非目标

- v1 目标：三个递进用例端到端可运行（许愿 → 原理图 + PCB + BOM/制造文件 → 增量改版 → 复验），每一步在看板上实时可见；2 层板为主。
- 非目标：任意复杂电路一句话出完美规范图；>2 层板自动叠层（作冲刺项）；高速信号 / 阻抗控制；SPICE 仿真；外壳与面板；fork 或修改 DSH 内核；EDA 之外的能力。

## 2. 产品定位与域锁定

### 2.1 一句话定位

一个只做嘉立创 EDA 的独立 Agent 产品：用户装好嘉立创EDA专业版与 Node，一条命令启动，浏览器打开就是"许愿对话 + 实时板子看板"；说一句话出规范原理图 + PCB + BOM/制造文件，再用自然语言改版。

**职责分工（对外口径）**：AI 定设计（拓扑、选型、参数、改版决策），引擎保规范（坐标、旋转、走线、丝印、校验）。**不表述为"AI 不画图"**。

### 2.2 "纯血 DSH" 边界

| 层 | 谁负责 | 我们提供什么 |
|---|---|---|
| 内核：会话、上下文压缩、流式、工具循环、多模型适配、权限、Web 服务、Web 客户端、热重载 | DSH 官方（不改、不 fork） | 声明 `engines.dsh` 版本范围，只用文档化扩展点 |
| 产品层 | 我们 | DSH bundle 组合包 `wish-easyeda-bundle`（`dsh.bundle.patch` + `cordis.patch.yml`）+ 薄启动器 `wish-easyeda` |

- 启动方式：`wish-easyeda` 安装/复用专用 profile `wish-easyeda`（`dsh plugin --profile wish-easyeda add <tarball>`），用自有命令行启动 Web；表层组合包通过 DSH 的"组合包持有自己的命令行"机制（`cmdlineArgs` 启动提供方）声明自己的 flag（如 `--port`、`--open`、`--project-dir`）。
- 扩展点清单（已核对官方文档）：`ctx.tools.register`、`ctx.tools.restrict`、`ctx.tools.guard`、`tools/pre-execute`、`ctx.systemPrompt.section`、`ctx.permissionPresets`（presets + defaultPreset）、Web Client 的 client modules / `ctx.slots`、`registerAdapter`、`ctx.approval`。

### 2.3 域锁定（只做立创 EDA 的事，三层，默认开启）

1. **提示层**：`systemPrompt.section` 注入产品身份与域规则；非 EDA 请求明确拒答并说明能力范围（"我只能做电路与 PCB 设计相关的任务"）。
2. **工具层**：工具表只有 EDA 工具（§4 列出的 6 个）+ 受限文件工具（仅工程目录）+ 受限 shell（仅放行 `lceda-pro` 与本包脚本）；`ctx.tools.guard()` 做单调最终拒绝；不注册 web 搜索、通用 subagent、电脑操作等无关工具。
3. **权限层**：自定义固定权限预设（EDA 工具自动放行、未知工具拒绝），界面不暴露"放开一切"的开关；默认预设写入 bundle patch。
- 锁定是默认配置（`domain.lock: true`），提供显式配置项可关闭以免变成"硬性阉割"；README 说明这是产品定位。

## 3. 总体架构

```
┌──────────────────────────── 用户浏览器 ────────────────────────────┐
│  DSH Web Client（官方外壳） + 我们的 client 模块（board-view）        │
│   · 对话流（DSH 原生）  · 右侧「板子看板」slot：实时视口流/步骤时间线/  │
│     当前动作高亮/校验报告/制品导出  · 新会话许愿模板卡片               │
└───────────────────────────────┬───────────────────────────────────┘
                       DSH Web Server / Gateway（官方）
┌───────────────────────────────┴───────────────────────────────────┐
│  DSH 宿主（官方内核，未改）                                          │
│  Agent loop · Sessions · Compaction · Token meter · LLM adapters    │
│  Approval · Permission presets · Web server · Client modules/slots  │
│  ┌──────────────────── wish-easyeda-bundle（我们的组合包）────────────┐ │
│  │ domain-lock    人设 section + 工具白名单 guard + 域拒答 + 权限预设│ │
│  │ eda-tools      模型可见的 6 个粗粒度工具（见 §4）                │ │
│  │ eda-bridge     服务：封装 lceda-pro CLI（会话/超时/重试/导出/回读）│ │
│  │ eda-engine     纯 Node 确定性引擎（不调用模型，可单测）           │ │
│  │ board-view     client 模块：看板 slot + 状态订阅                  │ │
│  │ spec-skills    spec 真源 + 规范/工作流 skill 注入                 │ │
│  │ model-profiles 模型配置模板（DeepSeek 默认 + 4 家 OpenAI 兼容）   │ │
│  └────────────────────────────────────────────────────────────────┘ │
└───────────┬──────────────────────────────────────┬────────────────┘
            │ 子进程 invoke / doc api / 导出/回读   │ 读回：网表/DRC/图片/BOM
   ┌────────┴────────┐                    ┌────────┴─────────┐
   │ lceda-pro CLI   │◄──────────────────►│ 嘉立创EDA专业版   │
   └─────────────────┘                    └──────────────────┘
```

**组件职责**

| 组件 | 职责 | 不做 |
|---|---|---|
| domain-lock | 人设段、工具白名单、域拒答钩子、权限预设 | 不碰业务逻辑 |
| eda-tools | 把引擎与桥包装成 6 个模型工具；返回结构化报告 | 不暴露写坐标/写走线的细粒度接口 |
| eda-bridge | 探测客户端、管理 headless 会话、`invoke --code-file`、`format validate`、打开工程、触发渲染/DRC/导出、读回、超时重试、会话清理 | 不做几何计算 |
| eda-engine | IR、块模板、原理图布局、PCB 布局/旋转/布线策略/丝印/覆铜/热、校验器、影响分析、diff、修复策略、DOCHEAD 写出 | 不调用模型、不直接起编辑器 |
| board-view | 看板 UI 与状态订阅、模板卡片 | 不持有业务状态（状态在 host） |
| bench（独立 CLI） | 同一用例+同一命令对不同模型跑完整流程，产出验收表 | 不属于运行时 bundle |

**模型-引擎分工原则**：模型只输出结构化决策（需求卡、选块与参数、变更请求、重规划决定），**不直接产出坐标、走线、丝印**；引擎不调用任何 LLM。

## 4. 工作流

### 4.1 模型可见工具（6 个，粗粒度）

| 工具 | 入参 | 行为 |
|---|---|---|
| `wish_plan` | `request: string`（用户原话） | 引擎匹配块模板、算派生参数与布局分区，返回方案卡（块、参数、BOM 预览、假设、待确认问题） |
| `wish_build` | `planId` | 执行 §4.2 全流程，返回构建报告 |
| `wish_revise` | `change: string`（用户改版原话） | 影响分析 → 变更单 → 应用 → 全量复验 → diff 报告 |
| `board_inspect` | `scope?` | 返回当前板子模型摘要（块、器件、网络、约束、上次校验结果） |
| `board_check` | 无 | 复跑校验器并返回逐条结果 |
| `board_export` | `formats[]` | 导出 Gerber / BOM / PickAndPlace / STEP / 原理图 PDF·PNG / 报告 |

模型在此之上还可使用 DSH 自带的用户提问机制补关键参数。工具返回值一律为结构化 JSON（含 `pass/fail`、明细、对象 id 列表），模型据此决策，不解析图片。

### 4.2 一次许愿（build）

1. 用户输入一句话（聊天框，附许愿模板卡片示例）。
2. 模型调 `wish_plan`：引擎把原话交给模型归纳为**需求卡**（DSH 侧由模型完成，但字段由引擎 schema 校验）：
   ```json
   {
     "blocks": [{ "type": "usb-c-input", "params": {} }, { "type": "tp4056-charger", "params": { "iCharge": "500mA" } }],
     "power": { "vin": "5V", "rails": ["3.3V/500mA"] },
     "interfaces": ["I2C"],
     "mechanical": { "maxSize": [60, 40], "layers": 2 },
     "constraints": ["基础库优先", "Type-C 口在板边"],
     "assumptions": ["未指定电池容量，按 1S 锂电默认"]
   }
   ```
   缺关键项时由模型向用户提问；可采用默认值但必须写入 `assumptions` 并在方案卡展示。
3. 引擎 `plan(需求卡)`：精确匹配块模板；多候选时返回候选与差异由模型选；计算派生参数（电阻/电容值、封装、电流、功率预算、板框估算、分区计划）；返回方案卡。用户确认后进入构建（不确认则模型继续调用并说明假设）。
4. 引擎 `generate(plan)`：离线计算几何，写出 `.esch2` / `.epcb2` DOCHEAD 源文件 → `lceda-pro format validate --file` 门禁。
5. 桥 `open + readback`：打开工程 → 触发渲染/DRC/网表/BOM 导出 → 读回（网表文件、DRC 报告、BOM、PNG/SVG、`getCurrentRenderedAreaImage`）。
6. 引擎 `verify`：期望拓扑 vs 读回网表、DRC 错误数 == 0、几何/可制造/BOM/原理图规范规则全部判定（§5.5）。失败进入修复策略表（§5.6），最多 K 轮；仍失败则返回结构化失败报告，由模型重规划或向用户说明。
7. 输出制品与报告（JSON + 人读 Markdown + HTML）。全过程按步骤向看板推送事件（§6）。

### 4.3 一次增量改版（revise）

1. 用户自然语言改版请求（例："把 3.3V 稳压改成 Buck，Type-C 和板框别动"）。
2. 模型将其解析为**变更请求**：`{ op: "swap"|"add"|"remove"|"param"|"reroute", target, params }` 列表，交给 `wish_revise`。
3. 引擎 `impact(change)`：列出受影响器件/网络/走线/规则，检查锁定约束是否被触碰；返回**变更单**（影响范围、预计修改对象、冲突项）。冲突则阻止并明确报告，不静默修改。
4. 应用变更（最小改动原则）：未受影响块保持器件 id、相对布局与坐标；只重排/重布受影响块，然后全量复验 + `diff`（网表 diff、器件增删、网络变化、几何变化、校验结果）。
5. 看板只高亮改动对象；导出制品更新；报告写清"改了什么、没改什么、复验结果"。

### 4.4 锁定约束

约束类型（存工程目录 `wish.lock.json`，改版与构建时强制检查）：

- `board`：板框、尺寸上限、层数；
- `region`：指定分区位置/范围；
- `component`：固定料号 / 封装 / 位置（如"Type-C 在板边"）；
- `net`：网络名与拓扑保持（如"GND 网络结构不变"）；
- `param`：参数值不改（如"电池充电电流 500mA"）。

违反约束时返回冲突报告并停止该步，不自动"修正"用户约束。

## 5. 引擎与规范

### 5.1 引擎模块（`eda-engine`，纯 Node + TypeScript，无 UI 依赖）

| 模块 | 内容 |
|---|---|
| `ir` | 中间表示：器件实例、网络表、块实例、端口、约束、板属性；纯 JSON，可序列化 |
| `blocks/` | 块模板库（§5.2） |
| `schematic/` | 原理图布局：功能分区、区域内导线直连、跨块网络标签/端口、标注 |
| `pcb/` | 布局（分区→关键器件→自动旋转/对齐→扇出）、手布关键线、自动布线 job、丝印、覆铜、热过孔 |
| `verify/` | 校验器集合（§5.5） |
| `revise/` | 影响分析、最小改动应用、diff、约束检查 |
| `repair/` | 失败修复策略表（§5.6） |
| `dochead/` | `.esch2` / `.epcb2` DOCHEAD 源文件写出（版本绑定，经 `format validate` 门禁） |
| `spec/` | 规范真源 YAML（§5.7） |

### 5.2 块模板 schema

每个块（如 `usb-c-input`、`tp4056-charger`、`ldo-3v3`、`buck-3v3`、`ne555-astable`、`led-indicator`、`i2c-sensor`、`tactile-key`、`header-breakout`、`mcu-min-system`、`mos-low-side-driver`）是一个目录，包含：

- `paramsSchema` + 默认值 + 派生计算（如按充电电流算 PROG 电阻、按电流/功耗选封装）；
- `schematic`：模板电路（器件清单、内部网络、对外端口接口、规范画法提示：符号/电源符号/网络标签/标注）；
- `pcb`：相对布局模板（尺寸估算、关键器件位置与朝向约束、去耦紧贴、热焊盘过孔规则、环路面积）；
- `rules`：块级校验规则（如 EP 热过孔数 ≥ 阈值、去耦电容距 IC ≤ X mm、大电流线宽查表）；
- `provenance`：每个料号的基础库/扩展库标识与依据。

v1 块库**只从 3 个用例反推**，不做大而全。

### 5.3 原理图规范（硬规则）

- 按功能分区、信号流自左向右（输入→充电/保护→转换→功能→输出/接口），每块带标题与注释；
- 块内连接用真实导线连到引脚（禁止"引脚短桩 + 网络标签"式偷懒）；跨块使用网络标签与端口；
- 电源/地用规范电源符号；参数完整（值、单位、位号、极性）；位号按块分组，可在 PCB 完成后统一重排。

### 5.4 PCB 规范（硬规则）

1. **分区**：电源/功率、充电、转换、数字/控制、模拟、接口分区；连接器贴边、按键/指示灯在可及位置；
2. **相对布局**：块模板给出关键器件相对位置；去耦电容紧贴电源脚；晶振近 MCU；反馈网络短回路；
3. **自动旋转**：按每个器件各引脚的目标扇出方向打分，选 0°/90°/180°/270°；再做对齐、等距、正交摆放；
4. **布线**：先由引擎在画布上按拓扑生成关键线（电源主干、地、差分、大电流、晶振、反馈），线宽按电流/温升查表、过孔按载流并联；剩余信号走 `startAutoRouting` job + `getAutoJobStatus` 轮询，失败可按策略重试/局部重排；
5. **丝印**：器件旁自动放置，不压焊盘、不出板、字高与方向符合 spec；
6. **热设计**：EP/散热焊盘按规则打热过孔阵列；大功率器件铜面积规则；
7. **覆铜与收尾**：GND 覆铜、热焊盘连接、DRC 修复循环直到 0 错误。

### 5.5 校验器清单（每个可单独测试）

| ruleId | 判定 |
|---|---|
| `netlist-equivalent` | 期望拓扑（引擎 IR）vs 编辑器读回网表，逐网络比对器件-引脚 |
| `connectivity` | 无悬空/单端网络；无短路（电源-地、异网络短接） |
| `drc-zero` | 读回编辑器 DRC 报告：错误数 == 0（警告单独列出） |
| `silkscreen` | 丝印压焊盘 / 出板 / 字高与方向 |
| `geometry` | 器件间距、器件越界、板边距离、焊盘环宽、孔径、孔距 |
| `manufacturability` | 最小线宽/线距/孔径符合嘉立创工艺能力表（spec 配置） |
| `thermal` | EP/大功率器件热过孔与铜面积满足块规则 |
| `bom` | 器件均有位号/料号/封装/值；基础库优先并标注来源；BOM 与实际一致 |
| `schematic-style` | 无引脚短桩式偷懒、标注完整、分区标题齐全 |

### 5.6 失败修复策略表（`repair/`）

`fail ruleId + 对象 → action`（确定性，不经模型）：如 `silkscreen` → 移丝印；`geometry` 间距 → 移动/旋转/缩线宽；`connectivity` → 回退该块重排；`drc-zero` → 局部重布/加过孔/调线宽；`thermal` → 补热过孔。最多 K 轮；超限则返回结构化失败报告交模型重规划或由模型向用户解释。

### 5.7 spec 真源与测试

- `spec/` 为单一真源（网格/单位、间距、线宽-电流-温升表、过孔参数、丝印字高、工艺能力表、块规则阀值），代码与测试从 spec 读取，改 spec 即改行为；
- 单测：引擎纯函数 golden 测试（IR → 几何/网表/DOCHEAD 快照/校验结果）；每个校验器正反例；
- 集成门禁：`lceda-pro format validate` + headless 回读集成测试（本机 lceda-pro）；
- 测试不调用真实大模型（沿用隔离副本 + 桩 + 失败注入），bench 除外。

## 6. 看板与界面

- 以 DSH Web Client 为外壳，通过 client modules / `ctx.slots` 注册右侧「板子看板」面板与新会话模板卡片，不另起前端。
- 看板内容：
  1. **实时视口流**：编辑器当前画面（`DMT_EditorControl.getCurrentRenderedAreaImage`）按阶段节奏抓取推送，始终与编辑器真实画面一致；
  2. **步骤时间线**：规划 → 原理图生成 → 校验 → 布局 → 旋转/摆放 → 布线 → 丝印 → 覆铜 → 校验 → 导出，每步状态（进行中/通过/失败/回修次数）；
  3. **当前动作高亮**：正在生成/修改的对象 id 与屏幕矩形（当前块、器件、网络）；
  4. **校验报告**：逐条 ruleId、通过与否、对象链接；
  5. **制品区**：Gerber / BOM / PickAndPlace / STEP / 原理图 PDF·PNG 下载；
  6. **改版视图**：变更单、diff 高亮（增/删/改）。
- 状态模型在 host 插件（`board-view` host 侧），通过 DSH Gateway（remote/event）推给 client slot；client 只负责渲染与订阅。
- 失败降级：编辑器不可用时看板显示诊断信息与 `wish-easyeda doctor` 指引。

## 7. 模型接入与多模型兼容

- 默认模型：DeepSeek（DSH 官方 adapter）。
- 兼容候选（OpenAI 兼容，须支持工具调用，各 1 家）：通义千问 Qwen（阿里云百炼）、Kimi（Moonshot）、智谱 GLM、硅基流动 SiliconFlow；在 `model-profiles` 给出配置模板，API Key 用户自填（DSH 设置页）。
- `bench` 独立 CLI：`bench run --model <profile> --case <1|2|3>`，同一仓库 tag、同一用例、同一命令，跑完整流程（plan → build → revise → verify → export），产出 `bench/reports/<vendor>-<model>-<version>.json/.md`：厂商、模型名/版本、日期、运行命令、样例输入、预期结果、实际结果（逐项 pass/fail、耗时、token 用量）、产物路径。
- 计数规则：按赛事要求，每家厂商计一次；同一版本 tag（如 `v1.0.0`）对全部厂商跑同一套用例后汇总进 README 验收表。
- 非 DeepSeek 模型差异处理：工具调用不稳定时 bench 记录失败原因而非静默重试；引擎不依赖任何特有模型能力。

## 8. 测试用例与验收

### 8.1 三个递进用例

| # | 难度 | 需求（许愿原话示例） | 覆盖块 | 改版场景 |
|---|---|---|---|---|
| 1 | 入门（必达） | "做一个锂电供电、Type-C 充电的 555 呼吸灯板"（**赛事示例原题**，直接对标上次失败） | `usb-c-input`、`tp4056-charger`、`battery-1s`、`ne555-astable`、`led-indicator` | 「把充电电流改为 1A」 |
| 2 | 进阶（必达） | "Type-C 5V 供电，3.3V/500mA 稳压，I2C 温湿度传感器（AHT20），2 个按键 + 状态灯 + I2C 排针，板框 ≤ 50×35mm" | `usb-c-input`、`ldo-3v3`、`i2c-sensor`、`tactile-key`、`led-indicator`、`header-breakout` | ①「把 LDO 换成 3.3V/1A Buck，Type-C 和板框别动」②「再加一路 5V 排针输出」 |
| 3 | 高阶（冲刺） | "12V 输入，STM32G030 最小系统（SWD+串口排针），2 路 N-MOS 低边驱动（带续流二极管），I2C 扩展口，按键 + LED，板框 ≤ 70×45mm" | `power-input-12v`、`mcu-min-system`、`mos-low-side-driver`、`header-breakout`、`tactile-key`、`led-indicator` | ①「其中一路驱动改成 5V 继电器」②「输入改为 24V」 |

说明：块内具体电路为模板固化，需经评审/实测确认；v1 均为 2 层板；4 层板为冲刺可选项。

### 8.2 每个用例的验收项（README 验收表格式）

- 一键 build 成功率；DRC 错误 == 0；`netlist-equivalent` 通过；全部校验 ruleId 通过；
- 导出物齐全（Gerber、BOM、PickAndPlace、STEP、原理图 PDF/PNG、报告）；
- 看板有对应的实时画面与时间线；
- 改版：变更单准确、约束保持（0 冲突绕过）、diff 正确、复验全通过；
- 记录失败项与原因（不隐藏）。

### 8.3 测试分层

- 单元：引擎纯函数 golden、校验器正反例、spec 一致性；
- 集成：`format validate` + headless 回读 + 完整 build/revise（桩/隔离副本，不耗用户 DeepSeek 额度）；
- bench：真实模型（含 DeepSeek）按需运行。

## 9. 仓库、许可与交付

### 9.1 许可与归属（已核实）

- `deepseek-ai/deepseek-harness`：**MIT License, Copyright (c) 2026 DeepSeek**，允许使用/修改/分发/再许可；义务为保留版权声明与许可声明；**不含商标授权**，不得暗示 DeepSeek 官方背书。
- 我们的仓库：MIT（根目录 `LICENSE`）；另放 `THIRD_PARTY_NOTICES.md` 附 DSH 的 MIT 原文与版权行，并附 `easyeda-cli` skill 的 Apache-2.0 声明（若参考其文档内容）；README 写明"基于 DeepSeek Harness (MIT)"并附链接。
- 仓库在赛事期间新建（2026-12-03 ~ 2027-02-12）、公开、原创；README 顶部与视频开头带 `#嘉立创EDA AI生态热身赛`。

### 9.2 提交节奏

- 每天至少 1 次真实 commit（功能、测试、文档、修复均可），周里程碑打 tag（如 `m1-bridge`、`m2-board-view`…）；最终版本打 `v1.0.0` 作为多模型跑分冻结版本。

### 9.3 演示视频脚本（约 3~5 分钟）

1. **场景**：一句话许愿（用例 2 或 3）+ 问题背景（上次 AI 自由画图的乱象）；
2. **操作**：启动 `wish-easyeda` → 输入许愿 → 看板实时展示原理图/PCB 生成过程 → 展示校验报告 → 导出 Gerber 在嘉立创下单预览（或展示导出物）；
3. **真实可验证结果**：打开工程逐项核对（DRC 0、网表、BOM 基础库、热过孔、旋转）；回放改版请求并展示 diff 与约束保持；
4. **边界**：诚实说明块库范围、2 层、网表兜底降级的质量差异、多模型兼容结果表。

### 9.4 GitHub 托管（用户首次使用）

- 本地已有 git 2.52 与全局 `user.name=LiHP`、`user.email=1415362335@qq.com`；无 `gh` CLI；Git for Windows 自带 Git Credential Manager（浏览器登录，不用记 token）。
- 推荐路径：**GitHub Desktop**（安装 → 登录 → Add Local Repository 选择本目录 → Publish repository，取消勾选 "Keep this code private" 即公开）；日常由助手在本地 commit，用户在 Desktop 点 `Push origin`。备选：git CLI + 浏览器登录（或 Personal Access Token 作密码）。
- 仓库名建议 `wish-easyeda`，描述与话题按 README 要求。

## 10. 范围边界（v1 明确不做）

- 不做通用任意电路完美出图；不做 4 层及以上自动叠层（冲刺项）；不做高速/阻抗控制/SPICE；不做结构外壳；不 fork DSH 内核；不做 EDA 以外能力；不做 EDA 外的通用工具注册。

## 11. 风险与应对

| 风险 | 应对 |
|---|---|
| DSH 技术预览，上游高频变动 | 锁 `engines.dsh`；只用文档化扩展点（bundle/tool/systemPrompt/slots/permission preset）；不 fork |
| 设计文件格式与编辑器版本绑定 | `format validate` 门禁 + `doctor` 检查版本区间 + 仅支持已验证版本；离线生成 + 读回验证 |
| 自动布线质量不稳定 | 关键线引擎手布 + 局部重排重试 + 修复策略表；失败透明报告 |
| 块库工作量 | 只从 3 个用例反推；每个块有模板+规则+测试；不追求大而全 |
| 时间（单人 6.5 周） | W1/W2 必须让用例 1 端到端跑通；用例 3 冲刺；每周里程碑可交付 |
| 非 DeepSeek 模型工具调用不稳定 | bench 如实记录；引擎不依赖模型特有行为 |
| 域锁定被误读为"阉割" | 默认配置项可关 + README 说明产品定位 |

## 12. 6.5 周计划（2026-12-29 ~ 2027-02-12）

| 周 | 日期 | 交付 |
|---|---|---|
| W1 | 12-29 ~ 01-04 | 仓库与许可骨架；`wish-easyeda-bundle` 最小可启动（profile + 启动器 + 域锁定骨架）；eda-bridge（探测/会话/invoke/回读/导出）；引擎 IR + 用例 1 块 + DOCHEAD 写出；命令行端到端用例 1：原理图 + PCB + DRC 0 |
| W2 | 01-05 ~ 01-11 | 看板 client slot（视口流、时间线、高亮、校验报告、制品）；校验器全套 + 修复循环；用例 1 完整导出 + 中文 README v0.1 + 首次录屏；tag m1/m2 |
| W3 | 01-12 ~ 01-18 | 增量改版（变更解析、影响分析、最小改动、diff、约束锁定）；用例 2 块 + 用例 2 端到端（含 2 轮改版） |
| W4 | 01-19 ~ 01-25 | 用例 3 冲刺；bench runner + 多模型接入（DeepSeek + 4 家模板与试跑）；`wish-easyeda doctor` 与安装说明 |
| W5 | 01-26 ~ 02-01 | 体验打磨（错误提示、看板细节）；演示视频；验收表；README 完整；里程碑 tag |
| W6 | 02-02 ~ 02-08 | 缓冲修 bug、冻版 `v1.0.0`、多模型最终跑分、视频重录 |
| 缓冲 | 02-09 ~ 02-12 | 提交截止 02-12（报名提交）；提交前检查仓库公开、话题标签、README 命令可复现 |

另：报名状态需确认（报名提交窗口 2026-12-03 ~ 2027-02-12）。每晚提交当日 commit；周末打 tag。

## 13. 下一步（写计划后进入实现）

1. 用户审阅本设计；
2. 调用 writing-plans 生成实现计划（按 W1 拆任务，先做仓库骨架与 bridge 最小闭环）；
3. 实现阶段按计划 TDD 推进。

# lceda-pro PCB 走线 / 坐标 / DRC 实测笔记

- 日期：2026-12-29
- 客户端：JLCEDA Pro `4.1.140.8cc86230`（headless offline）
- 复跑脚本：`scripts/probe-pcb-routing.mjs`（`coord` / `track` / `drc` / `netdiff` / `mini` / `route` 阶段）
- 所有试验均在 `%TEMP%` 临时拷贝工程上执行并清理，未直接打开 `fixtures/`，结束时 `session list` alive=0。
- 约定：`实测` = 本次 headless 运行输出；`推断` = 未直接验证。

## 1. 走线（LINE）/ 过孔（VIA）记录格式

### 1.1 编辑器 API 放置后 `save()` 落盘字段（实测）

`pcb_PrimitiveLine.create(net, layer, x1, y1, x2, y2, width?, lock?)`：

```
{"type":"LINE","id":"0910f505186cff65"}||{
  "partitionId":"","groupId":0,"netName":"N1","layerId":1,
  "startX":1970.3,"startY":2000,"endX":2029.7,"endY":2000,
  "width":10,"locked":false,"zIndex":-1
}|
```

`pcb_PrimitiveVia.create(net, x, y, holeDiameter, diameter, viaType?, ruleName?, expansion?, lock?)`：

```
{"type":"VIA","id":"9c333247657b8c7e"}||{
  "partitionId":"","groupId":0,"netName":"N1","ruleName":"",
  "centerX":3000,"centerY":2000,"holeDiameter":20,"viaDiameter":40,
  "viaType":"NORMAL","topSolderExpansion":null,"bottomSolderExpansion":null,
  "locked":false,"unusedInnerLayers":[],"propagationDelay":0
}|
```

补充（实测）：
- `LINE` 若不传 width，API 默认 10 mil；`layerId` 1=顶层、2=底层。
- `VIA` 保存时 `viaType` 为字符串 `"NORMAL"`；API `getState_ViaType()` 返回 `0`（NORMAL 的枚举值）。`ruleName` 保存为 `""`；`getState_DesignRuleBlindViaName()` 首次为 null、重新 getAll 后为 `""`。
- 记录流仍是 `{"type","ticket","id"}||payload|` 每行一条；手写模板（与 `serializeRecords` 一致）：

```
{"type":"LINE","ticket":N,"id":"<16hex>"}||{"partitionId":"","groupId":0,"netName":"<网名>","layerId":1,"startX":<x1>,"startY":<y1>,"endX":<x2>,"endY":<y2>,"width":10,"locked":false,"zIndex":-1}|
{"type":"VIA","ticket":N,"id":"<16hex>"}||{"partitionId":"","groupId":0,"netName":"<网名>","ruleName":"","centerX":<x>,"centerY":<y>,"holeDiameter":12,"viaDiameter":24,"viaType":"NORMAL","topSolderExpansion":null,"bottomSolderExpansion":null,"locked":false,"unusedInnerLayers":[],"propagationDelay":0}|
```

### 1.2 手写 LINE/VIA 重新 open 验证（实测）

- `mini` 阶段手写 1 条 `LINE`（`chg1_PROG` 从 U1.2 到 R1.1 焊盘）后 open：`pcb_PrimitiveLine.getAll()` 返回 1 条，坐标为手写值；DRC `No Connection` 从 13 降到 11，说明该网络两端连通。
- 手写 3 条 `LINE`（顶层-底层-顶层）+ 2 个 `VIA` 的跨层路径：`getAll` 返回 lines=3、vias=2，`No Connection` 13→11，连通成功。
- 完整 case1：手写 `81 LINE + 48 VIA` 全部加载（`lineCount=81, viaCount=48`），DRC `passed, totalCount=0`。

### 1.3 端点连通判定（实测）

- 走线端点落在焊盘铜皮内即可连通，不要求精确落在焊盘中心：R0603 焊盘中心 (3470.34,1500)、半宽约 15.9 mil，端点落在 (3455,1500)（距中心 15.34 mil，仍在铜皮内）时该网络 `No Connection` 仍消除；端点落在 (3440,1500)（距中心 30.34 mil，铜皮外）时不连通。
- 但为确定性生成，建议走线端点取焊盘中心或焊盘内的整数网格点；不要用 `getState_X/Y` 的舍入值凑巧命中（见 2.3）。

## 2. PCB 坐标模型

### 2.1 公式（实测）

- 单位：mil；坐标原点为板内坐标系原点，**y 轴向上**（API 与 DRC 位置一致，摆放 y 增大即向上）；角度单位度。
- 顶层元件旋转为**逆时针为正**（90° 把焊盘 +x 偏移转到 +y）。实测角度 0/90/180/270 与 2-pin R0603（焊盘 2 在封装内 `centerX=+29.66`，焊盘 1 在 `-29.66`）：

```
world.x = comp.x + dx*cos(a) - dy*sin(a)
world.y = comp.y + dx*sin(a) + dy*cos(a)
其中 dx = pad.centerX, dy = pad.centerY（封装内坐标），a = comp.angle（度）
```

实测值（RES-0603，`centerX=±29.66, centerY=0`）：

| comp (x,y) | angle | layer | API 读出焊盘（pad2 / pad1） | 公式期望 |
|---|---|---|---|---|
| (2000,2000) | 0 | 1 | (2029.7,2000) / (1970.3,2000) | (2029.66,2000) / (1970.34,2000) |
| (4000,2000) | 90 | 1 | (4000,2029.7) / (4000,1970.3) | (4000,2029.66) / (4000,1970.34) |
| (6000,2000) | 180 | 1 | (5970.3,2000) / (6029.7,2000) | (5970.34,2000) / (6029.66,2000) |
| (8000,2000) | 270 | 1 | (8000,1970.3) / (8000,2029.7) | (8000,1970.34) / (8000,2029.66) |
| (2000,4000) | 0 | 2 | (2029.7,4000) / (1970.3,4000) | 同顶层偏移，`getState_Layer=2` |
| (4000,4000) | 90 | 2 | (4000,4029.7) / (4000,3970.3) | 同顶层偏移，`getState_Layer=2` |

> 备注：270° 实测 pad2=(8000,1970.3)、pad1=(8000,2029.7)（原始输出见 `probe-coord.json`）。

更多数值校验（case1 的 2 位小数精确位置，来自 `pcb_Drc.checkDetailed()` 违规 `position`，不是 API 舍入值）：
- CAP-0805 C1 放在 (3700,700) angle=0，焊盘 1/2 中心：`(3660.63,700)`、`(3739.37,700)`（±39.37 mil）。
- CAP-0603 C3 放在 (3400,2200)：`(3372.44,2200)`、`(3427.56,2200)`（±27.56 mil）。
- USB-C-16P J1 放在 (600,500)：A5(-49.21,97.8)→`(550.79,597.8)`；B9(-88.58,97.8)→`(511.42,597.8)`。

### 2.2 焊盘尺寸 / 间距读取（实测）

- 从内嵌 FOOTPRINT 文档的 `PAD` 记录读取：`num`（焊盘号）、`centerX/centerY`（封装坐标）、`defaultPad.width/height`（焊盘尺寸）、`hole`（孔，SMD 为 null）、`layerId`（1 顶层 / 2 底层 / 12 多层）、`relativeAngle`、`padOffsetX/Y`。
- `COMPONENT.getState_Pads()` 只给出 `[{primitiveId, net, padNumber}]`；`getAllPins()` 给焊盘对象（`getState_PadNumber/X/Y/Net/Layer`，同步取值）。
- 示例尺寸/间距：
  - RES-0603：pads `±29.66`，`31.751 x 34.016`（`relativeAngle:90`）
  - CAP-0805：`±39.37`，`55.512 x 53.15`
  - CAP-0603：`±27.56`，`31.496 x 35.433`
  - USB-C-16P：16 个信号焊盘 y=97.8、x=-131.89..131.89，`11.811 x 51.181`；4 个机械脚 `num:"0"`（`layerId:12`，椭圆/槽孔）在 `(±170.28, -97.799/67.551)`；另有 2 个多层 `FILL` 铜圆 `CIRCLE` 半径 14.764 位于 `(±114.17, 47.861)`（封装坐标），需一并当作障碍物。
  - TP4056：ESOP-8 9 脚，1..4 在 y=-114.5（x=-75/-25/25/75），5..8 在 y=+114.5，9 为中央焊盘 (0,0) `129.921 x 94.488`。
  - TLC555：SOIC-8，1..4 在 y=-109.15，8..5 在 y=+109.15。
  - JST-PH-2P：1/2 在 (±39.4, 115.2)，3/4 机械脚在 (±131.9, -115.2)。
  - LED-0805：±43.3，`39.4 x 49.2`。

### 2.3 坐标舍入坑（实测）

- API `getState_X/Y` / 焊盘坐标返回 **1 位小数**：1970.34→1970.3，2029.66→2029.7（实测 pad 坐标 1970.3/2029.7）。
- DRC 内部使用 **原始 2 位小数**：C1 焊盘位置为 3660.63 / 3739.37。
- 生成器写 LINE 端点时应用原始 `comp + pad.center`（或网格化的铜皮内点），不要用 API 返回的 1 位舍入值作为唯一依据。

### 2.4 层号与过孔语义（实测）

- 封装 `LAYER` 记录枚举（封装库内）：1 `TOP`、2 `BOTTOM`、3 `TOP_SILK`、4 `BOT_SILK`、5 `TOP_SOLDER_MASK`、6 `BOT_SOLDER_MASK`、7 `TOP_PASTE_MASK`、8 `BOT_PASTE_MASK`、11 `OUTLINE`、12 `MULTI`、13 `DOCUMENT`、14 `MECHANICAL`，15+ 为内层 `SIGNAL`。
- `LINE.layerId`：1 顶层、2 底层。
- `VIA`（`viaType:"NORMAL"`）为通孔，连接顶层与底层；顶层走线在过孔坐标结束 + 底层走线在同坐标开始（同 netName），即通过该过孔电气连通（实测跨层路径连通成功）。盲埋孔（`viaType`/`ruleName` 非 NORMAL）未验证。
- 底层元件（COMPONENT `layerId:2`）焊盘世界坐标仍用同一公式（RES-0603 angle 0/90 实测一致，焊盘 `getState_Layer=2`）；非对称封装在底层的镜像行为未验证。

## 3. PCB DRC 归零条件与规则

### 3.1 case1 生成 PCB 基线（实测）

- 手写 PCB：内嵌 8 个器件的 SYMBOL/DEVICE/FOOTPRINT 文档块 + `COMPONENT/ATTR(Designator,Value,Device,Footprint)/PAD_NET`，16 个器件、51 个带网焊盘、11 个网，与原理图同工程。
- 网表对比（`sch_Netlist.getNetlist('JLCEDA')` vs `pcb_Net.getNetlist('JLCEDA')`）：16 个器件齐全；`Device/Footprint/Value` 与每个引脚 `pinInfoMap` 网络全部一致；仅 `Name` 属性不同（原理图 `={Value}`/`={Manufacturer Part}` vs PCB 解析后的值），DRC 不报 Netlist Error。
- `pcb_Drc.checkDetailed()` 基线：`{state:"failed", totalCount:49, violations:[49 × {ruleName:"Common", errorType:"No Connection", obj1Type:"SMD Pad"}]}`；无 Safe Spacing / Track / Via / Netlist Error。
- 49 vs 51：J1.A1(GND) 与 J1.A4(VBUS) 未出现在 No Connection 列表（同网重叠/相邻焊盘被算作已互连类行为）；未深究，验收应直接断言 `totalCount === 0` 而不是套用焊盘数公式。
- 机械固定脚（USB-C 4 个 `num:"0"`、JST 3/4）、无 PAD_NET 焊盘：不产生 No Connection（实测）；但它们仍是铜障碍物，走线/过孔靠近会触发 Safe Spacing。
- 浮空走线：带网名但未连到任何焊盘的独立 LINE 会追加 `Common/No Connection`（`obj1Type:"Track"`）；无网名 LINE 不产生 No Connection（但仍受宽度/间距检查）。

### 3.2 归零最小条件（实测）

- **不需要覆铜**：完整 case1 用纯 `LINE + VIA` 把 11 个网络（含 18 焊盘的 GND）全部连通后，`pcb_Drc.checkDetailed()` = `{state:"passed", totalCount:0}`（81 条 LINE、48 个 VIA）；未添加 GND 覆铜/POUR/POURED，无需 `rebuildAllCopperRegions`。
- 必须条件：
  1. 每个网的所有带网焊盘被铜（走线/过孔）连成同一连通分量；端点落在焊盘铜皮内即可（实测见 1.3）。
  2. 走线/过孔之间及与其它网络焊盘/铜图形满足 Safe Spacing，且线宽/孔径在规则范围内；无其他规则违规。
  3. PCB 网表与原理图一致（PAD_NET 网名与原理图网名一致，器件 Designator/Footprint/Device/Value 对应），无 Netlist Error。
- 同层走线交叉不同网络：触发 `safeClearance/Safe Spacing`（实测 VBUS/GND 顶层十字交叉 1 条违规）；异层十字交叉（顶层 vs 底层，无过孔）无违规（实测 0 条）；因此双面板交叉需在过孔处换层。
- 过孔换层：顶层走线在过孔处结束、底层走线从同点开始即可连通（实测；通过过孔切换层是过孔的基本语义，立创 DRC 不另报未连通）。

### 3.3 违规类型与阈值（实测 + 规则配置默认值）

实测见过的 `ruleName/errorType`：
- `Common/No Connection`：未连通的带网焊盘/带网轨道。
- `safeClearance/Safe Spacing`：不同网铜间距不足（Track-Pad、Track-Track、Via-Pad、Hole-Pad 等；同层或跨层过孔与焊盘按层组合报）。实测：线宽 10 mil 两线中心距 16 mil（边距 6.0 mil）通过；中心距 15.8 mil（边距 5.8 mil）违规。
- `trackWidth/Track Error`：线宽超限。实测：5 mil 通过；4.9 mil 违规。
- `viaSize/Via Size`：过孔外径或孔径超限。实测：孔径 11.75/11.8/11.9/12 mil 且外径 24 通过，孔径 11.0/11.5/11.7 违规；外径 19.7 通过、19.6 违规（孔径 12 时）。
- 未构造出 Netlist Error；按 3.1 一致网表实测为 0。

`pcb_Drc.getCurrentRuleConfiguration()` 默认值（实测）：
- Spacing / Safe Spacing：Track、SMD Pad、TH Pad、Via 等相互间 `0.1524 mm`（6 mil）；与 Copper/Plane Zone `0.254 mm`；Slot Region `0.29972 mm`。
- Physics / Track / `trackWidth`：min `0.127 mm`（5 mil），default `0.254 mm`（10 mil），max `2.54 mm`。
- Physics / Via Size / `viaSize`：外径 min `0.499999 mm`（19.685 mil），default `0.610001 mm`（24.016 mil），max `10 mm`；内径（孔径）min `0.3 mm`（11.811 mil），default `0.305 mm`（12.008 mil），max `6 mm`。
- 其它：Solder mask expansion pad `0.0508 mm`；paste mask `0`（前次探测摘要记录；未影响本次走线验证）。
- 生成器推荐参数：线宽 10 mil，过孔 `holeDiameter:12, viaDiameter:24`（落在默认范围内，且比 20/40 更易在焊盘间放孔），安全间距按 ≥6 mil（生成时留 12.5 mil 轨道中心到障碍铜边余量更稳）。

## 4. 完整 case1 路由实测

`node scripts/probe-pcb-routing.mjs route`（10 mil 网格，2 层，4 邻域 Dijkstra）：
- 组件布局（mil，angle=0）：J1(600,500)、R1(1500,400)、R2(1500,700)、U1(2700,500)、R3(3700,400)、C1(3700,700)、C2(4300,450)、J2(600,2600)、U2(2400,2600)、R4(1500,2400)、R5(1500,2900)、C3(3400,2200)、C4(3400,2700)、C5(4000,2450)、R6(4700,2450)、D1(5000,1400)；板框 6000×4000。
- 障碍物：所有 PAD 铜皮（含机械脚）、封装内铜 FILL 圆（USB-C 定位圆）按不同网屏蔽；走线宽 10 mil、过孔 24/12 mil；顶层优先竖走、底层优先横走，过孔代价 8 格；禁止在焊盘内放孔。
- 结果：`router: {"tracks":81,"vias":48,"failures":[]}`；打开后 `lineCount=81, viaCount=48`；`drc: {"state":"passed","total":0,"by":{}}`。
- 说明（推断/边界）：这是为验证 DRC 归零的几何连通方案，未做走线优化、丝印/装配避让、生产 DFM/线距最紧优化；但已证明“手写 epcb2 LINE/VIA + 内嵌库文档 + 匹配 PAD_NET”可独立生成 DRC 全绿 PCB。

## 5. 对 M1b6 PCB 生成器的建议

1. **生成方式**：沿用 `writeProject` 写 `.eprj3` 目录，内嵌 `lib-docs.json` 固定的 8 个库文档块与固定 UUID；PCB 记录用 `serializeRecords` 手写 `LINE/VIA`，无需编辑器 API。`emitCase1Pcb` 原型已证明 `COMPONENT/ATTR/PAD_NET/BOARD/LAYER` 结构可被读取且无 Netlist Error。
2. **布局**：M1b6 先保持全部顶层（layerId=1）、angle=0；按 4 列/自定义坐标布局，件间留 ≥100 mil 以上；注意 USB-C 定位铜圆 `(±114.17,47.861) r=14.764` 与外壳槽孔、JST 机械脚也是铜障碍。
3. **走线/过孔模板**：见 1.1；`netName` 使用 `design.nets` 的网名（与 `PAD_NET.padNet` 完全一致）；`layerId` 1/2；线宽 10；过孔 `viaDiameter:24, holeDiameter:12, viaType:"NORMAL"`。端点用 `comp + pad.center` 精确值或 10 mil 网格化后落在焊盘内的点。
4. **DRC 校验**：打开后必须 `pcb_Drc.checkDetailed()` 断言 `state === "passed" && totalCount === 0`；同时断言 `getAll` 的 LINE/VIA 数量与生成记录相同，防止记录被静默丢弃。`format validate` 通过不能替代 DRC。
5. **连通性实现**：可用最小网格迷宫布线（10 mil 网格、双层、过孔换层），障碍物包括所有焊盘/机械焊盘/铜 FILL 圆、已有不同网走线与过孔（按 6 mil 间距+余量外扩）；顶层竖走/底层横走可显著减少同层交叉；纯走线连通即可满足 DRC，无需覆铜。
6. **不要依赖 `pcb_Net.getNetlist` 的 `Name` 属性对比**：该字段在两端的派生值不同但 DRC 无 Netlist Error；对比应看 Device/Footprint/Value 与 pinInfoMap。

## 6. 未决问题

1. 基线 51 个带网焊盘只报 49 条 No Connection（J1.A1、J1.A4 未报）的 DRC 内部判定未细究；验收用 `totalCount===0`。
2. `viaSize` 孔径实测边界（11.75 通过、11.7 违规）与配置最小值 0.3mm（11.811mil）存在约 0.06 mil 容差/舍入，未见文档说明；建议生成参数留余量（12/24）。
3. 盲埋孔/`ruleName` 非空过孔、底层非对称封装镜像、板边距/丝印/阻焊规则、Netlist Error 的具体触发条件未逐一探测；本次 case1 未触发这些规则。
4. 布线器只验证电气连通与 DRC 零违规，未做 45° 走线、线宽/间距余量优化、丝印避让或可制造性审查；M1b6 可先按正交网格+10/24/12 参数交付，再迭代。

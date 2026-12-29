# 最小 `.eprj3` 工程样例

本目录是一个可被 `lceda-pro`（JLCEDA Pro 4.1.140.8cc86230）离线打开的完整最小工程，
覆盖「工程索引 + 原理图 + PCB + 内嵌库文档（SYMBOL/FOOTPRINT/DEVICE）+ 覆铜边框」。

## 结构

```text
project-minimal/
├── project-minimal.eprj3              # 工程索引 JSON（profile 指向 board/schematic/sheet/pcb）
├── sch/Schematic1/
│   ├── P1.esch2                       # 原理图页：内嵌 SYMBOL×2 / FOOTPRINT×2 / DEVICE×2 + SCH_PAGE（R1 手写、C1 编辑器放置）
│   ├── Schematic1.ecfg                # 原理图配置（DOCHEAD SCH + META）
│   └── Schematic1.evar                # 变体文档（VARIANT）
└── pcb/
    └── PCB1.epcb2                     # PCB：内嵌 SYMBOL/FOOTPRINT/DEVICE + PCB（板框、层、R1/C1、ATTR、PAD_NET、POUR）
```

- `P1.esch2` 中 `R1` 为手写 `COMPONENT`（`partId=pid0000000000001` 指向内嵌 SYMBOL 的 `PART`），
  `DeviceName/SymbolName/FootprintName` 均为逐键 JSON 字符串；`C1` 为通过编辑器 API 从系统库放置。
- `PCB1.epcb2` 中 `R1` 的 `ATTR Device/Footprint` 指向文件内嵌的 `DEVICE`/`FOOTPRINT` 文档；
  FOOTPRINT 文档来自编辑器复制的系统库副本（手写 FOOTPRINT 文档会被编辑器静默丢弃，见调研笔记）。
- `POUR`（GND，顶层，矩形 100..1900 × 100..900）只有边框；保存后编辑器写出空 `POURED`（`pourFill:[]`）。

## 验证命令与结果（2026-12-29，离线 headless）

```bash
lceda-pro format validate --file fixtures/project-lib/project-minimal/sch/Schematic1/P1.esch2
# ok=true summary {"error":0,"warning":0,"info":1,"byCode":{"REF_UNVERIFIABLE":1}}
# info 为 META.schematic 指向工程内 ecfg 文档，单文件校验无法解析，属预期。

lceda-pro format validate --file fixtures/project-lib/project-minimal/pcb/PCB1.epcb2
# ok=true summary {"error":0,"warning":0,"info":1,"byCode":{"REF_UNVERIFIABLE":1}}
# info 为 META.board 指向工程索引 board，同上。
```

打开回读（先复制到临时目录再打开，编辑器会重写文件）：

```bash
cp -r fixtures/project-lib/project-minimal $TEMP/verify
SID=$(lceda-pro open --headless --path "$TEMP/verify/project-minimal.eprj3" --mode offline | jq -r .value.sessionId)
lceda-pro invoke --session "$SID" --code-file scripts/probe-readback.js --timeout 90000
lceda-pro session close --session "$SID"
```

实测返回摘要（原始输出字段）：

| 检查项 | 结果 |
| --- | --- |
| 原理图页 | `[{name:"P1", uuid:"ea6d0c40a1576515", parent:"e29c1d7709c34a2e"}]` |
| `waitForAllDocsConsistent(5000)` | `{ok:true, timeout:false}` |
| `sch_Netlist.getNetlist("JLCEDA")` | 器件 `R1`(Value 1k, 网络 `VCC`,`GND`)、`C1`(1nF, 网络 `""`,`""`) |
| `sch_Netlist.getNetlist("Protel2")` | `PROTEL NETLIST 2.0\r\n[` 文本，长 1139 字符 |
| `sch_Drc.check(true,false,true)` | 3 条 warn：`SHOWDANDLING`×2、`CHECKFLOATPIN`(C1 引脚 1/2) |
| `sch_ManufactureData.getBomFile("bom","csv")` | `File`，362 字节，头部 `FF FE`（UTF-16LE），制表符分隔 |
| `getCurrentRenderedAreaImage(tab)`（原理图） | `Blob` `image/png`，33726 字节 |
| `pcb_PrimitiveComponent.getAll()` | 元件位号 `["R1","C1"]` |
| `pcb_PrimitivePour.getAll()` | 3 个覆铜边框 |
| `pcb_PrimitivePour.rebuildAllCopperRegions()` | `[]`（离线无头最小工程未产出填充） |
| `pcb_PrimitivePoured.getAll()` | 0 |
| `pcb_Drc.checkDetailed()` | `{state:"failed", totalCount:4}`（`No Connection`×3、`Netlist Error`） |
| `pcb_ManufactureData.getBomFile("bom","csv")` | `File`，320 字节 |
| `getCurrentRenderedAreaImage(tab)`（PCB） | `Blob` `image/png`，63152 字节 |

## 备注

- 该样例由编辑器打开后会追加/重写记录（ticket 递增、补 `Unique ID`、坐标 y 取反、写 `POURED` 空填充等），
  如需保持原始字节请勿直接在样例目录内打开。
- 重建覆铜、自动布线未在此离线无头样例中跑通，详见 `docs/notes/lceda-pro-project-lib-probe.md`。

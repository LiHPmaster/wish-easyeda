# lceda-pro 工程容器 / 库文档 / 工程内 API 实测

- 日期：2026-12-29
- 客户端：JLCEDA Pro `4.1.140.8cc86230`（`/d/lceda/lceda-pro/lceda-pro`）
- 范围：在临时目录（`%TEMP%/wish-lib-probe-1`）构造最小 `.eprj3` 工程并用 `--headless --mode offline`
  打开，实测工程索引、内嵌库文档关联、网表/DRC/BOM/截图/覆铜/自动布线 API。
- 样例：`fixtures/project-lib/project-minimal/`（已通过 `format validate` 并被编辑器打开回读）。
- 前置笔记：`docs/notes/lceda-pro-format-probe.md`（记录流格式、图元字段、validate 行为）。

## 1. 结论速览

1. `.eprj3` 是**文件夹工程**：`<Name>/<Name>.eprj3` 是 JSON 索引，配 `sch/<Schematic>/`（页、`.ecfg`、`.evar`）
   与 `pcb/<Pcb>.epcb2`。CLI 没有「新建工程」命令，引擎需自己写出这套目录；`lceda-pro open --headless --path <工程>/<Name>.eprj3 --mode offline`
   可直接打开并双向同步（磁盘改动自动重载，编辑器保存自动落盘重写）。
2. SYMBOL / FOOTPRINT / DEVICE **内嵌在引用它的 `.esch2` / `.epcb2` 同一文件里**（多 DOCHEAD 文档块），
   不是独立文件；COMPONENT 的 `partId` 指向同文件 SYMBOL 的 `PART`，`ATTR Device/Symbol/Footprint`
   与 `DEVICE.attributes.Symbol/Footprint` 指向同文件对应文档的 uuid。来自系统库的副本 `META.source = "<条目uuid>|<系统库uuid>"`，
   工程自建为 `""`。
3. 编辑器按名称/料号从系统库取器件有现成 API：`lib_Device.searchByProperties({supplierId:'C1523'},...)` /
   `lib_Device.getByLcscIds('C1523', sysLibUuid)` → `sch_PrimitiveComponent.create(dev, x, y, ...)` /
   `pcb_PrimitiveComponent.create({libraryUuid, uuid}, layer, x, y)`；编辑器会复制库文档并内嵌到当前文件。
4. 工程内 API 实跑通过：网表（JLCEDA JSON / Protel2 文本）、SCH/PCB DRC、SCH/PCB BOM（UTF-16LE）、
   当前画布截图（PNG Blob → 落盘）、保存（`pcb_Document.save`）。`SYS_FileSystem.saveFileToFileSystem` 是无弹窗写盘，
   `saveFile` 会弹保存框（CLI 不可交互，别用）。
5. **覆铜**：只写 `POUR` 边框时，打开工程**不会**自动重算也不会补 `POURED`；保存时编辑器为每个 `POUR`
   写出 `POURED` 且 `pourFill:[]`（空）。存在显式触发 API `pcb_PrimitivePour.rebuildAllCopperRegions()` /
   `rebuildCopperRegionsByLayer(layer)`，但在最小离线工程里返回 `[]`、不产出填充（原因待查）。
6. **自动布线**：`pcb_Document.startAutoRouting(props?)` 在无头离线最小工程里启动即失败
   （`Error: 自动布线作业启动失败（引擎拒绝或画布未就绪，详见 PCB 画布控制台）`），状态机未跑通，待实测。
7. 手写 FOOTPRINT 文档若字段不合编辑器口味（`LAYER.layerType` 写成数字、`PAD.defaultPad.padType` 而非
   `shape`）会被**静默丢弃**并连带 PCB `COMPONENT` 一起不加载，而 `format validate` 仍报 `ok:true`；
   推荐直接复用系统库复制出的 FOOTPRINT/DEVICE/SYMBOL 文档块，或始终做打开回读校验。

## 2. 问题 1：`.eprj3` 工程容器与打开回读

### 2.1 目录与索引

官方示例（GitHub `easyeda/easyeda-eprj3-format` 的 `example/eprj3-example`）与实测一致的布局：

```text
<Name>/
├── <Name>.eprj3                          # JSON 索引（必须与目录同名）
├── sch/<SchematicName>/
│   ├── <Sheet>.esch2                     # 每个图页一个源文件，可内嵌 SYMBOL/FOOTPRINT/DEVICE
│   ├── <SchematicName>.ecfg              # DOCHEAD SCH（uuid=原理图 uuid）+ META{title,source,board,zIndex:null}
│   └── <SchematicName>.evar              # VARIANT 文档（可省略不写，实测编辑器可打开）
├── pcb/<PcbName>.epcb2                   # PCB 文档（可内嵌库文档）
└── panel/<PanelName>.epan2               # 可选
```

索引关键字段（实测可用，与官方示例字段一致）：

```json
{
  "name": "Proj", "format": "folder", "content": "", "archive": false, "thumb": "",
  "ticket": 1, "g_ticket": 1, "boards": [], "pcb_count": 0, "default_sheet": "",
  "owner_uuid": "...", "creator_uuid": "...", "modifier_uuid": "...",
  "created_at": "2026-08-28 14:52:43", "updated_at": "2026-08-28 14:52:43",
  "profile": {
    "boards":     { "<boardUuid>": { "uuid": "...", "title": "Board1", "zIndex": 1 } },
    "schematics": { "<schUuid>": { "uuid": "...", "name": "Schematic1", "board": "<boardUuid>", "source": "", "version": "<ms字符串>", "updateTime": 1798515853190 } },
    "sheets":     { "<sheetUuid>": { "uuid": "...", "title": "P1", "schematic_uuid": "<schUuid>", "zIndex": 1, "source": "", "version": "...", "updateTime": 1798515853190 } },
    "pcbs":       { "<pcbUuid>": { "uuid": "...", "title": "PCB1", "board": "<boardUuid>", "parent_uuid": "", "source": "", "version": "...", "updateTime": 1798515880015 } },
    "panels": {}, "blockSymbols": {}, "owner": { "uuid": "..." }, "simSchematics": {}, "simulations": {}
  },
  "config": { "defaultSheet": "", "settings": {} }
}
```

uuid 对应关系（实测）：
- `sheets.<sheetUuid>` 的 uuid = `P1.esch2` 中 `DOCHEAD.docType=SCH_PAGE` 的 `uuid`；`P1.esch2` 的
  `META.schematic` 则指向 `schematics.<schUuid>` 的 uuid。
- `schematics.<schUuid>` 的 uuid = `<Schematic>.ecfg` 中 `DOCHEAD.docType=SCH` 的 `uuid`。
- `pcbs.<pcbUuid>` 的 uuid = `PCB1.epcb2` 中 `DOCHEAD.docType=PCB` 的 `uuid`。
- `boards.<boardUuid>` 被 `<Schematic>.ecfg` 的 `META.board` 与 PCB `META.board` 引用。

### 2.2 打开与回读

命令与返回：

```bash
lceda-pro open --headless --path $TEMP/wish-lib-probe-1/Proj/Proj.eprj3 --mode offline
# {"ok":true,"value":{"sessionId":"f08c8d97-...","path":".../Proj.eprj3","headless":true,"mode":"OFFLINE"},"durationMs":692}
```

`invoke` 内（等待约 1.5–2.5s 再查，过早 `getAllPcbsInfo()` 可能 `undefined`/空）：

```js
const pages = await eda.dmt_Schematic.getAllSchematicPagesInfo();
// [{titleBlockData:{},showTitleBlock:true,itemType:"Schematic Page",uuid:"ea6d0c40a1576515",name:"P1",parentSchematicUuid:"e29c1d7709c34a2e"}]
const pcbs = await eda.dmt_Pcb.getAllPcbsInfo();
// [{itemType:"PCB",uuid:"31fcc6617aca97ff",name:"PCB1",parentProjectUuid:"b20d74c4...64hex",parentBoardName:"Board1"}]
const tab = await eda.dmt_EditorControl.openDocument(pages[0].uuid);
// tabId 形如 "ea6d0c40a1576515@b20d74c4...64hex"（docUuid@project64hex）
await eda.dmt_EditorControl.activateDocument(tab);
await eda.dmt_EditorControl.waitForDocumentReady(tab, 15000); // true
```

- 当前工程 uuid 为 64 位 hex（`getCurrentProjectInfo()` 可见 `Board/Schematic/Page` 结构、`friendlyName`），
  与磁盘文件里的 16 位 uuid 不同；`tabId` 后缀即该 64 位 hex。
- `waitForReady(5000)` 返回 `false`，实际文档就绪以 `waitForDocumentReady(tab, ...)` 为准。
- 帮助说明 `--mode online` + 工程路径会降级为 `HALF_OFFLINE`；实测 `--mode online` 打开最小工程后
  `getAllPcbsInfo()` 为空（未加载），**统一用 `--mode offline`**。
- 编辑器会重写源文件：坐标 y 取反（手写 `y:200` → `y:-200`，并给每条记录加 `yAxisDirection:"up"`）、
  重排 ticket、给手写 `COMPONENT` 补 `ATTR(key:"Unique ID")`、把文档头改成当前客户端/版本、
  保存时追加 `PRIMITIVE`/`POURED` 等派生记录。**不要断言源文件字节不变**。

## 3. 问题 2：库文档引用与内嵌关系

### 3.1 结论与最小结构

- 同一源文件可内嵌多个文档块（`DOCHEAD SYMBOL/FOOTPRINT/DEVICE` → `SCH_PAGE`/`PCB`）。
  `format validate` 对引用会校验同文件：PCB1 缺少 DEVICE 块时报
  `REF_DANGLING: ATTR.value 引用的 DEVICE 库文档 "d40a1c0aef689150" 不在该文件里`，补上后通过。
- 引用链：
  - `SCH_PAGE.COMPONENT.partId` → 同文件 SYMBOL 文档的 `PART.id`（如 `pid0000000000001`）。
  - `SCH_PAGE.COMPONENT.attrs`：`DeviceName / Devices / SymbolName / Symbols / FootprintName / Footprints`
    全部是**逐键 JSON 字符串**（如 `DeviceName:"{\"uuid\":\"d40a...\",\"name\":\"RES-1K\",\"source\":\"\"}"`）。
  - 图页 `ATTR key:"Device"/"Symbol"/"Footprint"` 的值 = 对应库文档的 `DOCHEAD.uuid`。
  - `DEVICE.META.attributes` 中 `Symbol`、`Footprint` = 对应 SYMBOL/FOOTPRINT 文档 uuid；
    编辑器复制的副本还带 `SymbolName` / `FootprintName`（JSON 字符串，含 name/uuid/source）及全部供应商属性。
  - 系统库副本 `source` = `"<条目uuid>|<系统库uuid>"`（系统库 uuid `0819f05c4eef4c71ace90d822a990e87`）；
    工程内自建 `source:""`。
- SYMBOL 最小结构：`DOCHEAD(SYMBOL)` + `META{title,description,tags,docType:2,source}` + `CANVAS{originX,originY}` +
  `PART{id,BBOX,title}` + `RECT` 外框 + `PIN`（含 `partId/x/y/length/rotation/pinShape`）+ 每个 PIN 的
  `ATTR(Pin Name/Pin Number/Pin Type)` + 符号级 `ATTR(Name/Designator)`。
- DEVICE 最小结构：`DOCHEAD(DEVICE)` + `META{title,source,tags,images,attributes{Symbol,Footprint,Designator,Value,...,SymbolName,FootprintName}}`。
- FOOTPRINT 结构：`DOCHEAD(FOOTPRINT)` + `META` + `LAYER`（`layerType` 必须为字符串枚举 `"TOP"` 等！）+
  `ACTIVE_LAYER` + `CANVAS{unit:"mm",...}` + `PAD`（封装内 `defaultPad` 用 `{shape:"RECT",width,height,radius}`，
  `layerId:12`、`padType:"SMD"`）+ `FILL/POLY/ATTR(Footprint/Designator)` 等。
- 手写 FOOTPRINT 踩坑（实测）：自写 FOOTPRINT 文档（`layerType:1` 数字、`defaultPad.padType:"RECT"`、
  `padType:"NORMAL"`、layerId 1）能通过 `format validate`，但编辑器打开 PCB 后
  `pcb_PrimitiveComponent.getAll()` 只返回编辑器放置的 C1，手写 R1 被静默丢弃；
  把 R1 的 `Device/Footprint/DeviceName` 改指向编辑器从系统库复制的 FOOTPRINT/DEVICE 文档后，
  R1 立即出现（`comps:2, designators:["R1","C1"]`）。**引擎应复用系统库复制出的 FOOTPRINT/DEVICE/SYMBOL 文档块**
  （或直接经库 API 让编辑器创建），不要把自造库文档当已验证。

### 3.2 库检索与创建 API（实跑）

`lceda-pro doc api --class-name ...` 相关类：
- `LIB_Device`: `search` / `batchSearchDevices` / `searchByProperties` / `getByLcscIds` / `get` / `create` / `copy`
- `LIB_LibrariesList`: `getSystemLibraryUuid` / `getLibrariesReadyState`
- `SCH_PrimitiveComponent`: `create` / `delete` / `modify` / `getAll` / `createNetFlag` / `createNetPort`
- `SCH_SourcePrimitiveComponent`: `add` / `update` / `updateAttribute` / `replace` / `remove` / `addNetFlag`
- `PCB_PrimitiveComponent`: `create` / `modify` / `getAll` / `getAllPinsByPrimitiveId` / `placeComponentWithMouse`

离线 headless 实跑（`--mode offline`，系统库可用）：

```js
await eda.lib_LibrariesList.getLibrariesReadyState();      // "ready"
await eda.lib_LibrariesList.getSystemLibraryUuid();        // "0819f05c4eef4c71ace90d822a990e87"
await eda.lib_LibrariesList.getAllLibrariesList();         // []（离线）
await eda.lib_Device.searchByProperties({ supplierId: 'C1523' }, undefined, undefined, undefined, 5, 1);
// [{ uuid:"a6891bcc3aea4fbaa00989f6aebb15ca", name:"0402B102K500NT", symbolName:"...", symbolUuid:"b1ff2babae254708b1720c9728a80208",
//    footprintName:"...", footprintUuid:"14a08379d3874582bdd84020bde81eba", ... }]
await eda.lib_Device.getByLcscIds('C1523', sysLibUuid);
// { uuid:"a6891bcc3aea4fbaa00989f6aebb15ca", name:"0402B102K500NT", symbolUuid, footprintUuid, symbol, footprint, model3D... }
await eda.sch_PrimitiveComponent.create(dev, 1200, 800, undefined, 0, false, true, true);
// -> { id:"c89029c629fef444", designator:"C?", x:1200, y:800 }
// 之后 getNetlist("JLCEDA") 里出现 C2（值 1nF，Device 复用工程内已内嵌的 DEVICE 副本 uuid）
```

编辑器放置时会把系统库文档复制进当前文件（`SYMBOL`/`FOOTPRINT`/`DEVICE` 各一份新 uuid，`source` 指向
原条目|系统库），PCB 侧同理：`pcb_PrimitiveComponent.create({libraryUuid: sysLibUuid, uuid: dev.uuid}, 1, 5000, 5000)`
写入 `COMPONENT + ATTR(Footprint/Designator/Device) + PAD_NET` 并内嵌副本。

## 4. 问题 3：工程内 API 实跑结果

在 `fixtures/project-lib/project-minimal` 的临时副本上（`open --headless --mode offline`）实测：

| API | 返回 / 行为 |
| --- | --- |
| `sch_Document.waitForAllDocsConsistent(5000)` | `{ok:true,timeout:false,startTime,endTime}` |
| `sch_Netlist.getNetlist("JLCEDA")` | JSON 字符串：`version:"2.0.0"`, `components["gge1"].props{Designator:"R1",Value:"1k",Device:"d40a...",Symbol:"cb60...",Footprint:"5b9c...",DeviceName:"RES-1K",...}`, `pinInfoMap{"1":{net:"VCC"},"2":{net:"GND"}}`；`C1` 引脚 net 为 `""` |
| `sch_Netlist.getNetlist("Protel2")` | `PROTEL NETLIST 2.0\r\n[\r\nDESIGNATOR\r\nR1...` 文本（1139 字符） |
| `sch_Drc.check(true,false,true)` | 数组：`SHOWDANDLING`×2（warn，悬空网络名）、`CHECKFLOATPIN`（warn，C1 两脚） |
| `sch_Drc.check(true,false,false)` | `false` |
| `sch_ManufactureData.getBomFile("bom","csv")` | `File`（`constructor.name="File"`，size 362）；字节头 `FF FE`，UTF-16LE 制表符表头 `No.\tQuantity\tComment\tDesignator\tFootprint\tValue\t...` |
| `pcb_ManufactureData.getBomFile("bom","csv")` | `File`，size 320，同样 UTF-16LE |
| `dmt_EditorControl.getCurrentRenderedAreaImage(tab)` | `Blob`，`type:"image/png"`，原理图 33726 字节（落盘 PNG 924×732 RGBA）、PCB 63152 字节（924×762） |
| `sys_FileSystem.saveFileToFileSystem(absPath, blob)` | `true`（无弹窗直接写盘）；`saveFile(blob, name)` 会弹对话框/下载，CLI 不可用 |
| `pcb_Document.save()` | `true`，触发源文件重写/追加派生记录 |
| `pcb_PrimitiveComponent.getAll()` | 返回 `IPCB_PrimitiveComponent[]`，`getState_Designator()` → `["R1","C1"]`；`getAllPins()` 返回**同步**数组（`getState_PadNumber/X/Y/Net` 可取） |
| `pcb_PrimitiveComponent.getAllPrimitiveId()` | `["30bdf6e20146156b"]`（修复前）/ 含 R1 |
| `pcb_Drc.checkDetailed()` | `{state:"failed", totalCount:4, violations:[{ruleName:"Common",errorType:"No Connection"},{...},{...},{ruleName:"Import Changes",errorType:"Netlist Error"}]}`（`groups` 为空数组） |
| `pcb_Document.startAutoRouting({})` / `{RoutingNets:['GND']}` | 抛错 `Error: 自动布线作业启动失败（引擎拒绝或画布未就绪，详见 PCB 画布控制台）`；未拿到 jobId，`getAutoJobStatus` 状态机未跑通（待实测） |
| `pcb_Document.getRatlines()` | `{items:[{primitiveId,net:"GND",startId,endId,start:{x,y},end:{x,y},length}],hasMore:false,total:2}` |

说明：
- 截图/文件落盘建议统一 `SYS_FileSystem.saveFileToFileSystem(绝对路径, fileOrBlob)`，返回值布尔；不创建目录，父目录需先存在。
- BOM `fileType:"csv"` 实际是 **UTF-16LE + 制表符分隔**（带 `FF FE` BOM），下游解析要按 `utf-16le` / `\t`。
- `startAutoRouting` 错误信息提示「画布控制台」，headless 无控制台可查；已知前置是目标 PCB 文档必须已打开并激活（`activateDocument` + `waitForDocumentReady`），我们已满足仍失败，怀疑与离线/无头或最小工程缺少规则有关，未验证。
- 编辑器放置 C1 的示例：PCB 侧新 `COMPONENT.attrs.DeviceName` 指向复制出的 DEVICE uuid，
  `PAD_NET` 局部 id 与 FOOTPRINT 文档 PAD id 对应（`e16`/`e17`），`pinSwapInfo` 键为 `"<compId><padLocalId>"`。

## 5. 问题 4：POURED 行为

实测（临时工程 `Proj3`，删除所有 `POURED` 记录后）：

1. 仅 `open` 不调用任何 API，等待 3s：磁盘**没有**新增 `POURED`，`pcb_PrimitivePoured.getAll()` 为 0。
   → 打开工程**不会自动重算覆铜、也不会补写 POURED**。
2. 调用 `pcb_PrimitivePour.rebuildAllCopperRegions()`（或 `rebuildCopperRegionsByLayer(1)`）：
   返回 `[]`，无异常；`pcb_PrimitivePoured.getAll()` 仍为 0。
3. 调用 `pcb_Document.save()` 后：每个 `POUR` 都出现一条 `POURED`，内容 `{"pourFill":[]}`（空）。
   例：
   ```text
   {"type":"POURED","ticket":73,"id":"[\"POURED\",\"e900\"]"}||{"pourFill":[]}|
   {"type":"POURED","ticket":74,"id":"[\"POURED\",\"90036e4f7a25a166\"]"}||{"pourFill":[]}|
   ```
4. 用 API 创建覆铜（`pcb_PrimitivePour.create('GND',1,poly,'solid',false,'TEST_POUR',5,10,false)`）返回图元，
   `save()` 同样写入 `POUR` + 空 `POURED`。即便 R1 两个 GND 焊盘落在覆铜矩形内（`getRatlines` 已存在
   GND 飞线），重建仍无填充。

结论：`POURED` 属于**派生结果**，离线无头环境未产出非空 `pourFill`。引擎生成时**只需写 `POUR` 边框**，
不要伪造 `POURED` 填充；若需要真实覆铜几何，需要 GUI/在线环境验证 `rebuildAllCopperRegions` 或重新打开后手工重建
（待实测）。驱动与否用 `pcb_PrimitivePour.getAll()` / `getState_Net` 回读确认边框即可。

## 6. 问题 5：生成完整可用工程的最短路径建议

1. **写工程目录**（统一用 `open --headless --mode offline` 回读）：
   - `<Name>/<Name>.eprj3`（索引：boards/schematics/sheets/pcbs 的 uuid 映射齐全）
   - `sch/<Schematic>/<Sheet>.esch2`（`DOCHEAD SYMBOL/FOOTPRINT/DEVICE...` + `SCH_PAGE`）
   - `sch/<Schematic>/<Schematic>.ecfg`（`DOCHEAD SCH uuid=<schUuid>` + `META{title,source,board,zIndex:null}`）
   - 可选 `sch/<Schematic>/<Schematic>.evar`（`VARIANT` 文档）
   - `pcb/<Pcb>.epcb2`（内嵌库文档 + `PCB` 文档：`META/LAYER/LAYER_PHYS/ACTIVE_LAYER/CANVAS/BOARD/COMPONENT/ATTR/PAD_NET/导线/POUR`）
2. **库文档**：不要手写 FOOTPRINT/SYMBOL/DEVICE 的最小模板后直接信 validate。两条路：
   - **推荐**：把系统库复制出的 SYMBOL/FOOTPRINT/DEVICE 文档块原样内嵌（或让编辑器/库 API 放置后抓取），
     只改 uuid、Designator、Value、`source`；
   - 或手写后**必须**用 `open` + `getNetlist` / `pcb_PrimitiveComponent.getAll()` 回读验证元件确实被加载。
3. **校验与打开命令序列**：

```bash
lceda-pro format validate --file <proj>/sch/Schematic1/P1.esch2     # 期望 ok:true，info REF_UNVERIFIABLE 属正常
lceda-pro format validate --file <proj>/pcb/PCB1.epcb2
SID=$(lceda-pro open --headless --path <proj>/<Name>.eprj3 --mode offline | jq -r .value.sessionId)
# invoke 前先 sleep/等待 ≥1.5–2.5s 让工程加载
lceda-pro invoke --session $SID --code-file scripts/probe-readback.js --timeout 90000
lceda-pro session close --session $SID   # 结束前 session list 不应有 alive 会话
```

4. 每步验证点：
   - `format validate` 两份文件 `ok:true`（允许 `REF_UNVERIFIABLE` 指向工程内其它文档/board）；
   - `getAllSchematicPagesInfo()` / `getAllPcbsInfo()` 非空且 uuid 与索引一致；
   - `waitForAllDocsConsistent` → `ok:true`；`sch_Netlist.getNetlist("JLCEDA")` 器件与引脚网络符合预期；
   - `sch_Drc.check(true,false,true)` 无 error；`pcb_Drc.checkDetailed()` 关注 `state/totalCount`（最小样例存在
     `Import Changes`/`No Connection` 告警属正常）；
   - `getBomFile` 解析 UTF-16LE；`getCurrentRenderedAreaImage` 得到非空 PNG Blob 并可落盘；
   - 覆铜只写 `POUR` 边框即可，不写 `POURED`。
5. 若需要原理图/PCB 由编辑器直接生成（而非引擎写盘）：用 `lib_Device.searchByProperties`/`getByLcscIds`
   找器件，`sch_PrimitiveComponent.create` / `pcb_PrimitiveComponent.create` 放置，再用 `*_Document.save()`
   落盘；编辑器会自动补齐内嵌库文档、坐标约定、ATTR、PAD_NET。

## 7. 复用脚本

- `scripts/probe-readback.js`：在目标工程会话（已打开）内运行的 `invoke --code-file` 代码，
  打开第一个原理图页与 PCB，输出页/网表/DRC/BOM/截图/覆铜状态，用于引擎生成后的回读校验。
  用法见 `fixtures/project-lib/project-minimal/README.md` 的「打开回读」段。

## 8. 待实测与未知点

- **自动布线状态机**：`startAutoRouting` 在无头离线最小工程启动失败（错误见上），未拿到 `jobId`，
  `getAutoJobStatus` / `getAutoJobLog` / `cancelAutoJob` 的实际状态序列与提交时机待在有规则/真实工程的
  GUI 或在线会话中验证。
- **覆铜重算**：`rebuildAllCopperRegions` / `rebuildCopperRegionsByLayer` 返回空、保存写出 `pourFill:[]` 的
  根因（缺设计规则？缺板框约束？离线无渲染引擎？）未确认；真实 GUI 打开后是否自动/手工重算待实测。
- **手写 FOOTPRINT 最小合法结构**：已确认编辑器对字段（`layerType` 字符串、`defaultPad.shape` 等）敏感，
  但未逐字段定位是哪一个字段导致 COMPONENT 被静默丢弃；引擎若不自造封装则不受影响。
- **`.eprj3` 索引的其它字段**：官方示例的 `boards`/`version`/`updateTime`/`ticket`/`g_ticket` 语义未逐个验证，
  最小样例仅用 `profile` + 基本字段即被打开；工程重命名/克隆后的 uuid 行为未测。
- **`--mode online` 打开本地工程**：实测 `getAllPcbsInfo()` 为空（工程未加载），原因未深究；统一用 `offline`。
- **BOM/导出文件扩展**：仅实测了 SCH/PCB `getBomFile("bom","csv")` 与截图；Gerber/贴片坐标/STEP 等
  `PCB_ManufactureData.get*File` 未实跑。

# lceda-pro 工程源文件格式探测

- 日期：2026-12-29
- 客户端：JLCEDA Pro `4.1.140.8cc86230`（`lceda-pro --help` 头部输出）
- 范围：只读 `doc format` / `doc api` / `format validate`，以及一次 headless 裸会话探活；未改动任何用户工程。
- 样例：`fixtures/dochead/valid/`（通过校验）、`fixtures/dochead/probe/`（观察报错或边界行为）。

## 1. 关键结论

1. 源文件是**逐行记录流**：每行 `外封 JSON || 内载荷 JSON |` + LF 换行；不是整文件单个 JSON。
   一个文件可含多个文档块（每个块首行都是 `DOCHEAD`）。
2. 每个文档必备 `DOCHEAD` + `META`；缺 `META` 为 error，缺 `CANVAS` 仅 warning（编辑器用缺省画布）。
3. 原理图/PCB 都存在**成组生命周期**：原理图 `WIRE` + 成员 `LINE`(+ `ATTR NET`)；
   PCB `COMPONENT` + `ATTR` + `PAD_NET`。只写子记录或悬空引用会被 `format validate` 拦截
   （部分悬空引用在编辑器解码时会被静默丢弃，见 `TSchLine` 文档）。
4. 单位/坐标差异：原理图坐标与长度 `0.01 inch`（10 mil），PCB `mil`；角度均为度、逆时针为正；
   本地 eprj3 文件原理图坐标带 `yAxisDirection:"up"`（笛卡尔 Y 向上），PCB 本域即 Y 向上。
5. `format validate` 做**结构/schema/引用检查**，通过不代表编辑器运行时语义全对：
   实例：`CANVAS.unit:"MM"` 校验通过，但类型文档说运行时按小写 `mm`/`mil` 比较，大写会使整条
   `CANVAS` 被丢弃。生成侧仍须按文档写合法值。

## 2. 记录流通用格式（已实测 + 类型文档）

### 2.1 行格式

- 命令：`lceda-pro doc format --class-name TDocHead` / `--class-name TSchBase`
- 文档要点：
  - 每行格式 `{"type":...,"ticket":N,"id":"..."}||{...}|`，行尾为 `|` + LF。
  - 外壳键序 `type → ticket → id`；`DOCHEAD` 行**没有 `id`**。
  - `DOCHEAD` 载荷至少含 `docType` / `uuid` / `client`；`updateTime`、`version`、`user`、
    `ticket`、`editVersion`、`firstTicket` 可选。
  - 最终一致性：同 `type`+`id` 保留 `ticket` 更大者；`ticket` 相同取 `DOCHEAD.client` 更小者。
  - 删除：内载荷写空字符串 `||""`（整文档删除另有 `DELETE_DOC` 标记）。
  - id 形态：普通图元 16 位小写 hex；固定单例为类型名（`META` / `CANVAS` / `BOARD` /
    `ACTIVE_LAYER` 等）；键式 id 是 JSON 数组串（如 `["LAYER",1]`、`["PAD_NET",...]`）；
    复合 id 为父 id 前缀 + 局部 id。

### 2.2 最小可校验文件（实测通过）

原理图 `fixtures/dochead/valid/minimal-sheet.esch2`：

```text
{"type":"DOCHEAD","ticket":1}||{"docType":"SCH_PAGE","uuid":"0123456789abcdef","client":"0123456789abcdef"}|
{"type":"META","ticket":2,"id":"META"}||{"schematic":"0123456789abcdef","title":"Sheet1","source":"","zIndex":null}|
{"type":"CANVAS","ticket":3,"id":"CANVAS"}||{"originX":0,"originY":0,"yAxisDirection":"up"}|
```

```text
$ lceda-pro format validate --file fixtures/dochead/valid/minimal-sheet.esch2
{"ok":true,"value":{"ok":true,... "docs":[{"docType":"SCH_PAGE","records":3,"atoms":2}],
 "summary":{"error":0,"warning":0,"info":0,"byCode":{}},"problems":[]},...}
```

PCB 同理：`DOCHEAD(docType=PCB)` + `META(TMPcb: board/parent/title/source/zIndex)` +
`CANVAS(TCanvas)`；`minimal-pcb.epcb2` 校验结果 `ok:true, records:3, atoms:2, problems:[]`。
`TCanvas` 必填：`originX/originY/unit/gridXSize/gridYSize/snapXSize/snapYSize/gridType/
multiGridType/highlightValue/layerBrightness`。

## 3. 原理图 `.esch2`（SCH_PAGE）

### 3.1 原子与必需字段（`doc format --class-name ...` + 实跑校验）

| type | 必需字段要点 |
| --- | --- |
| `WIRE` | `zIndex`；可选 `groupId/yAxisDirection/locked` |
| `LINE`（导线成员） | `lineGroup`(指向 WIRE 行 id)、`startX/startY/endX/endY`、`strokeColor/strokeStyle/fillColor/strokeWidth/fillStyle` |
| `ATTR` | `zIndex,parentId,key,value,keyVisible,valueVisible,x,y,rotation,color,fillColor,fontFamily,fontSize,underline,italic,fontWeight,align`（`strikeout` 可缺） |
| `COMPONENT` | `partId,x,y,rotation,isMirror,attrs`；`locked/zIndex/yAxisDirection/groupId` 视线格式（校验要求 `zIndex`） |
| `TEXT` | `zIndex,x,y,rotation,value,color,fillColor,fontFamily,fontSize,strikeout,underline,italic,fontWeight,align` |
| `RECT` | `locked,zIndex,dotX1,dotY1,dotX2,dotY2,radiusX,radiusY,rotation,strokeColor,strokeStyle,fillColor,strokeWidth,fillStyle` |
| `POLY` | `locked,zIndex,points,closed,strokeColor,strokeStyle,fillColor,strokeWidth,fillStyle` |
| `CIRCLE` | `zIndex,centerX,centerY,radius,strokeColor,strokeStyle,fillColor,strokeWidth,fillStyle` |
| `ARC` | `locked,zIndex,startX,startY,referX,referY,endX,endY,strokeColor,strokeStyle,fillColor,strokeWidth,fillStyle` |

- 样式字段 `strokeColor/fillColor/...` 多为 `null`（取主题默认），`fillColor:""` 表示不填充。
- `ATTR` 中 `key` 非空；常用键：`NET`（挂在 WIRE 组）、`Designator`、`Value`、`Device`、
  `Symbol`、`Footprint`（后三者值是文档头 uuid）、`_NETLABEL_`、`Name`（网络标签/端口/标志）、
  `NO_CONNECT`。`COMPONENT.attrs` 的 `DeviceName/Devices/SymbolName/Symbols/FootprintName/Footprints`
  是**逐键 JSON 字符串**（不是嵌套对象）。
- `RECT`/`CIRCLE` 内嵌 `text.rotation` 必须写数字（写 `null` 会被当 0）。
- `PIN` 属于符号文档；图页引脚由符号模板运行时派生，盘上无 PIN 行。

### 3.2 已验证样例

- `fixtures/dochead/valid/schematic-primitives.esch2`：WIRE+LINE+ATTR(NET=VCC)、TEXT、RECT、POLY、
  CIRCLE、ARC；校验 `ok:true records:11 atoms:10 problems:[]`。
- `fixtures/dochead/valid/schematic-component.esch2`：COMPONENT + ATTR(Designator=R1)；
  校验 `ok:true`，仅 1 条 info `REF_UNVERIFIABLE`（`partId:"-1"` 指向的 PART 行在关联
  SYMBOL 文档，本文件不含该文档，无法校验）。
- 探测中修正过一处：`ATTR` 漏 `zIndex` 时校验报
  `SCHEMA_REQUIRED: 缺少必填字段 "zIndex"`（recordIndex 定位到第 6 行）。

## 4. PCB `.epcb2`（PCB）

### 4.1 原子与必需字段

| type | 必需字段要点 |
| --- | --- |
| `BOARD`（单例 id=`BOARD`） | `path`：复杂多边形，如 `[["R",x,y,w,h,rot,radius]]` |
| `LAYER`（键式 id `["LAYER",层号]`） | `layerType,layerName,use,show,locked,activeColor,activateTransparency,inactiveColor,inactiveTransparency`（`layerId` 盘上常带） |
| `LAYER_PHYS`（键式 id `["LAYER_PHYS",层号]`） | `material,thickness,permittivity,lossTangent,isKeepIsland,zIndex` |
| `ACTIVE_LAYER`（单例） | `layerId` |
| `LINE` | `groupId,layerId,locked,zIndex,netName,startX,startY,endX,endY,width` |
| `ARC` | 同 LINE 的层/组字段 + `startX,startY,endX,endY,angle,width,arcType`（`angle` 不可 0/±360） |
| `VIA` | `groupId,locked,netName,ruleName,centerX,centerY,holeDiameter,viaDiameter,viaType,topSolderExpansion,bottomSolderExpansion`（无 `layerId`） |
| `PAD` | `groupId,layerId(仅顶层1/底层2/多层12),locked,zIndex,netName,num,centerX,centerY,padAngle,hole,defaultPad,specialPad,padOffsetX,padOffsetY,relativeAngle,plated,padType,...` |
| `POLY` | `groupId,layerId,locked,zIndex,netName,width,path(单多边形),polyType` |
| `POUR` | 同 POLY 基础 + `name,order,path(复杂多边形),pourType,keepIsland` |
| `STRING`（丝印文字） | `groupId,layerId,locked,zIndex,x,y,text,fontFamily,fontSize,strokeWidth,bold,italic,origin,angle,reverse,expansion,mirror` |
| `COMPONENT` | `groupId,layerId,locked,zIndex,x,y,angle,attrs(DeviceName/Devices/Footprints JSON 串),footprintPrimitives` |
| `ATTR` | 挂 COMPONENT，`parentId` 指向元件 id；字段含 `locked,zIndex,layerId,parentId,x,y,key,value,keyVisible,valueVisible,fontFamily,fontSize,strokeWidth,bold,italic,origin,angle,reverse,expansion,mirror` |
| `PAD_NET`（键式 id `["PAD_NET",元件id,焊盘号,局部id]`） | 载荷 `padNet,padLen`（可选 `partitionId/propagationDelay/attrsMap`） |

- 坐标/长度 mil；`LAYER_PHYS.thickness` 是 0.1mm 口径（`1.4` = 0.14mm）。
- 未分组 `groupId` 文档写明用数字 `0`（非字符串 `"0"`）；本例 `"0"` 与 `0` 均通过校验，写出建议按文档用 `0`。
- 层号：TOP=1、BOTTOM=2、TOP_SILK=3、BOT_SILK=4、TOP_SOLDER_MASK=5、BOT_SOLDER_MASK=6、
  OUTLINE=11、MULTI=12、HOLE=47 等（`ELayerCode`）。
- 覆铜结果 `POURED` 是独立记录，键式 id `["POURED", 父POUR id]`，与 `POUR` 同生命周期；
  只写边框不写结果时编辑器是否重算：待实测。

### 4.2 已验证样例

- `fixtures/dochead/valid/minimal-pcb.epcb2`：`ok:true`，仅 DOCHEAD/META/CANVAS。
- `fixtures/dochead/valid/pcb-primitives.epcb2`：BOARD、LAYER、LAYER_PHYS、ACTIVE_LAYER、LINE、
  PAD、VIA、ARC、POLY、POUR、STRING 共 14 条记录；校验 `ok:true records:14 atoms:13 problems:[]`。
- `fixtures/dochead/valid/pcb-component.epcb2`：COMPONENT+ATTR+PAD_NET；`ok:true`，
  1 条 info `REF_UNVERIFIABLE`（缺少内嵌 FOOTPRINT 文档，PAD_NET 指向的封装图元无法校验）。

## 5. `format validate` 行为（真实输出）

| 样例 | 结果 |
| --- | --- |
| `probe/empty.esch2` | `ok:false`，`EMPTY_INPUT` + `NO_RECORDS` |
| `probe/garbage.esch2` | `ok:false`，`UNSUPPORTED_FORMAT`（只接受 DOCHEAD 记录流） |
| `probe/no-meta-canvas.esch2` | `ok:false`，error `COMPANION_MISSING`「SCH_PAGE 文档段缺少 META」+ warning 缺 CANVAS |
| `probe/no-canvas.esch2` | `ok:true`，warning `COMPANION_MISSING`（提示补写 `DOCHEAD → CANVAS → 其他图元`） |
| `probe/header-missing-uuid.esch2` | `ok:false`，`MISSING_DOC_UUID`「DOCHEAD 缺少 uuid」+ 缺 META/CANVAS |
| `probe/line-dangling-missing-endx.esch2` | `ok:false`，`LINE_GROUP_DANGLING`（提示编辑器会静默丢弃该线段）+ `SCHEMA_REQUIRED` 缺 `endX` |
| `probe/crlf.esch2` | `ok:true`，info `CRLF_DETECTED`（读取兼容 CRLF，协议写出恒为 LF） |
| `probe/deleted-atom.esch2` | `ok:true`，warning `DATA_NOT_OBJECT`（同 id 后续 `||""|` 删除记录可被解析） |
| `probe/bad-canvas-unit.epcb2` | `ok:true`（未拦截 `unit:"MM"`；但类型文档称大写会被运行时丢弃，生成侧别依赖） |
| `probe/multi-doc.esch2` | `ok:true`，`docs` 返回 `SCH_PAGE` 与 `PCB` 两个文档块 |

`validate` 的 hint 会明确修复方向，例如 `LINE_GROUP_DANGLING` 的提示是补写对应 `WIRE`/`BUS` 行，
或把 `lineGroup` 改成同文档真实存在的组 id。校验器定位粒度到 `recordIndex` / `fileLine` / `field`。

## 6. 编辑器 API（签名通过 `doc api` 核对，真实工程内运行待实测）

- `lceda-pro doc api --search getCurrentRenderedAreaImage` →
  `DMT_EditorControl.getCurrentRenderedAreaImage(tabId?)`，异步，返回 `Blob | undefined`（beta）。
- `lceda-pro doc api --search startAutoRouting` →
  `PCB_Document.startAutoRouting(props?)` 返回 `{ jobId }`；配套 `getAutoJobStatus(jobId)` 返回
  `ISYS_JobStatus`（`jobId,state,progress,error,partial`），另有 `cancelAutoJob` / `getAutoJobLog`。
  入参 `IPCB_AutoRoutingProps` 字段：`RoutingNets,cornerStyle,existingPrimitiveMode,optimization,
  engineConfig,layers,ignoreNets`。
- DRC：`PCB_Drc.check(strict,userInterface,includeVerboseError)` 返回布尔或分组数组；
  `PCB_Drc.checkDetailed(options?)` 返回 `IPCB_DrcResult`（`state,totalCount,failedItems,
  violations,checkedAt,groups`）；`PCB_Drc.getDrcResult()` 只读最近结果（未检查时 `state:"notChecked"`）。
  `SCH_Drc.check(...)` 同样存在；文档提示写入后需先 `SCH_Document.waitForAllDocsConsistent` 再查。
- 网表：`SCH_Netlist.getNetlist(type?)`，`ESYS_NetlistType` 取值
  `Allegro/PADS/Protel2/JLCEDA/EasyEDA/DISA/DSNET`。文档提醒默认 `JLCEDA` 返回 JSON，连接关系在
  `components[].pins`，**没有顶层 `nets`**；要按网络分组的文本网表显式传 `Protel2`。
- BOM：`PCB_ManufactureData.getBomFile(...)` / `SCH_ManufactureData.getBomFile(...)` 返回 `File`；
  文档注明 `fileType:'csv'` 实际是带 BOM（`FF FE`）的 UTF-16LE 制表符分隔文本，不是逗号分隔。
- 导出：`PCB_ManufactureData` 有 `getGerberFile/getPickAndPlaceFile/getNetlistFile/getDxfFile/...`；
  `SCH_ManufactureData.getExportDocumentFile(...)`；写盘用 `SYS_FileSystem.saveFile`。
- `lceda-pro invoke` 以 `--code` 或 `--code-file` 注入异步函数体；`ok:true` 只表示代码跑完，
  业务结果需在代码内校验并 throw；`--timeout` 到期只停止等待，不中断编辑器内代码。

## 7. headless 会话实测

- 当前无会话（`lceda-pro session list` 返回 `[]`），`lceda-pro doctor` 在未启动时 `connected:false`。
- `lceda-pro open --headless`（无 `--path`，裸编辑器）返回
  `sessionId":"995a3191-..."、headless:true、mode:"ONLINE"`（约 0.9s）。
- 以该会话 `invoke --code` 查询 `eda` 命名空间，确认
  `dmt_EditorControl/pcb_Document/pcb_Drc/sch_Netlist/sch_ManufactureData/pcb_ManufactureData/sch_Drc`
  均存在且对应方法为 `function`。
- 依次执行 `session close --session <id>`、`session abort --session <id>` 后 `session list` 回到 `[]`。

## 8. 生成原理图/PCB 的建议路径

1. **先写记录流，再过 `format validate`**：每个文档先 `DOCHEAD` + `META` + `CANVAS`，再写图元；
   行尾 LF、每行 `||` 分隔、行末 `|`；`id` 用随机 16 位小写 hex（单例用固定名，键式用数组串）。
2. **原理图**：导线用 `WIRE` + 一条或多条 `LINE(lineGroup=WIRE.id)` + 可选 `ATTR(parentId=WIRE.id,
   key="NET")`；器件用 `COMPONENT`（6 个 JSON 字符串 attrs）+ 必备 `ATTR`（`Designator`、`Value` 等）。
   画布单位按 0.01 inch，写 `yAxisDirection:"up"` 并直接写笛卡尔坐标。
3. **PCB**：先 `BOARD`（复杂多边形 `[["R",...]]`）与层记录（`LAYER` / `LAYER_PHYS` / `ACTIVE_LAYER`），
   再放 `COMPONENT` + `ATTR` + 对应每条 `PAD_NET`；文件中的图元用 `LINE`（走线/丝印线）、
   `ARC`、`VIA`、`PAD`、`POLY`、`POUR`、`STRING`。封装细节由关联 FOOTPRINT 文档提供，
   单块 PCB 文件不带封装文档时 `validate` 仅给 info `REF_UNVERIFIABLE`。
4. **API 闭环建议**：生成 → `format validate` → 后续在工程内 `invoke`：
   `SCH_Drc.check` / `PCB_Drc.checkDetailed` 看错误；`SCH_Netlist.getNetlist`（注意格式）核对拓扑；
   `startAutoRouting` + 轮询 `getAutoJobStatus`；`getCurrentRenderedAreaImage` 取画布截图（Blob）；
   BOM 用 `getBomFile`，制版文件用 `getGerberFile`，经 `SYS_FileSystem.saveFile` 落盘。

## 9. 待实测与未知点

- **SVG/网表标签符号结构待实测**：网络标签/端口/标志在盘上是 `COMPONENT` + `ATTR(key:"Name"/
  "Global Net Name"/"_NETLABEL_")`，但具体引用哪个 SYMBOL 文档、partId 与 attrs 如何填，未在本轮
  构造出可被编辑器识别的样本。
- **库文档关系待实测**：`COMPONENT` 的 `partId` 指向 SYMBOL 文档内 `PART` 行，`ATTR.key:"Symbol"/
  "Device"/"Footprint"` 指向对应文档头 uuid；引擎是内嵌 SYMBOL/FOOTPRINT/DEVICE 文档还是引用
  预置库，以及 `.eprj3` 工程目录的索引/清单结构，校验器文档未覆盖，需下一步用真实工程验证。
- **POURED 是否需要预计算待实测**：只写 `POUR` 边框后打开编辑器是否自动重算覆铜结果尚未验证。
- **API 实跑待实测**：上述 API 仅核对了签名与类型，未在含真实 SCH/PCB 文档的工程中执行；
  尤其 `SCH_Drc.check` 前要等待文档一致、`startAutoRouting` 的入参与 `ISYS_JobStatus` 状态机、
  `getCurrentRenderedAreaImage` 在 headless 下是否有渲染输出，均待实测。
- **`format validate` 覆盖边界**：枚举值未全量校验（如 `unit:"MM"` 通过）；通过校验不等于
  编辑器加载后语义正确，仍需打开工程回读（网表/DRC/截图）确认。
- **未测 `--lenient` / `--no-schema` / `--max-problems` 的具体降级行为**（命令帮助中有定义）。

## 10. 复现命令

```bash
lceda-pro doc format                            # 列出全部格式类型
lceda-pro doc format --class-name TDocHead     # 查看单类型字段与说明
lceda-pro doc format --search "<关键词>"        # 按关键词查类型
lceda-pro doc api --search "<关键词>"           # 查编辑器 API 类/方法
lceda-pro doc api --class-name PCB_Document --method-name startAutoRouting
lceda-pro format validate --file fixtures/dochead/valid/minimal-sheet.esch2
lceda-pro format validate --file fixtures/dochead/valid/minimal-pcb.epcb2
lceda-pro open --headless
lceda-pro session list
lceda-pro session close --session <id>
lceda-pro session abort --session <id>
```

> 备注：任务要求的 `lceda-pro doc format surface` 在当前版本返回
> `DOC_QUERY_FAILED: format 命名空间下不存在类型：surface`；等价入口是直接执行
> `lceda-pro doc format`（无参数列出全部 199 个类型）。

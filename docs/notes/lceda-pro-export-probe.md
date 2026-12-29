# lceda-pro 制造文件/文档导出 API 实测笔记

- 日期：2026-12-29
- 客户端：JLCEDA Pro `4.1.140.8cc86230`（`open --headless --mode offline`，离线工程）
- 复跑脚本：`scripts/probe-export.mjs`（默认自动生成 case1 → 打开 → 逐项导出 → 断言 → 清理临时目录；`WISH_EXPORT_KEEP=1` 可保留临时目录）
- 工程来源：`packages/eda-engine` 的 `resolveDesign('case1', ...)` + `emitSchematic/emitPcb` + `writeProject`，写盘后 `openProject` 直接导出。
- 本次运行：脚本总耗时约 40.5 s，`invoke` 阶段约 35.0 s（含原理图/PCB 文档打开等待与全部 22 项导出）；退出码 0，输出 `PROBE_EXPORT_OK`。
- 约定：`实测` = 本次 headless 调用输出；`文档` = `lceda-pro doc api` 查询到的签名/说明；`推断` = 未直接验证。

## 0. 结论速览

| 能力 | 可用 API | 无头实测结果 | 主要坑 |
|---|---|---|---|
| Gerber | `eda.pcb_ManufactureData.getGerberFile(...)` | 可用，返回 ZIP（`application/zip`），落盘 `.zip` | 返回名不带 `.zip`；需自己用 `saveFileToFileSystem` 写盘 |
| 一键制造文件 | `eda.pcb_ManufactureData.getManufactureData()` | **不可用**：非私有化部署直接抛 `错误：本接口仅私有化部署版本有效！` | 文档已注明仅私有化版本 |
| PickAndPlace | `eda.pcb_ManufactureData.getPickAndPlaceFile(name, 'csv'\|'xlsx', 'mm'\|'mil')` | 可用；`csv` 实际是 UTF-16LE 制表符文本，`xlsx` 是标准 XLSX | `csv` 返回 `File.type='text/csv'` 但内容是 TSV；`fileName` 不会自动补后缀 |
| BOM | `eda.pcb_ManufactureData.getBomFile(...)` / `eda.sch_ManufactureData.getBomFile(...)` | 可用；`csv` 是 UTF-16LE TSV，`xlsx` 是标准 XLSX | 同上；原理图与 PCB 的默认 CSV BOM 字节完全相同 |
| 原理图导出文档 | `eda.sch_ManufactureData.getPngFile/getSvgFile/getExportDocumentFile` | 可用：PNG/SVG/PDF 都能无头生成 | `getExportDocumentFile` 自 v4.1 标记 deprecated 但仍可用；`All Schematic` 返回 ZIP；PNG/SVG 多页返回同名 `schematic.zip` |
| PCB 文档 PDF | `eda.pcb_ManufactureData.getPdfFile(...)` | 可用：`paged` 默认单 PDF 6 页；`separated`/`merged` 返回 ZIP | `merged` 也是 ZIP；ZIP 内部分 PDF 名出现 `.pdf.pdf` 双后缀 |
| PCB 图片 | 无 `pcb_ManufactureData.getPngFile`；`eda.dmt_EditorControl.getCurrentRenderedAreaImage(pcbTab)` | 可用，返回当前画布区域 PNG（924×762） | 无分辨率入参；光追 `pcb_RayTracerEngine.exportImage` 仅查文档未实测 |
| DXF | `eda.pcb_ManufactureData.getDxfFile(...)` | 可用，AC1021 DXF | `layers` 字段名是 `mirror`（与 Gerber 的 `isMirror` 不同） |
| 3D/STEP | `eda.pcb_ManufactureData.get3DFile(...)` | 可用：`step` 返回单个 STEP 文本；`obj` 返回 ZIP（obj+mtl） | STEP 返回 `type='text/plain'` 且名字不带后缀；OBJ 不是单文件 |
| 保存文件 | `eda.sys_FileSystem.saveFileToFileSystem(absolutePath, file)` | 可用，返回 `true` | `saveFile()` 会弹对话框，CLI 不可用；`saveFileToFileSystem` 不创建父目录，父目录须先存在 |

**是否需要先保存工程**：实测把 case1 工程写入临时目录后直接 `openProject`，未调用任何文档 `save()`/`saveProject`，上述所有导出均成功。未验证“编辑器内存中修改但未保存”是否会被导出（推断应读取当前会话模型，但需另测）。

## 1. Gerber 导出（实测）

### 1.1 调用与返回值

```js
const file = await eda.pcb_ManufactureData.getGerberFile('Gerber')
// 实测返回值：File
// file.name = 'Gerber'（不以 .zip 结尾）
// file.type = 'application/zip'
// file.size = 22174
const saved = await eda.sys_FileSystem.saveFileToFileSystem('C:/.../out/pcb-gerber-default.zip', file)
// saved === true
```

- 默认参数与编辑器“导出 PCB 制版文件”弹窗的“一键导出”一致（文档：单位 `mm`、数字格式 `4:5`、导出板内实际使用的层及钻孔）。
- 默认调用耗时约 455 ms（脚本内含其他导出预热后；单独首轮约 0.5–0.9 s）。
- 默认 ZIP 共 15 个条目（实测）：

```
Gerber_TopLayer.GTL             6815
Gerber_BottomLayer.GBL           2968
Gerber_TopSilkscreenLayer.GTO   34946
Gerber_BottomSilkscreenLayer.GBO  631
Gerber_TopSolderMaskLayer.GTS    3118
Gerber_BottomSolderMaskLayer.GBS  804
Gerber_TopPasteMaskLayer.GTP    10123
Gerber_BoardOutlineLayer.GKO      627
Gerber_DocumentLayer.GDL         1465
Gerber_DrillDrawingLayer.GDD     2874
Drill_PTH_Through.DRL            1114
Drill_NPTH_Through.DRL            240
Drill_PTH_Through_Via.DRL         916
FlyingProbeTesting.json          6939
PCB下单必读.txt                     94
```

- 内容/头（实测）：`Gerber_TopLayer.GTL` 以 `G04 Layer: TopLayer*\nG04 EasyEDA Pro v4.1.140, ...` 开头，格式行 `%FSLAX45Y45*%`；`Drill_PTH_Through.DRL` 以 `;TYPE=PLATED` 开头；`Drill_NPTH_Through.DRL` 以 `;TYPE=NON_PLATED` 开头；`FlyingProbeTesting.json` 为 JSON 文本。`PCB下单必读.txt` 是 UTF-8 中文说明。

### 1.2 参数（文档签名 + 实测自定义调用）

`getGerberFile(fileName?, colorSilkscreen?, unit?, digitalFormat?, other?, layers?, objects?)`：

- `fileName?: string`
- `colorSilkscreen?: boolean` 彩色丝印（嘉立创专用）
- `unit?: 'mm' | 'inch'`
- `digitalFormat?: { integerNumber: number, decimalNumber: number }`
- `other?: { metallicDrillingInformation: boolean, nonMetallicDrillingInformation: boolean, drillTable: boolean, flyingProbeTestingFile: boolean }`
- `layers?: Array<{ layerId: EPCB_LayerId, isMirror: boolean }>`
- `objects?: Array<'Pad' | 'Via' | 'Track' | 'Text' | 'Image' | 'Dimension' | 'BoardOutline' | 'BoardCutout' | 'CopperFilled' | 'SolidRegion' | 'FPCStiffener' | 'Line' | 'PlaneZone' | 'ComponentProperty' | 'ComponentSilkscreen' | 'TearDrop'>`
- 返回 `Promise<File | undefined>`

实测自定义（只导出顶/底/板框 + Pad/Via/Track/BoardOutline，4:6 格式）：

```js
const file = await eda.pcb_ManufactureData.getGerberFile(
  'Custom_Gerber', false, 'mm', { integerNumber: 4, decimalNumber: 6 },
  { metallicDrillingInformation: true, nonMetallicDrillingInformation: true, drillTable: false, flyingProbeTestingFile: false },
  [{ layerId: 1, isMirror: false }, { layerId: 2, isMirror: false }, { layerId: 11, isMirror: false }],
  ['Pad', 'Via', 'Track', 'BoardOutline'],
)
```

- 返回 `File.name='Custom_Gerber'`, `type='application/zip'`, 4805 bytes；ZIP 仅 6 项：`Gerber_TopLayer.GTL`、`Gerber_BottomLayer.GBL`、`Gerber_BoardOutlineLayer.GKO`、`Drill_PTH_Through.DRL`、`Drill_PTH_Through_Via.DRL`、`PCB下单必读.txt`。顶/底层、板框、PTH 钻孔正常；**此次自定义配置下未出现 `Drill_NPTH_Through.DRL`**（虽然传了 `nonMetallicDrillingInformation: true`，且默认导出有 NPTH 文件）。需要完整制造文件时建议使用默认参数；自定义层/对象时须复核 NPTH/槽孔是否齐全。
- `Gerber_TopLayer.GTL` 格式行为 `%FSLAX46Y46*%`，验证 `digitalFormat` 生效。
- 层 ID 枚举见 `EPCB_LayerId`：1=TOP、2=BOTTOM、3=TOP_SILKSCREEN、4=BOTTOM_SILKSCREEN、5=TOP_SOLDER_MASK、6=BOTTOM_SOLDER_MASK、7=TOP_PASTE_MASK、8=BOTTOM_PASTE_MASK、11=BOARD_OUTLINE 等。

### 1.3 落盘与时机

- `saveFileToFileSystem(fullPath, file)` 可直接把 ZIP 字节写到指定完整路径；实测路径使用 Windows 反斜杠也可成功（`path.join` 产生的路径）；脚本中临时目录事先由 Node `mkdirSync` 创建。
- `saveFile(file, fileName)` 会走 Electron 保存对话框，CLI/无头不适用（文档明确 `notRecommendedFor cli`）。
- 返回的 `File` 在会话关闭后仍可在 Node 侧读取落盘文件；无需持久化 `File` 对象。

## 2. PickAndPlace 与 BOM（实测）

### 2.1 PickAndPlace：`getPickAndPlaceFile(fileName?, fileType?, unit?)`

- `fileType?: 'xlsx' | 'csv'`（默认按文档行为未单独验证省略；显式传 `'csv'` / `'xlsx'` 均实测）
- `unit?: 'mm' | 'mil'`（文档类型写 `'mm' | 'mil'`；示例里用 `ESYS_Unit.MILLIMETER`，实测直接传字符串 `'mm'`/`'mil'` 可用）
- 返回 `Promise<File | undefined>`。

实测调用与结果：

```js
const csv = await eda.pcb_ManufactureData.getPickAndPlaceFile('PickAndPlace.tsv', 'csv', 'mm')
await eda.sys_FileSystem.saveFileToFileSystem(outDir + '/pcb-pnp.tsv', csv)
const mil = await eda.pcb_ManufactureData.getPickAndPlaceFile('PickAndPlace_mil.tsv', 'csv', 'mil')
const xlsx = await eda.pcb_ManufactureData.getPickAndPlaceFile('PickAndPlace.xlsx', 'xlsx', 'mm')
```

- `csv`（`mm`）：返回 `name='PickAndPlace.tsv'`、`type='text/csv'`、7998 bytes，耗时约 10 ms；文件头 `FF FE`（UTF-16LE BOM），实际是**制表符分隔**，16 个元件行 + 1 表头行，18 列。
- 表头（实测）：

```
Designator Device Footprint Mid X Mid Y Ref X Ref Y Pad X Pad Y Pins Layer Rotation SMD Comment Value Type Supplier Datasheet
```

- 示例行（J1）：`Mid X="15.24mm"`, `Mid Y="12.7mm"`, `Layer="T"`, `Rotation="0"`, `Pins="20"`；`mil` 版同行为 `Mid X="600mil"`, `Mid Y="500mil"`（与 PCB 设计坐标 600,500 mil 一致）。
- `xlsx`：返回 `name='PickAndPlace.xlsx'`，`type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;charset=utf-8'`，8651 bytes，ZIP 内含 `xl/worksheets/sheet1.xml`、`xl/workbook.xml` 等标准 XLSX 结构，耗时约 67 ms。
- 文档说明 `fileName` 不自动加后缀；实测传入 `.tsv`/`.xlsx` 后缀会原样出现在 `File.name`；不传则 `File.name='PickAndPlace'`。

### 2.2 BOM：`getBomFile(fileName?, fileType?, template?, filterOptions?, statistics?, property?, columns?)`

- `fileType?: 'xlsx' | 'csv'`；`template?: string`
- `filterOptions?: Array<{ property: string, includeValue: boolean | string }>`（如 `Add into BOM`、`Convert to PCB`，值 `'yes'`/`'no'`/布尔）
- `statistics?: string[]`；`property?: string[]`
- `columns?: Array<{ property: string, title?: string, sort?: null | 'asc' | 'desc', group?: null | 'Yes' | 'No', orderWeight?: number }>`
- 返回 `Promise<File | undefined>`；原理图侧额外支持 `assemblyVariantsConfig`。

实测默认调用：

```js
const bom = await eda.pcb_ManufactureData.getBomFile('pcb-bom', 'csv')   // File.name='pcb-bom.csv'
const bomXlsx = await eda.pcb_ManufactureData.getBomFile('pcb-bom', 'xlsx') // File.name='pcb-bom.xlsx'
```

- `csv`：2194 bytes（原理图 `sch_ManufactureData.getBomFile('sch-bom','csv')` 生成 2194 bytes，**与 PCB BOM 字节完全相同**，SHA256 相等）；文件头 `FF FE`（UTF-16LE BOM），制表符分隔；13 个数据行（按同值/同 Footprint 分组合并，覆盖全部 16 个位号），表头：

```
No. Quantity Comment Designator Footprint Value Manufacturer Part Manufacturer Supplier Part Supplier
```

- `xlsx`：7667 bytes，标准 XLSX ZIP（`xl/workbook.xml`、`xl/worksheets/sheet1.xml` 等）；PCB BOM 耗时约 102 ms（csv）/104 ms（xlsx）。
- 文档建议读取 `csv` 时按 UTF-16LE 解码并以 `\t` 分割，不要按后缀当成逗号分隔。
- `getBomFile` 的 `csv`/`xlsx` 是本次验证的正式 BOM 导出通道。

### 2.3 `getManufactureData()` 与 `getBomFile` 的区别（实测）

- `eda.pcb_ManufactureData.getManufactureData()`：无入参；文档注明“仅私有化部署版本有效，其他版本始终 throw Error”。实测调用 0 ms 即抛出：

```
Error: 错误：本接口仅私有化部署版本有效！
```

- 因此标准版/离线版不能依赖它做“一键制造文件”；Gerber 用 `getGerberFile`，贴片坐标用 `getPickAndPlaceFile`，BOM 用 `getBomFile`，PCB 文档 PDF 用 `getPdfFile`，原理图文档用 `getExportDocumentFile`/`getPngFile`/`getSvgFile`。

### 2.4 附：网表文件（早期探测实测）

`eda.sch_ManufactureData.getNetlistFile('sch-netlist','JLCEDA')` 与 `eda.pcb_ManufactureData.getNetlistFile('pcb-netlist','JLCEDA')` 均可用；实际返回 `File.name` 为 `*.enet`（约 53,490 / 36,947 bytes），内容是 JSON（`{"version":"2.0.0",...}`）。`netlistType` 枚举含 `JLCEDA`/`Protel2`/`Allegro`/`PADS`/`EASYEDA`/`DISA`/`DSNET` 等（文档）。

## 3. 原理图 / PCB 文档与图片导出（实测）

### 3.1 原理图：`SCH_ManufactureData`

#### getPngFile(fileName?, resolution?)

- `resolution?: { width?: number, height?: number }`；文档：最大 4096；只传宽或高按原比例缩放；都不传按当前 1 倍分辨率。
- 返回 `Promise<File | undefined>`；多图页返回 ZIP（名称可能是 `schematic.zip`，不要按请求名推断）。

实测（单图页）：

```js
const png = await eda.sch_ManufactureData.getPngFile('sch')                 // 2201×1996, 441140 bytes, ~1142 ms
const png2 = await eda.sch_ManufactureData.getPngFile('sch-1920', { width: 1920 }) // 1920×1743, 853774 bytes, ~1111 ms
```

- 文件头 `89504e470d0a1a0a`；`type='image/png'`；`saveFileToFileSystem` 落盘为正常 PNG。
- 指定 `width:1920` 后 PNG IHDR 宽度实测 1920、按比例高度 1743，验证分辨率参数生效。

#### getSvgFile(fileName?)

- 实测 `getSvgFile('sch')`：`name='sch.svg'`、`type='image/svg+xml'`、94417 bytes、约 56 ms；文件头 `<svg ...`（UTF-8 文本）。
- 文档提醒多图页导出 ZIP 时与 `getPngFile` 同名 `schematic.zip`，保存 PNG/SVG 需使用不同目标路径。

#### getExportDocumentFile(fileName?, fileType?, typeSpecificParams?, object?, objectSpecificParams?)

- `fileType`: `ESCH_ExportDocumentFileType` = `'PDF' | 'PNG' | 'SVG'`。
- `object`: `'All Schematic' | 'Current Schematic' | 'Current Schematic Page' | string`。
- `typeSpecificParams`: `{ theme?: 'Default' | 'White on Black' | 'Black on White', lineWidth?: 'Default' | 'Always 1px' | 'Follow the Zoom Change', displayAttributesAsMenu?: boolean, exportWithinFrameOnly?: boolean, size?: 'Original Size' | string | { width: number, height: number, unit: 'inch' | 'mm' } }`（`exportWithinFrameOnly` 仅 PDF 生效）。
- `objectSpecificParams`: `{ range?: 'All' | [number, number], outputMethod?: 'Merged sheet' | 'Separated sheet' }`。
- 文档标注 `DEPRECATED since EDA v4.1`，但 4.1.140 实测仍可用。

实测：

| 调用 | 实测返回 | 大小/耗时 | 落盘 |
|---|---|---|---|
| `getExportDocumentFile('sch-export','PDF',undefined,'Current Schematic Page')` | `File.name='sch-export.pdf'`，`type=''` | 95007 bytes，~1059 ms，1 页 `%PDF-1.4` | 单 PDF |
| 同上 `fileType='PDF'`，`object='All Schematic'` | `File.name='sch-export-all.zip'`（即使单图页也是 ZIP） | 95163 bytes，~754 ms；ZIP 内 1 项 `SCH_Schematic1_2026-12-29.pdf`（95007 bytes，`%PDF-1.4`） | 需保存为 `.zip` |
| `getExportDocumentFile('sch-export','PNG',{theme:'Black on White',lineWidth:'Always 1px'},'Current Schematic Page')` | `File.name='sch-export.png'`，`type=''` | 1199707 bytes，~1250 ms，4382×3971 `PNG` | 单 PNG |
| `getExportDocumentFile('sch-export','SVG',undefined,'Current Schematic Page')` | `File.name='sch-export.svg'`，`type=''` | 94417 bytes，~80 ms，与 `getSvgFile` 输出字节完全相同 | 单 SVG |

- 注意 `getExportDocumentFile` 返回对象的 `File.type` 常为空字符串；以魔数/实际内容为准。
- 单页 PDF 方案：可继续用 `getExportDocumentFile(...,'PDF',...,'Current Schematic Page')`（已 deprecated 但可用）；PNG/SVG 推荐用未标记 deprecated 的 `getPngFile`/`getSvgFile`。

### 3.2 PCB 文档 PDF：`PCB_ManufactureData.getPdfFile(...)`

签名：`getPdfFile(fileName?, outputMethod?, contentConfig?, watermark?, graphPageConfig?)`

- `outputMethod?: EPCB_PdfOutputMethod`（枚举内部值）：`MULTI_PAGE_PDF = 'paged'`（单个多页 PDF）、`MULTIPLE_SINGLE_PAGE_PDF = 'separated'`（每层分解多个单页 PDF 的 ZIP）、`SINGLE_PAGE_PDF = 'merged'`（每层一个 PDF 的 ZIP）。实测直接传字符串 `'paged'`/`'separated'`/`'merged'` 生效。
- `contentConfig?: { displayAttributesAsMenu: boolean, showOutlineOnly: boolean }`
- `graphPageConfig?: Array<{ checked: boolean, name: string }>`，图页名称示例：`顶面自动位号图`、`底面自动位号图`、`BOM`、`装配图顶层`、`装配图底层`、`钻孔图`
- `watermark?: { show: boolean, content: string, styleConfig: { color, transparency, font, fontSize: { unit, value }, style: { bold, italic, underline }, slope, denseness } }`
- 返回 `Promise<File | undefined>`。

实测结果：

| 调用 | 返回 name/type | 大小/耗时 | 内容 |
|---|---|---|---|
| `getPdfFile('PCB_Documentation')`（默认） | `PCB_Documentation.pdf` / `pdf` | 500315 bytes，~1400 ms | 单 PDF，6 页（每个图页 1 页），`%PDF-1.4` |
| `getPdfFile('PCB_Documentation_paged','paged')` | `PCB_Documentation_paged.pdf` / `pdf` | 500315 bytes，~1522 ms | 单 PDF 6 页，行为与默认相同；字节与默认不完全相同（时间戳等） |
| `getPdfFile('PCB_Documentation_sep','separated')` | `PCB_Documentation_sep.zip` / `zip` | 100970 bytes，~1557 ms | ZIP 15 项（含目录项）；如 `顶面自动位号图.pdf`、`底面自动位号图.pdf`、`BOM.pdf`、`装配图顶层/` 下 4 个 PDF、`装配图底层/` 下 4 个 PDF、`钻孔图/Drill Drawing Layer.pdf.pdf` |
| `getPdfFile('PCB_Documentation','merged')` | `PCB_Documentation.zip` / `zip`（即使传入名不带 .zip，返回名自动 `.zip`） | 87095 bytes，~1494 ms | ZIP 6 项，每项均为 `%PDF-1.4`；实测条目名：`顶面自动位号图.pdf.pdf`、`底面自动位号图.pdf.pdf`、`BOM.pdf.pdf`、`装配图顶层.pdf.pdf`、`装配图底层.pdf.pdf`、`钻孔图.pdf.pdf`（存在 `.pdf.pdf` 双后缀） |

- 如需单文件归档，直接用默认 `getPdfFile('name')` 或显式 `'paged'`；需要分图页单独文件时用 `'separated'`，注意 ZIP 内层目录和 `.pdf.pdf` 命名怪癖。
- `graphPageConfig` 可筛选导出图页（默认 6 项全导出，实测默认 PDF 就是 6 页）。

### 3.3 PCB 图片：无直接 `getPngFile`；可用截图 API

- `PCB_ManufactureData` 没有 `getPngFile`/`getSvgFile`；`PCB_ManufactureData` 提供 `getPdfFile`、`getDxfFile`、`getPdfConfigFile` 等。
- 可用 `eda.dmt_EditorControl.getCurrentRenderedAreaImage(tabId?)` 获取 PCB 画布当前渲染区域 PNG（实测 `pcb-shot.png` 88290 bytes，924×762，`image/png`，耗时约 1037 ms）。该 API 无宽高/分辨率入参，尺寸受当前画布视口（无头默认窗口）约束。
- 光追 3D 渲染图：文档有 `eda.pcb_RayTracerEngine.init()`、`getRenderConfigurations()`、`exportImage(width?, height?, timeoutMs?) -> Promise<Blob | null>`（传宽高才按目标分辨率重渲染；默认超时 300000 ms；无头画布无效/无帧时返回 `null`）。**本次未实测**（仅文档查询），如需高分辨率 3D 预览图可单独探测，注意超时设置。

## 4. DXF 与 3D/STEP 导出（实测）

### 4.1 DXF：`getDxfFile(fileName?, layers?, objects?)`

```js
const dxf = await eda.pcb_ManufactureData.getDxfFile('Board_DXF', [
  { layerId: 1, mirror: false },
  { layerId: 2, mirror: false },
  { layerId: 11, mirror: false },
])
// File.name='Board_DXF', type='application/dxf', 326477 bytes, ~837 ms
```

- 文件头 `  0\r\nSECTION`、含 `$ACADVER`/`AC1021`（AutoCAD 2007 ASCII DXF），`saveFileToFileSystem` 落盘为 `.dxf` 正常。
- 参数 `layers` 的字段名是 `mirror`（`IPCB_ManufactureDataLayerSelection`），与 Gerber 的 `isMirror` 不同。

### 4.2 3D/STEP：`get3DFile(fileName?, fileType?, element?, modelMode?, autoGenerateModels?)`

```js
const step = await eda.pcb_ManufactureData.get3DFile('Board_3D', 'step', ['Component Model'], 'Outfit', true)
// File.name='Board_3D', type='text/plain', 171170 bytes, ~2018 ms
const obj = await eda.pcb_ManufactureData.get3DFile('Board_3D_obj', 'obj', ['Component Model'], 'Parts', false)
// File.name='Board_3D_obj', type='application/zip', 17216 bytes, ~1152 ms
```

- `step` 实测可用：内容以 `ISO-10303-21;` 开头，`FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'))`，包含 `MANIFOLD_SOLID_BREP` 实体（case1 为 9 个），说明无头可生成 STEP（`autoGenerateModels: true` 时未绑定 3D 模型的器件按高度生成简化模型；case1 库器件无 STEP 模型也能得到板体/自动模型）。
- `obj` 实测返回 ZIP（`Board_3D_obj.mtl` + `Board_3D_obj.obj`），不是单个 `.obj` 文件；保存时使用 `.zip` 后缀并解压使用。
- 返回 `File.name` 均不带扩展名；`step` 的 MIME 是 `text/plain`（文档提醒仅以 STEP 格式导入的元件模型会体现在 STEP 中）。
- `get3DShellFile(fileName?, fileType?)`（`'stl' | 'step' | 'obj'`）文档存在但本次未实测。

## 5. 落盘方式、编码/文件头与耗时汇总（最终脚本实测）

### 5.1 保存 API

```js
const ok = await eda.sys_FileSystem.saveFileToFileSystem(
  'C:/absolute/existing-dir/out.zip',  // 完整文件路径（末尾带 / 则视为目录并需第三参 fileName）
  file,                                // File | Blob
)
// ok === true；父目录不存在/无权限返回 false；本接口不创建目录
```

- 脚本在 Node 侧 `mkdirSync(outDir)` 先建目录，再在 invoke 代码里传绝对路径。
- `saveFile` 会弹保存对话框（文档 `notRecommendedFor cli`），无头脚本不要用。

### 5.2 输出文件表（最终一次运行）

| 导出项 | 落盘文件 | 大小 (bytes) | 文件头 (hex) | 返回 name / type | 耗时 (ms) |
|---|---|---:|---|---|---:|
| 原理图 BOM csv | sch-bom.csv | 2194 | `fffe4e006f002e00...` | sch-bom.csv / `""` | 297 |
| 原理图 PNG 默认 | sch.png | 441140 | `89504e470d0a1a0a...` | sch.png / image/png | 1142 |
| 原理图 PNG 宽 1920 | sch-1920.png | 853774 | `89504e470d0a1a0a...` | sch-1920.png / image/png | 1111 |
| 原理图 SVG | sch.svg | 94417 | `3c737667...`（`<svg`） | sch.svg / image/svg+xml | 56 |
| 原理图导出 PDF（当前图页） | sch-export.pdf | 95007 | `255044462d312e34...` | sch-export.pdf / `""` | 1059 |
| 原理图导出 PDF（All Schematic） | sch-export-all.zip | 95163 | `504b0304...` | sch-export-all.zip / `""` | 754 |
| 原理图导出 PNG | sch-export.png | 1199707 | `89504e47...` | sch-export.png / `""` | 1250 |
| 原理图导出 SVG | sch-export.svg | 94417 | `3c737667...` | sch-export.svg / `""` | 80 |
| PCB Gerber 默认 | pcb-gerber-default.zip | 22174 | `504b0304...` | Gerber / application/zip | 455 |
| PCB Gerber 自定义 | pcb-gerber-custom.zip | 4805 | `504b0304...` | Custom_Gerber / application/zip | 457 |
| PickAndPlace csv mm | pcb-pnp.tsv | 7998 | `fffe440065007300...` | PickAndPlace.tsv / text/csv | 10 |
| PickAndPlace csv mil | pcb-pnp-mil.tsv | 8010 | `fffe440065007300...` | PickAndPlace_mil.tsv / text/csv | 3 |
| PickAndPlace xlsx | pcb-pnp.xlsx | 8651 | `504b0304...` | PickAndPlace.xlsx / xlsx MIME | 67 |
| PCB BOM csv | pcb-bom.csv | 2194 | `fffe4e006f002e00...` | pcb-bom.csv / text/csv | 102 |
| PCB BOM xlsx | pcb-bom.xlsx | 7667 | `504b0304...` | pcb-bom.xlsx / xlsx MIME | 104 |
| PCB PDF 默认 | pcb.pdf | 500315 | `25504446...` | PCB_Documentation.pdf / pdf | 1400 |
| PCB PDF paged | pcb-paged.pdf | 500315 | `25504446...` | PCB_Documentation_paged.pdf / pdf | 1522 |
| PCB PDF separated | pcb-separated.zip | 100970 | `504b0304...` | PCB_Documentation_sep.zip / zip | 1557 |
| PCB PDF merged | pcb-merged.zip | 87095 | `504b0304...` | PCB_Documentation.zip / zip | 1494 |
| PCB DXF | pcb.dxf | 326477 | `2020300d0a534543...`（`  0\r\nSEC`） | Board_DXF / application/dxf | 837 |
| PCB 3D STEP | pcb-3d.step | 171170 | `49534f2d31303330332d32313b0a`（`ISO-10303-21;`） | Board_3D / text/plain | 2018 |
| PCB 3D OBJ | pcb-3d-obj.zip | 17216 | `504b0304...` | Board_3D_obj / application/zip | 1152 |
| PCB 当前渲染截图 | pcb-shot.png | 88290 | `89504e47...` | null / image/png | 1037 |
| 一键制造文件 getManufactureData | — | — | — | 抛出 `错误：本接口仅私有化部署版本有效！` | 0（立即抛错） |

- 大小随 ZIP/PDF 时间戳与渲染细节略有浮动（如 Gerber 首轮 22169、最终 22174；STEP 首轮 171168、最终 171170），断言应看结构/文件头/条目，不硬编码字节数。
- 导出耗时：单次热调用多数 3 ms–1.6 s；STEP 约 2 s；整批 `invoke` 约 35 s（含等待文档就绪），脚本总耗时约 40 s。

### 5.3 可靠调用代码片段

```js
// 在 invoke 代码文件内（Node 侧先 mkdir outDir；打开原理图/PCB 文档并 waitForDocumentReady）
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// 1) 等待文档
let pcbs = (await eda.dmt_Pcb.getAllPcbsInfo()) || []
const deadline = Date.now() + 20000
while (pcbs.length === 0 && Date.now() < deadline) { await sleep(500); pcbs = (await eda.dmt_Pcb.getAllPcbsInfo()) || [] }
const pcbTab = await eda.dmt_EditorControl.openDocument(pcbs[0].uuid)
await eda.dmt_EditorControl.activateDocument(pcbTab)
await eda.dmt_EditorControl.waitForDocumentReady(pcbTab, 15000)
await sleep(1000)

// 2) 导出并保存（每个调用都建议先判空）
const gerber = await eda.pcb_ManufactureData.getGerberFile('Gerber')
if (!gerber) throw new Error('gerber missing')
if (!(await eda.sys_FileSystem.saveFileToFileSystem(outDir + '/gerber.zip', gerber))) throw new Error('save gerber failed')

const pnp = await eda.pcb_ManufactureData.getPickAndPlaceFile('PickAndPlace.tsv', 'csv', 'mm')
if (!pnp || !(await eda.sys_FileSystem.saveFileToFileSystem(outDir + '/pnp.tsv', pnp))) throw new Error('pnp failed')

const bom = await eda.pcb_ManufactureData.getBomFile('bom', 'csv')
if (!bom || !(await eda.sys_FileSystem.saveFileToFileSystem(outDir + '/bom.csv', bom))) throw new Error('bom failed')

const pdf = await eda.pcb_ManufactureData.getPdfFile('PCB_Documentation')
if (!pdf || !(await eda.sys_FileSystem.saveFileToFileSystem(outDir + '/pcb.pdf', pdf))) throw new Error('pdf failed')

const step = await eda.pcb_ManufactureData.get3DFile('Board_3D', 'step', ['Component Model'], 'Outfit', true)
if (!step || !(await eda.sys_FileSystem.saveFileToFileSystem(outDir + '/board.step', step))) throw new Error('step failed')
```

### 5.4 超时建议

- `openProject`: 60 s（沿用现有桥）。
- `invokeCodeFile`: 执行全量导出（原理图 + PCB + Gerber + PnP + BOM + PDF + DXF + 3D）实测约 35 s，建议 `timeoutMs: 180000`（`readback.ts` 默认 90 s 对单两项导出够用，但批量导出余量偏小）。
- 单导出分别在 1–2 s 量级，若拆多次 invoke 每次至少 30–60 s 超时；推荐一次 invoke 批量完成，避免重复打开文档开销。

## 6. 建议封装接口签名（供 eda-bridge 后续使用）

```ts
export interface ExportResult {
  kind: string
  file: string
  bytes: number
  ms: number
  returnedName: string | null
  type: string | null
  sha256?: string
}

// invoke 代码内 helper：调用 API → 判空 → saveFileToFileSystem → 返回元数据
// exportBom(side: 'sch' | 'pcb', format: 'csv' | 'xlsx', outPath: string): Promise<ExportResult>
// exportPickAndPlace(unit: 'mm' | 'mil', format: 'csv' | 'xlsx', outPath: string): Promise<ExportResult>
// exportGerber(outZipPath: string, opts?: GerberOptions): Promise<ExportResult>
// exportSchematicPng(outPngPath: string, resolution?: { width?: number; height?: number }): Promise<ExportResult>
// exportSchematicSvg(outSvgPath: string): Promise<ExportResult>
// exportSchematicPdf(outPdfPath: string, object?: 'Current Schematic Page' | 'All Schematic'): Promise<ExportResult>
// exportPcbPdf(outPath: string, method?: 'paged' | 'separated' | 'merged'): Promise<ExportResult>
// exportPcb3D(outPath: string, format: 'step' | 'obj', opts?: { modelMode?: 'Outfit' | 'Parts'; autoGenerateModels?: boolean }): Promise<ExportResult>
```

封装注意：
- 文件名后缀由调用方按实际内容决定（Gerber/OBJ/`merged`/`separated`/`All Schematic` 用 `.zip`；BOM/PnP csv 用 `.csv`/`.tsv` 但按 UTF-16LE TSV 解析）。
- 返回 `File` 或 `Blob` 都传给 `saveFileToFileSystem(fullPath, file)`；写前确保目标目录存在。
- 失败时 API 可能返回 `undefined` 或抛 Error（`getManufactureData` 必抛）；封装应把抛错/空返回分别记录，不要伪造成功。

## 7. 结论与遗留风险

1. 无头离线环境下 Gerber、PickAndPlace、BOM、原理图 PDF/PNG/SVG、PCB PDF、DXF、3D STEP/OBJ 全部实测可用，无需 GUI 交互；仅 `getManufactureData()` 在非私有化版本不可用（按设计抛错）。
2. 编码/格式坑集中在：BOM/贴片坐标 `csv` 实为 UTF-16LE BOM + 制表符分隔；Gerber/OBJ/`All Schematic`/`separated`/`merged` 返回 ZIP 且返回名缺少/改写后缀；`merged` 与 `separated` 内部 PDF 文件名有 `.pdf.pdf` 双后缀与目录层级；`getExportDocumentFile` 已标 deprecated 但仍可用。
3. 自定义 Gerber 参数下（只选顶/底/板框层 + Pad/Via/Track/BoardOutline）本次未生成 NPTH 钻孔文件，而默认导出会生成；如后续做自定义 Gerber 选项，需针对槽孔/NPTH 补测或直接采用默认一键导出。
4. 未实测：编辑器内存中未保存修改是否进入导出；`PCB_RayTracerEngine.exportImage` 无头输出；`get3DShellFile`；多图页原理图 PNG/SVG 的 ZIP 命名冲突；Gerber/PDF 各参数组合的完整枚举矩阵。以上均已在文中标注为文档/推断或未测。

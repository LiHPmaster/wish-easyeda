# lib-docs.json — 用例 1 系统库文档快照

本目录的 `lib-docs.json` 由脚本 `scripts/fetch-lib-docs.mjs` 从本机 **lceda-pro 离线系统库**抓取生成，
包含用例 1 的 8 种逻辑器件内嵌所需的 SYMBOL / DEVICE / FOOTPRINT 原始文档块与引脚表，
供后续原理图 / PCB 生成器直接内嵌，生成时**不依赖 lceda-pro 运行**。

- 生成客户端：JLCEDA Pro `4.1.140.8cc86230`（离线模式 `--mode offline`）
- 系统库 uuid：`0819f05c4eef4c71ace90d822a990e87`
- 数据源：临时副本工程中由编辑器 API 放置器件后 `save()` 落盘的 `.esch2` / `.epcb2`
  （编辑器会把系统库文档复制进工程文件，即“内嵌副本”）

## 重新抓取

```bash
# 在仓库根目录执行；需要本机 lceda-pro CLI（离线即可），不联网、不启动 GUI
node scripts/fetch-lib-docs.mjs
```

脚本会：

1. 复制 `fixtures/project-lib/project-minimal` 到 `%TEMP%/wish-lib-fetch-*` 临时目录；
2. `lceda-pro open --headless --path <临时工程>/project-minimal.eprj3 --mode offline` 打开；
3. `invoke` 调 `lib_LibrariesList.getSystemLibraryUuid()`、`lib_Device.getByLcscIds(lcsc, sysLibUuid)`、
   `sch_PrimitiveComponent.create(...)` / `pcb_PrimitiveComponent.create(...)` 放置 8 个器件，
   `sch_Document.save()` / `pcb_Document.save()` 落盘；
4. 解析保存后的 `.esch2` / `.epcb2` 记录流，按 `DOCHEAD` 拆出 8 组 SYMBOL/DEVICE/FOOTPRINT 文档块，
   写入 `lib-docs.json`；
5. 关闭自己打开的 session 并删除临时目录。

## JSON 结构

```jsonc
{
  "lcedaVersion": "4.1.140.8cc86230",
  "systemLibraryUuid": "0819f05c4eef4c71ace90d822a990e87",
  "devices": {
    "USB-C-16P": {                       // 逻辑 key，与 blocks/case1.ts 的 device 字段一致
      "logicalKey": "USB-C-16P",
      "lcsc": "C165948",                 // 立创 C 编号（系统库检索用）
      "deviceName": "TYPE-C-31-M-12",    // 系统库器件名
      "package": "USB-C_SMD-TYPE-C-31-M-12", // 封装名（footprint）
      "symbolUuid": "f6fdb60945d281da",  // 内嵌 SYMBOL 文档 uuid（16 位小写 hex）
      "deviceUuid": "ba376c925a9a1692",  // 内嵌 DEVICE 文档 uuid
      "footprintUuid": "2e7dda7a28056ca3", // 内嵌 FOOTPRINT 文档 uuid
      "pins": { "A4": "VBUS", "A5": "CC1", ... }, // SYMBOL 的 pinNumber → pinName
      "docs": {
        "symbol":    { "docType": "SYMBOL",    "uuid": "...", "records": [ /* DocRecord[] */ ] },
        "device":    { "docType": "DEVICE",    "uuid": "...", "records": [ ... ] },
        "footprint": { "docType": "FOOTPRINT", "uuid": "...", "records": [ ... ] }
      }
    }
    // ... 其余 7 个 key
  }
}
```

### records（DocRecord）

每条记录与 `packages/eda-engine/src/records.ts` 的 `DocRecord` 同形：

```ts
{ type: string, id?: string, payload: Record<string, unknown> | '' }
```

- 行格式的 `ticket` 已丢弃，其余按原顺序保留（`DOCHEAD` 无 `id`，单例记录 `id` 为类型名/键式数组串）；
- `DOCHEAD` 也是 records 的第一条，`payload.docType` 与 `payload.uuid` 对应外层 `docType` / `uuid`；
- 记录内容来自编辑器复制出的系统库副本，含 `META`、`CANVAS`、`PART`/`PIN`/`ATTR`、
  `LAYER`/`PAD`/`POLY` 等全部原始记录。

### 信号字段与来源标注

- `META.source` 为 `"<原系统库条目 uuid>|<系统库 uuid>"`，表示该文档是系统库条目的内嵌副本
  （工程自建文档该字段为 `""`）。生成器**保留该字段原样**即可，不要改动。
- 三个 `DOCHEAD.uuid`（以及 `DEVICE.META.attributes.Symbol/Footprint`、
  `SymbolName/FootprintName` JSON 串内的 uuid）在抓取时按
  `sha256("wish-easyeda:lib-docs:<logicalKey>:<docType>").slice(0, 16)` **重新确定性派生**：
  同一逻辑 key 每次抓取得到相同 uuid，重新抓取不会造成引用漂移；除 uuid 及其引用外，记录内容原样保留。
- `pins` 由 SYMBOL 文档的 `PIN` 记录 + 子 `ATTR(Pin Number / Pin Name)` 派生，用于核对脚号
  （如 `LED-0805` 实际为 `1=K, 2=A`，`TP4056` 的 `1=TEMP, 2=PROG, 3=GND, 4=VCC, 5=BAT, 6=STDBY#, 7=CHRG#, 8=CE, 9=EP`）。

## 生成器如何内嵌

1. 在同一源文件（`.esch2` / `.epcb2`）中，将 `docs.symbol.records`、`docs.device.records`、
   `docs.footprint.records` 依次原样写出，**保持 `uuid` 固定不变**；
2. 原理图页 `COMPONENT.partId` 指向 SYMBOL 文档里的 `PART.id`（如 `TYPE-C-31-M-12.1`）；
   `COMPONENT.attrs.DeviceName/SymbolName/FootprintName` 及 `ATTR(key=Device/Symbol/Footprint)`
   使用 `deviceUuid` / `symbolUuid` / `footprintUuid`；
3. PCB `COMPONENT` / `ATTR(Device/Footprint)` 同样引用这些固定 uuid，`PAD_NET` 的局部 pad id
   与 FOOTPRINT 文档内 `PAD.id` 对应；
4. 值（`Value`）与位号（`Designator`）由生成器在实例 `ATTR` 上覆盖，不改库文档本身。

## 器件选型

| 逻辑 key | LCSC | 器件名 | 封装 | 说明 |
| --- | --- | --- | --- | --- |
| `USB-C-16P` | C165948 | TYPE-C-31-M-12 | USB-C_SMD-TYPE-C-31-M-12 | 16P SMD Type-C 母座；符号 16 信号脚 + 4 外壳脚（脚号 `0`），封装 20 焊盘 |
| `RES-0603` | C25804 | 0603WAF1002T5E | R0603 | 基础库 0603 1% 电阻（10k 默认，Value 由实例覆盖） |
| `CAP-0805` | C15850 | CL21A106KAYNNNE_C15850 | C0805 | 基础库 0805 10uF 25V X5R |
| `CAP-0603` | C14663 | CC0603KRX7R9BB104 | C0603 | 基础库 0603 100nF 50V X7R |
| `TP4056` | C16581 | TP4056-42-ESOP8 | ESOP-8_L4.9-W3.9-P1.27-LS6.0-BL-EP | 基础库 ESOP-8 带底部 EP（9 脚） |
| `JST-PH-2P` | C295747 | S2B-PH-SM4-TB(LF)(SN) | CONN-SMD_P2.00_S2B-PH-SM4-TB-LF-SN | JST PH 2.0mm 2P 卧贴；符号/封装另含 2 个机械固定脚（3/4） |
| `TLC555` | C6987 | TLC555IDR | SOIC-8_L4.9-W3.9-P1.27-LS6.0-BL | TI CMOS 555（3V 电池供电可用） |
| `LED-0805` | C2297 | KT-0805翠绿 (SMT业务专用) | LED0805-RD_GREEN | 基础库 0805 贴片绿 LED（1=K, 2=A） |

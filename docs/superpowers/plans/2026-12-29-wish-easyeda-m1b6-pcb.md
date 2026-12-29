# M1b6 用例 1 PCB 生成器 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为用例 1（16 器件 / 11 网络）生成可被 lceda-pro 加载、网表与原理图一致、`pcb_Drc.checkDetailed()` 为 `passed/0` 的 `.epcb2` 源文件（内嵌库文档 + 布局 + 双层网格迷宫布线 + PAD_NET），并真实无头回读验证。

**Architecture:** 纯离线生成器：`pcb/lib.ts` 读 `lib-docs.json` 封装数据，`pcb/layout.ts` 提供用例 1 布局与兜底网格布局，`pcb/router.ts` 在 10 mil 网格上做双层 4 邻域 Dijkstra 连通布线（顶层偏竖走、底层偏横走、过孔换层），`pcb/emit.ts` 写出 DOCHEAD/META/CANVAS/BOARD/COMPONENT/ATTR/PAD_NET/LINE/VIA 记录。几何与记录全部经 `scripts/verify-case1-pcb.mjs` 真实 headless 回读确认 DRC 0。

**Tech Stack:** Node 24 直接运行 `.ts`（import 带 `.ts` 后缀），`node:test`；lceda-pro 4.1.140.8cc86230 headless offline。

**Spec:** `docs/superpowers/specs/2026-12-29-wish-easyeda-design.md`

**调研依据（必读）：** `docs/notes/lceda-pro-pcb-routing-probe.md`（走线/过孔字段、坐标公式、DRC 阈值与归零条件）、`scripts/probe-pcb-routing.mjs`（已验证可通过 DRC 的原型：`emitCase1Pcb`、`CASE1_PLACEMENT`、`routePcbGrid`）。

## Global Constraints

- 纯血 DSH 不涉及；只改 `packages/eda-engine`、`scripts/`、`docs/`；不新增依赖。
- 不使用编辑器 API 生成记录（纯手写 epcb2），不调用 `startAutoRouting`，不写 POUR/POURED。
- 走线参数固定：网格 10 mil、线宽 10 mil、过孔 `viaDiameter:24, holeDiameter:12, viaType:"NORMAL"`；焊盘/铜图形安全间距按 ≥6 mil 并留余量（见 router 常量）。
- `PAD_NET.padNet`、`LINE.netName`、`VIA.netName` 必须与 `design.nets` 网名完全一致；机械脚/无网焊盘 `padNet:""`。
- COMPONENT `attrs` 必须含 `Unique ID`、`Channel ID`（case1 原型实测缺了会 Netlist Error）；每个器件必须写 `Footprint`/`Device`/`Designator`/`Value` 四条 ATTR。
- 生成确定性：同一 Design + 同选项两次 `emitPcb` 结果 `deepEqual`（id 用 `createIdGen('pcb:'+design.name)`）。
- 验收以真实 headless 回读为准：`pcb_Drc.checkDetailed()` 的 `state==="passed"` 且 `totalCount===0`，且 `pcb_PrimitiveLine.getAll()`/`pcb_PrimitiveVia.getAll()` 数量等于生成数量；`format validate` 不能替代 DRC。
- 所有 lceda-pro 试验只在 `%TEMP%` 临时拷贝工程上做，结束清理临时目录并 `session close` 自己开的会话；不要直接打开 `fixtures/` 目录。

---

### Task 1: PCB 库数据与布局（`pcb/lib.ts`、`pcb/layout.ts`）

**Files:**
- Create: `packages/eda-engine/src/pcb/lib.ts`
- Create: `packages/eda-engine/src/pcb/layout.ts`
- Test: `packages/eda-engine/test/pcb.test.ts`

**Interfaces:**
- Produces: `getLibDevice(deviceKey)`, `footprintPads(deviceKey): FootprintPad[]`, `patchLibCanvas(r)`, `LIB_DEVICES`；`Placement {x,y,angle?}`、`CASE1_PLACEMENT`、`CASE1_BOARD {w,h}`、`defaultPlacement(design)`、`rotatePoint(x,y,angle): [number,number]`。

- [ ] **Step 1: 写 `packages/eda-engine/src/pcb/lib.ts`**

```ts
import { readFileSync } from 'node:fs'
import type { DocRecord } from '../records.ts'

export interface FootprintPad {
  padNumber: string
  padId: string
  centerX: number
  centerY: number
  width: number
  height: number
  layerId: number
}

export interface LibDeviceDocs {
  deviceName: string
  package: string
  symbolUuid: string
  deviceUuid: string
  footprintUuid: string
  docs: {
    symbol: { records: DocRecord[] }
    device: { records: DocRecord[] }
    footprint: { records: DocRecord[] }
  }
}

const RAW = JSON.parse(
  readFileSync(new URL('../lib/lib-docs.json', import.meta.url), 'utf8'),
) as { devices: Record<string, LibDeviceDocs> }

export const LIB_DEVICES: Record<string, LibDeviceDocs> = RAW.devices

export function getLibDevice(deviceKey: string): LibDeviceDocs {
  const dev = LIB_DEVICES[deviceKey]
  if (!dev) throw new Error(`device ${deviceKey} not in lib-docs`)
  return dev
}

export function footprintPads(deviceKey: string): FootprintPad[] {
  const fp = getLibDevice(deviceKey).docs.footprint.records
  const out: FootprintPad[] = []
  for (const r of fp) {
    if (r.type !== 'PAD' || r.id === undefined) continue
    const p = r.payload as Record<string, unknown>
    const dp = (p.defaultPad ?? {}) as Record<string, unknown>
    out.push({
      padNumber: String(p.num),
      padId: r.id,
      centerX: Number(p.centerX),
      centerY: Number(p.centerY),
      width: Number(dp.width ?? 0),
      height: Number(dp.height ?? 0),
      layerId: Number(p.layerId),
    })
  }
  return out
}

// lib-docs 副本缺 TCanvas 必填的 snapXSize/snapYSize（编辑器回写时省略），生成侧补齐
export function patchLibCanvas(r: DocRecord): DocRecord {
  if (r.type !== 'CANVAS' || !r.payload || typeof r.payload !== 'object') return r
  const p = r.payload as Record<string, unknown>
  if ('snapXSize' in p && 'snapYSize' in p) return r
  return {
    ...r,
    payload: { ...p, snapXSize: p.snapXSize ?? p.gridXSize, snapYSize: p.snapYSize ?? p.gridYSize },
  }
}
```

- [ ] **Step 2: 写 `packages/eda-engine/src/pcb/layout.ts`**

```ts
import type { Design } from '../types.ts'

export interface Placement {
  x: number
  y: number
  angle?: number
}

export const CASE1_BOARD = { w: 6000, h: 4000 }

// 用例 1 分区布局（mil，angle=0）：上排 USB-C 输入/充电，下排电池/555/LED，原型实测 DRC 0
export const CASE1_PLACEMENT: Record<string, Placement> = {
  J1: { x: 600, y: 500 },
  R1: { x: 1500, y: 400 },
  R2: { x: 1500, y: 700 },
  U1: { x: 2700, y: 500 },
  R3: { x: 3700, y: 400 },
  C1: { x: 3700, y: 700 },
  C2: { x: 4300, y: 450 },
  J2: { x: 600, y: 2600 },
  U2: { x: 2400, y: 2600 },
  R4: { x: 1500, y: 2400 },
  R5: { x: 1500, y: 2900 },
  C3: { x: 3400, y: 2200 },
  C4: { x: 3400, y: 2700 },
  C5: { x: 4000, y: 2450 },
  R6: { x: 4700, y: 2450 },
  D1: { x: 5000, y: 1400 },
}

export function defaultPlacement(design: Design): Record<string, Placement> {
  if (design.parts.every(p => p.ref in CASE1_PLACEMENT)) {
    return Object.fromEntries(design.parts.map(p => [p.ref, { ...CASE1_PLACEMENT[p.ref] }]))
  }
  return Object.fromEntries(
    design.parts.map((p, i) => [p.ref, { x: 800 + (i % 4) * 1400, y: 800 + Math.floor(i / 4) * 1000, angle: 0 }]),
  )
}

/** 顶层逆时针为正：world = comp + R(angle)·local */
export function rotatePoint(x: number, y: number, angle: number): [number, number] {
  const q = ((Math.round(angle) % 360) + 360) % 360
  if (q === 0) return [x, y]
  if (q === 90) return [-y, x]
  if (q === 180) return [-x, -y]
  if (q === 270) return [y, -x]
  const a = (angle * Math.PI) / 180
  return [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)]
}
```

- [ ] **Step 3: 写 `packages/eda-engine/test/pcb.test.ts` 首个测试（后续 Task 2/3 追加）**

```ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { footprintPads } from '../src/pcb/lib.ts'
import { CASE1_PLACEMENT, defaultPlacement, rotatePoint } from '../src/pcb/layout.ts'
import { CASE1_TEMPLATES, case1, resolveDesign } from '../src/index.ts'

test('pcb 库与坐标工具：封装修正焊盘与旋转公式', () => {
  const r = footprintPads('RES-0603')
  assert.equal(r.length, 2)
  assert.deepEqual(r.map(p => p.padNumber).sort(), ['1', '2'])
  const pads = Object.fromEntries(r.map(p => [p.padNumber, p]))
  assert.ok(Math.abs(pads['1'].centerX - -29.66) < 1e-6)
  assert.ok(Math.abs(pads['2'].centerX - 29.66) < 1e-6)
  assert.equal(footprintPads('USB-C-16P').length, 20)
  assert.equal(footprintPads('TP4056').length, 9)

  assert.deepEqual(rotatePoint(29.66, 0, 0), [29.66, 0])
  assert.deepEqual(rotatePoint(29.66, 0, 90), [0, 29.66])
  assert.deepEqual(rotatePoint(29.66, 0, 180), [-29.66, 0])
  assert.deepEqual(rotatePoint(29.66, 0, 270), [0, -29.66])

  const d = resolveDesign('case1', case1(), CASE1_TEMPLATES)
  const pl = defaultPlacement(d)
  assert.equal(Object.keys(pl).length, 16)
  assert.deepEqual(pl.J1, CASE1_PLACEMENT.J1)
})
```

- [ ] **Step 4: 运行测试**

Run: `node --test "packages/eda-engine/test/pcb.test.ts"`
Expected: PASS（1 test）。

- [ ] **Step 5: 提交**

```bash
git add packages/eda-engine/src/pcb/lib.ts packages/eda-engine/src/pcb/layout.ts packages/eda-engine/test/pcb.test.ts
git commit -m "feat(pcb): 封装库读取与用例 1 布局/旋转工具"
```

---

### Task 2: 双层网格迷宫布线器（`pcb/router.ts`）

**Files:**
- Create: `packages/eda-engine/src/pcb/router.ts`
- Test: `packages/eda-engine/test/pcb.test.ts`（追加）

**Interfaces:**
- Consumes: Task 1 的 `getLibDevice`、`footprintPads`、`Placement`、`rotatePoint`。
- Produces: `routeNets(design, placement, boardW, boardH): RouteResult`，`RouteResult { tracks: PcbTrack[]; vias: PcbVia[]; failures: string[] }`；`PcbTrack { net, layerId, x1, y1, x2, y2, width }`，`PcbVia { net, x, y, hole, dia }`；常量 `PCB_GRID=10, TRACK_WIDTH=10, VIA_DIA=24, VIA_HOLE=12`。

实现照搬 `scripts/probe-pcb-routing.mjs` 中 `routePcbGrid`（原型实测 case1：81 LINE + 48 VIA，DRC passed/0），差异只有：TS 类型、显式 import、焊盘/铜 FILL 坐标经 `rotatePoint` 旋转（case1 全 0° 行为与原版一致）、常量命名导出。

- [ ] **Step 1: 写 `packages/eda-engine/src/pcb/router.ts`**

```ts
import type { Design } from '../types.ts'
import { footprintPads, getLibDevice } from './lib.ts'
import { rotatePoint, type Placement } from './layout.ts'

export const PCB_GRID = 10
export const TRACK_WIDTH = 10
export const VIA_DIA = 24
export const VIA_HOLE = 12

export interface PcbTrack {
  net: string
  layerId: number
  x1: number
  y1: number
  x2: number
  y2: number
  width: number
}

export interface PcbVia {
  net: string
  x: number
  y: number
  hole: number
  dia: number
}

export interface RouteResult {
  tracks: PcbTrack[]
  vias: PcbVia[]
  failures: string[]
}

export function routeNets(
  design: Design,
  placement: Record<string, Placement>,
  boardW: number,
  boardH: number,
): RouteResult {
  const G = PCB_GRID
  const cols = Math.floor(boardW / G) + 1
  const rows = Math.floor(boardH / G) + 1
  const n = cols * rows
  const netNames = Object.keys(design.nets)
  const UNCONNECTED = 30
  if (netNames.length >= UNCONNECTED) throw new Error(`too many nets for 32-bit grid mask: ${netNames.length}`)
  const netId = new Map(netNames.map((name, i) => [name, i]))
  const cellB1 = new Uint32Array(n)
  const cellB2 = new Uint32Array(n)
  const viaB = new Uint32Array(n)
  const viaNoPad = new Uint8Array(n)

  interface PadInfo {
    ref: string
    num: string
    net: string
    cx: number
    cy: number
    hw: number
    hh: number
    bit: number
    layers: number[]
  }
  const padList: PadInfo[] = []

  for (const part of design.parts) {
    const pos = placement[part.ref]
    if (!pos) throw new Error(`no placement for ${part.ref}`)
    const angle = pos.angle ?? 0
    for (const pad of footprintPads(part.device)) {
      const net = part.pins[pad.padNumber] ?? ''
      const [ox, oy] = rotatePoint(pad.centerX, pad.centerY, angle)
      const swapped = Math.abs(((Math.round(angle) % 180) + 180) % 180) === 90
      const bit = net ? 1 << netId.get(net)! : 1 << UNCONNECTED
      const layers = pad.layerId === 12 ? [1, 2] : [pad.layerId === 2 ? 2 : 1]
      padList.push({
        ref: part.ref,
        num: pad.padNumber,
        net,
        cx: pos.x + ox,
        cy: pos.y + oy,
        hw: (swapped ? pad.height : pad.width) / 2,
        hh: (swapped ? pad.width : pad.height) / 2,
        bit,
        layers,
      })
    }
  }

  const clampCell = (x: number, y: number): number => {
    const gx = Math.min(cols - 1, Math.max(0, Math.round(x / G)))
    const gy = Math.min(rows - 1, Math.max(0, Math.round(y / G)))
    return gy * cols + gx
  }

  const markRect = (cx: number, cy: number, hw: number, hh: number, margin: number, fn: (cell: number) => void): void => {
    const x0 = Math.max(0, Math.floor((cx - hw - margin) / G))
    const x1 = Math.min(cols - 1, Math.ceil((cx + hw + margin) / G))
    const y0 = Math.max(0, Math.floor((cy - hh - margin) / G))
    const y1 = Math.min(rows - 1, Math.ceil((cy + hh + margin) / G))
    for (let gy = y0; gy <= y1; gy++) {
      const y = gy * G
      for (let gx = x0; gx <= x1; gx++) {
        const x = gx * G
        const dx = Math.max(0, Math.abs(x - cx) - hw)
        const dy = Math.max(0, Math.abs(y - cy) - hh)
        if (dx * dx + dy * dy < margin * margin) fn(gy * cols + gx)
      }
    }
  }

  const VIA_RADIUS = VIA_DIA / 2
  const TRACK_MARGIN = TRACK_WIDTH / 2 + 6 + 1.5
  const VIA_PAD_MARGIN = VIA_RADIUS + 6 + 0.5

  // 封装内铜图形（如 USB-C 定位圆）也按障碍处理
  for (const part of design.parts) {
    const pos = placement[part.ref]
    const angle = pos.angle ?? 0
    const fp = getLibDevice(part.device).docs.footprint.records
    for (const rec of fp) {
      if (rec.type !== 'FILL' && rec.type !== 'POLY') continue
      const p = rec.payload as Record<string, unknown>
      const layerId = Number(p.layerId)
      if (![1, 2, 12].includes(layerId)) continue
      const layers = layerId === 12 ? [1, 2] : [layerId === 2 ? 2 : 1]
      for (const seg of (p.path as unknown[][] | undefined) ?? []) {
        if (seg[0] !== 'CIRCLE') throw new Error(`unsupported copper ${rec.type} shape: ${String(seg[0])}`)
        const [ox, oy] = rotatePoint(Number(seg[1]), Number(seg[2]), angle)
        const cx = pos.x + ox
        const cy = pos.y + oy
        const r = Number(seg[3])
        const markCircle = (arr: Uint32Array, margin: number): void => {
          const lim = r + margin
          const x0 = Math.max(0, Math.floor((cx - lim) / G))
          const x1 = Math.min(cols - 1, Math.ceil((cx + lim) / G))
          const y0 = Math.max(0, Math.floor((cy - lim) / G))
          const y1 = Math.min(rows - 1, Math.ceil((cy + lim) / G))
          for (let gy = y0; gy <= y1; gy++) {
            for (let gx = x0; gx <= x1; gx++) {
              const dx = gx * G - cx
              const dy = gy * G - cy
              if (dx * dx + dy * dy < lim * lim) arr[gy * cols + gx] |= 1 << UNCONNECTED
            }
          }
        }
        for (const l of layers) markCircle(l === 1 ? cellB1 : cellB2, TRACK_MARGIN)
        markCircle(viaB, VIA_PAD_MARGIN)
      }
    }
  }

  for (const p of padList) {
    for (const l of p.layers) {
      const arr = l === 1 ? cellB1 : cellB2
      markRect(p.cx, p.cy, p.hw, p.hh, TRACK_MARGIN, c => {
        arr[c] |= p.bit
      })
    }
    markRect(p.cx, p.cy, p.hw, p.hh, VIA_PAD_MARGIN, c => {
      viaB[c] |= p.bit
    })
    markRect(p.cx, p.cy, p.hw, p.hh, 2, c => {
      viaNoPad[c] = 1
    })
  }

  const HALO_TRACK: Array<[number, number]> = []
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) HALO_TRACK.push([dx, dy])
  const mkHalo = (r: number): Array<[number, number]> => {
    const out: Array<[number, number]> = []
    const lim = Math.floor(r / G)
    for (let dy = -lim; dy <= lim; dy++) {
      for (let dx = -lim; dx <= lim; dx++) {
        if ((dx * G) ** 2 + (dy * G) ** 2 < r * r) out.push([dx, dy])
      }
    }
    return out
  }
  const HALO_VIA_TRACK = mkHalo(VIA_RADIUS + TRACK_WIDTH / 2 + 6 + 0.5)
  const HALO_VIA_VIA = mkHalo(VIA_RADIUS * 2 + 6 + 0.5)

  const markTrack = (layer: number, cell: number, bit: number): void => {
    const arr = layer === 1 ? cellB1 : cellB2
    const gx0 = cell % cols
    const gy0 = Math.floor(cell / cols)
    for (const [dx, dy] of HALO_TRACK) {
      const x = gx0 + dx
      const y = gy0 + dy
      if (x < 0 || y < 0 || x >= cols || y >= rows) continue
      arr[y * cols + x] |= bit
    }
    for (const [dx, dy] of HALO_VIA_TRACK) {
      const x = gx0 + dx
      const y = gy0 + dy
      if (x < 0 || y < 0 || x >= cols || y >= rows) continue
      viaB[y * cols + x] |= bit
    }
  }
  const markVia = (cell: number, bit: number): void => {
    const gx0 = cell % cols
    const gy0 = Math.floor(cell / cols)
    for (const arr of [cellB1, cellB2]) {
      for (const [dx, dy] of HALO_VIA_TRACK) {
        const x = gx0 + dx
        const y = gy0 + dy
        if (x < 0 || y < 0 || x >= cols || y >= rows) continue
        arr[y * cols + x] |= bit
      }
    }
    for (const [dx, dy] of HALO_VIA_VIA) {
      const x = gx0 + dx
      const y = gy0 + dy
      if (x < 0 || y < 0 || x >= cols || y >= rows) continue
      viaB[y * cols + x] |= bit
    }
  }

  const tracks: PcbTrack[] = []
  const vias: Array<{ net: string; cell: number }> = []
  const failures: string[] = []
  const parent = new Int32Array(2 * n)
  const dist = new Int32Array(2 * n)
  const INF = 0x3fffffff
  const VIA_COST = 8

  const groupSegments = (net: string, edges: Set<string>, outTracks: PcbTrack[]): void => {
    const horiz = new Map<string, Array<[number, number]>>()
    const vert = new Map<string, Array<[number, number]>>()
    for (const e of edges) {
      const [layer, cells] = e.split(':')
      const [a, b] = cells.split('-').map(Number)
      const ax = a % cols
      const ay = Math.floor(a / cols)
      const bx = b % cols
      const by = Math.floor(b / cols)
      if (ay === by) {
        const key = `${layer}:${ay}`
        const m = horiz.get(key) ?? []
        m.push([Math.min(ax, bx), Math.max(ax, bx)])
        horiz.set(key, m)
      } else {
        const key = `${layer}:${ax}`
        const m = vert.get(key) ?? []
        m.push([Math.min(ay, by), Math.max(ay, by)])
        vert.set(key, m)
      }
    }
    const emitRuns = (map: Map<string, Array<[number, number]>>, horizontal: boolean): void => {
      for (const [key, segs] of map) {
        const [layerStr, coordStr] = key.split(':')
        const layer = Number(layerStr)
        const coord = Number(coordStr)
        segs.sort((p, q) => p[0] - q[0])
        let runStart: number | null = null
        let runEnd: number | null = null
        const flush = (): void => {
          if (runStart === null || runEnd === null) return
          if (horizontal) {
            outTracks.push({ net, layerId: layer, x1: runStart * G, y1: coord * G, x2: runEnd * G, y2: coord * G, width: TRACK_WIDTH })
          } else {
            outTracks.push({ net, layerId: layer, x1: coord * G, y1: runStart * G, x2: coord * G, y2: runEnd * G, width: TRACK_WIDTH })
          }
          runStart = null
          runEnd = null
        }
        for (const [s, t] of segs) {
          if (runStart === null) {
            runStart = s
            runEnd = t
          } else if (s <= runEnd!) {
            runEnd = Math.max(runEnd!, t)
          } else {
            flush()
            runStart = s
            runEnd = t
          }
        }
        flush()
      }
    }
    emitRuns(horiz, true)
    emitRuns(vert, false)
  }

  const routeNet = (net: string): void => {
    const bit = 1 << netId.get(net)!
    const pads = padList.filter(p => p.net === net).map(p => ({ ...p, cell: clampCell(p.cx, p.cy) }))
    if (pads.length < 2) return
    const tree = new Set<number>()
    tree.add(pads[0].cell) // layer 1 state = 0*n + cell
    const edges = new Set<string>()
    for (let pi = 1; pi < pads.length; pi++) {
      const targetCell = pads[pi].cell
      if (tree.has(targetCell)) continue
      parent.fill(-1)
      dist.fill(INF)
      const heapS: number[] = []
      const heapC: number[] = []
      const push = (cost: number, state: number): void => {
        let i = heapS.length
        heapS.push(state)
        heapC.push(cost)
        while (i > 0) {
          const p = (i - 1) >> 1
          if (heapC[p] <= heapC[i]) break
          const ts = heapS[p]
          const tc = heapC[p]
          heapS[p] = heapS[i]
          heapC[p] = heapC[i]
          heapS[i] = ts
          heapC[i] = tc
          i = p
        }
      }
      const pop = (): [number, number] => {
        const s = heapS[0]
        const c = heapC[0]
        const last = heapS.length - 1
        if (last > 0) {
          heapS[0] = heapS[last]
          heapC[0] = heapC[last]
        }
        heapS.pop()
        heapC.pop()
        const len = heapS.length
        if (len > 1) {
          let i = 0
          for (;;) {
            const l = i * 2 + 1
            const r = l + 1
            let m = i
            if (l < len && heapC[l] < heapC[m]) m = l
            if (r < len && heapC[r] < heapC[m]) m = r
            if (m === i) break
            const ts = heapS[m]
            const tc = heapC[m]
            heapS[m] = heapS[i]
            heapC[m] = heapC[i]
            heapS[i] = ts
            heapC[i] = tc
            i = m
          }
        }
        return [s, c]
      }
      const start = targetCell
      dist[start] = 0
      push(0, start)
      let found = -1
      while (heapS.length > 0) {
        const [s, c] = pop()
        if (c !== dist[s]) continue
        const layer = s >= n ? 2 : 1
        const cell = s % n
        if (tree.has(s)) {
          found = s
          break
        }
        const gx = cell % cols
        const gy = Math.floor(cell / cols)
        const nb: Array<[number, boolean]> = []
        if (gx > 0) nb.push([cell - 1, true])
        if (gx < cols - 1) nb.push([cell + 1, true])
        if (gy > 0) nb.push([cell - cols, false])
        if (gy < rows - 1) nb.push([cell + cols, false])
        const block = layer === 1 ? cellB1 : cellB2
        for (const [nc, horizontal] of nb) {
          if ((block[nc] & ~bit) !== 0) continue
          const ns = (layer === 2 ? n : 0) + nc
          // 顶层偏好竖走、底层偏好横走，减少同层交叉
          const step = layer === 1 ? (horizontal ? 3 : 1) : horizontal ? 1 : 3
          if (c + step < dist[ns]) {
            dist[ns] = c + step
            parent[ns] = s
            push(c + step, ns)
          }
        }
        if ((viaB[cell] & ~bit) === 0 && !viaNoPad[cell]) {
          const ns = (layer === 1 ? n : 0) + cell
          if (c + VIA_COST < dist[ns]) {
            dist[ns] = c + VIA_COST
            parent[ns] = s
            push(c + VIA_COST, ns)
          }
        }
      }
      if (found < 0) {
        failures.push(`${net}: cannot reach ${pads[pi].ref}.${pads[pi].num}`)
        continue
      }
      let cur = found
      while (cur >= 0) {
        const prev = parent[cur]
        if (prev === -1) {
          tree.add(cur)
          break
        }
        const curLayer = cur >= n ? 2 : 1
        const prevLayer = prev >= n ? 2 : 1
        const curCell = cur % n
        const prevCell = prev % n
        if (curLayer === prevLayer) {
          edges.add(`${curLayer}:${Math.min(curCell, prevCell)}-${Math.max(curCell, prevCell)}`)
        } else {
          vias.push({ net, cell: curCell })
          markVia(curCell, bit)
        }
        tree.add(cur)
        cur = prev
      }
      for (const s of tree) {
        const l = s >= n ? 2 : 1
        markTrack(l, s % n, bit)
      }
    }
    groupSegments(net, edges, tracks)
  }

  const netOrder = [...netNames].sort((a, b) => design.nets[a].length - design.nets[b].length)
  for (const net of netOrder) routeNet(net)

  const viaSeen = new Set<string>()
  const finalVias: PcbVia[] = []
  for (const v of vias) {
    const k = `${v.net}:${v.cell}`
    if (viaSeen.has(k)) continue
    viaSeen.add(k)
    const gx = v.cell % cols
    const gy = Math.floor(v.cell / cols)
    finalVias.push({ net: v.net, x: gx * G, y: gy * G, hole: VIA_HOLE, dia: VIA_DIA })
  }
  return { tracks, vias: finalVias, failures }
}
```

- [ ] **Step 2: 在 `test/pcb.test.ts` 追加布线器测试**

```ts
import { PCB_GRID, routeNets, TRACK_WIDTH, VIA_DIA, VIA_HOLE } from '../src/pcb/router.ts'
import { CASE1_BOARD } from '../src/pcb/layout.ts'

test('routeNets：用例 1 全部网络布通且确定性', () => {
  const d = resolveDesign('case1', case1(), CASE1_TEMPLATES)
  const pl = defaultPlacement(d)
  const a = routeNets(d, pl, CASE1_BOARD.w, CASE1_BOARD.h)
  const b = routeNets(d, pl, CASE1_BOARD.w, CASE1_BOARD.h)
  assert.deepEqual(a.failures, [])
  assert.deepEqual(a, b)
  assert.ok(a.tracks.length > 0 && a.vias.length > 0)
  for (const t of a.tracks) {
    assert.ok(t.layerId === 1 || t.layerId === 2)
    assert.equal(t.width, TRACK_WIDTH)
    for (const v of [t.x1, t.y1, t.x2, t.y2]) assert.equal(v % PCB_GRID, 0)
    assert.ok(t.x1 !== t.x2 || t.y1 !== t.y2, 'no zero-length track')
    assert.ok(t.x1 === t.x2 || t.y1 === t.y2, 'orthogonal track')
    assert.ok(d.nets[t.net], `track net ${t.net} exists`)
  }
  for (const v of a.vias) {
    assert.equal(v.hole, VIA_HOLE)
    assert.equal(v.dia, VIA_DIA)
    assert.equal(v.x % PCB_GRID, 0)
    assert.equal(v.y % PCB_GRID, 0)
    assert.ok(d.nets[v.net])
  }
  // 每个网络都有走线经过（单焊盘网络不存在）
  const netsInTracks = new Set(a.tracks.map(t => t.net))
  for (const net of Object.keys(d.nets)) assert.ok(netsInTracks.has(net), `net ${net} routed`)
})
```

- [ ] **Step 3: 运行测试**

Run: `node --test "packages/eda-engine/test/*.test.ts"`
Expected: 全 PASS，新增 2 个测试通过；`failures` 为空。

- [ ] **Step 4: 提交**

```bash
git add packages/eda-engine/src/pcb/router.ts packages/eda-engine/test/pcb.test.ts
git commit -m "feat(pcb): 双层网格迷宫布线器（用例 1 全网络布通）"
```

---

### Task 3: PCB 记录写出器（`pcb/emit.ts` + 导出 + 测试）

**Files:**
- Create: `packages/eda-engine/src/pcb/emit.ts`
- Modify: `packages/eda-engine/src/index.ts`
- Test: `packages/eda-engine/test/pcb.test.ts`（追加）

**Interfaces:**
- Consumes: Task 1/2 的 `getLibDevice`、`footprintPads`、`patchLibCanvas`、`defaultPlacement`、`CASE1_BOARD`、`Placement`、`routeNets`；`createIdGen`、`docHead`、`DocRecord`、`Design`。
- Produces: `emitPcb(design: Design, opts?: EmitPcbOptions): DocRecord[]`；`EmitPcbOptions { pcbUuid?; boardUuid?; title?; placement?; boardW?; boardH? }`。默认 `pcbUuid`/`boardUuid` 由 `createIdGen('pcb-uuid:'+design.name)` / `'pcb-board-uuid:'+design.name` 派生；`boardW/boardH` 默认 `CASE1_BOARD.w/h`（6000/4000）；`placement` 默认 `defaultPlacement(design)`；布线失败抛错。

- [ ] **Step 1: 写 `packages/eda-engine/src/pcb/emit.ts`**

```ts
import { createIdGen } from '../ids.ts'
import { docHead, type DocRecord } from '../records.ts'
import type { Design } from '../types.ts'
import { footprintPads, getLibDevice, patchLibCanvas } from './lib.ts'
import { CASE1_BOARD, defaultPlacement, type Placement } from './layout.ts'
import { routeNets } from './router.ts'

export interface EmitPcbOptions {
  pcbUuid?: string
  boardUuid?: string
  title?: string
  placement?: Record<string, Placement>
  boardW?: number
  boardH?: number
}

export function emitPcb(design: Design, opts: EmitPcbOptions = {}): DocRecord[] {
  const deriveUuid = (tag: string): string => createIdGen(`pcb-uuid:${design.name}:${tag}`)()
  const pcbUuid = opts.pcbUuid ?? deriveUuid('pcb')
  const boardUuid = opts.boardUuid ?? deriveUuid('board')
  const title = opts.title ?? design.name
  const boardW = opts.boardW ?? CASE1_BOARD.w
  const boardH = opts.boardH ?? CASE1_BOARD.h
  const placement = opts.placement ?? defaultPlacement(design)
  const idGen = createIdGen(`pcb:${design.name}`)

  const records: DocRecord[] = []
  const usedDevices: string[] = []
  for (const part of design.parts) {
    if (!usedDevices.includes(part.device)) usedDevices.push(part.device)
  }
  for (const key of usedDevices) {
    const dev = getLibDevice(key)
    records.push(
      ...dev.docs.symbol.records.map(patchLibCanvas),
      ...dev.docs.device.records.map(patchLibCanvas),
      ...dev.docs.footprint.records.map(patchLibCanvas),
    )
  }

  records.push(docHead({ docType: 'PCB', uuid: pcbUuid }))
  records.push({ type: 'META', id: 'META', payload: { title, parent: '', source: '', board: boardUuid, zIndex: null } })
  records.push({
    type: 'CANVAS',
    id: 'CANVAS',
    payload: {
      originX: 0,
      originY: 0,
      unit: 'mil',
      gridXSize: 5,
      gridYSize: 5,
      snapXSize: 5,
      snapYSize: 5,
      altSnapXSize: 1,
      altSnapYSize: 1,
      gridType: 'GRID',
      multiGridType: 'NONE',
      multiGridRatio: 5,
      highlightValue: 0.5,
      layerBrightness: 'NORMAL',
    },
  })
  records.push({ type: 'BOARD', id: 'BOARD', payload: { path: [['R', 0, 0, boardW, boardH, 0, 0]] } })

  let nextZ = 1
  for (const [idx, part] of design.parts.entries()) {
    const pos = placement[part.ref]
    if (!pos) throw new Error(`no placement for ${part.ref}`)
    const x = pos.x
    const y = pos.y
    const angle = pos.angle ?? 0
    const dev = getLibDevice(part.device)
    const compId = idGen()
    const pads = footprintPads(part.device)
    const pinSwapInfo: Record<string, { pinClass: string; differentialPairClass: string }> = {}
    for (const pad of pads) pinSwapInfo[`${compId}${pad.padId}`] = { pinClass: '', differentialPairClass: '' }
    records.push({
      type: 'COMPONENT',
      id: compId,
      payload: {
        partitionId: '',
        groupId: 0,
        layerId: 1,
        x,
        y,
        angle,
        attrs: {
          'Reuse Block': '',
          'Group ID': '',
          'Channel ID': `$1I${idx + 1}`,
          'Unique ID': `gge${idx + 1}`,
          DeviceName: JSON.stringify({ name: dev.deviceName, source: '', uuid: dev.deviceUuid }),
        },
        locked: false,
        zIndex: -1,
        specialColor: null,
        pinSwap: false,
        pinSwapInfo,
        footprintPrimitives: true,
      },
    })
    const attrBase = {
      partitionId: '',
      groupID: 0,
      parentId: compId,
      layerId: 3,
      keyVisible: false,
      valueVisible: false,
      fontFamily: 'default',
      fontSize: 45,
      strokeWidth: 6,
      bold: 0,
      italic: 0,
      origin: 'LEFT_BOTTOM',
      angle: 0,
      reverse: false,
      expansion: 0,
      mirror: false,
      locked: false,
      specialColor: null,
    }
    records.push({
      type: 'ATTR',
      id: idGen(),
      payload: { ...attrBase, key: 'Footprint', value: dev.footprintUuid, zIndex: nextZ++, x: null, y: null },
    })
    records.push({
      type: 'ATTR',
      id: idGen(),
      payload: { ...attrBase, key: 'Device', value: dev.deviceUuid, zIndex: nextZ++, x: null, y: null },
    })
    records.push({
      type: 'ATTR',
      id: idGen(),
      payload: { ...attrBase, key: 'Designator', value: part.ref, valueVisible: true, zIndex: nextZ++, x: x - 60, y: y + 40 },
    })
    records.push({
      type: 'ATTR',
      id: idGen(),
      payload: { ...attrBase, key: 'Value', value: part.value, valueVisible: true, zIndex: nextZ++, x: x + 60, y: y + 40 },
    })
    for (const pad of pads) {
      const net = part.pins[pad.padNumber] ?? ''
      records.push({
        type: 'PAD_NET',
        id: JSON.stringify(['PAD_NET', compId, pad.padNumber, pad.padId]),
        payload: { partitionId: '', padNet: net, padLen: null, propagationDelay: null, attrsMap: {} },
      })
    }
  }

  const routed = routeNets(design, placement, boardW, boardH)
  if (routed.failures.length > 0) throw new Error(`pcb routing failed: ${routed.failures.join('; ')}`)
  for (const t of routed.tracks) {
    records.push({
      type: 'LINE',
      id: idGen(),
      payload: {
        partitionId: '',
        groupId: 0,
        netName: t.net,
        layerId: t.layerId,
        startX: t.x1,
        startY: t.y1,
        endX: t.x2,
        endY: t.y2,
        width: t.width,
        locked: false,
        zIndex: -1,
      },
    })
  }
  for (const v of routed.vias) {
    records.push({
      type: 'VIA',
      id: idGen(),
      payload: {
        partitionId: '',
        groupId: 0,
        netName: v.net,
        ruleName: '',
        centerX: v.x,
        centerY: v.y,
        holeDiameter: v.hole,
        viaDiameter: v.dia,
        viaType: 'NORMAL',
        topSolderExpansion: null,
        bottomSolderExpansion: null,
        locked: false,
        unusedInnerLayers: [],
        propagationDelay: 0,
      },
    })
  }
  return records
}
```

- [ ] **Step 2: `packages/eda-engine/src/index.ts` 追加导出**

```ts
export { emitPcb, type EmitPcbOptions } from './pcb/emit.ts'
export { CASE1_BOARD, CASE1_PLACEMENT, type Placement } from './pcb/layout.ts'
```

- [ ] **Step 3: 在 `test/pcb.test.ts` 追加 emit 测试**

```ts
import { emitPcb, type DocRecord } from '../src/index.ts'

function pcbRecords(records: DocRecord[]) {
  const start = records.findIndex(r => r.type === 'DOCHEAD' && (r.payload as any).docType === 'PCB')
  return { embedded: records.slice(0, start), own: records.slice(start) }
}

test('emitPcb：记录完整、PAD_NET 与 Design 一致、确定性', () => {
  const d = resolveDesign('case1', case1(), CASE1_TEMPLATES)
  const opts = { pcbUuid: '31fcc6617aca97ff', boardUuid: 'b928e3404d112d89', title: 'PCB1' }
  const a = emitPcb(d, opts)
  const b = emitPcb(d, opts)
  assert.deepEqual(a, b)

  const { embedded, own } = pcbRecords(a)
  assert.equal(embedded.filter(r => r.type === 'DOCHEAD').length, 24, '8 devices x 3 docs embedded')
  assert.equal(embedded[0].type, 'DOCHEAD')
  const head = own[0].payload as any
  assert.equal(head.docType, 'PCB')
  assert.equal(head.uuid, '31fcc6617aca97ff')
  const meta = own.find(r => r.type === 'META')!.payload as any
  assert.equal(meta.board, 'b928e3404d112d89')
  assert.equal(meta.title, 'PCB1')
  const board = own.find(r => r.type === 'BOARD')!.payload as any
  assert.deepEqual(board.path, [['R', 0, 0, 6000, 4000, 0, 0]])

  const comps = own.filter(r => r.type === 'COMPONENT')
  assert.equal(comps.length, 16)
  const compIds = new Set(comps.map(c => c.id!))
  assert.equal(compIds.size, 16)
  for (const c of comps) {
    const p = c.payload as any
    assert.equal(p.layerId, 1)
    assert.ok(p.attrs['Unique ID'])
    assert.ok(p.attrs['Channel ID'])
    const devName = JSON.parse(p.attrs.DeviceName)
    assert.ok(devName.uuid && devName.name)
  }

  const attrs = own.filter(r => r.type === 'ATTR')
  assert.equal(attrs.length, 16 * 4)
  for (const id of compIds) {
    const mine = attrs.filter(r => (r.payload as any).parentId === id).map(r => (r.payload as any).key).sort()
    assert.deepEqual(mine, ['Designator', 'Device', 'Footprint', 'Value'])
  }
  for (const part of d.parts) {
    const da = attrs.find(r => (r.payload as any).parentId && (r.payload as any).key === 'Designator' && (r.payload as any).value === part.ref)
    assert.ok(da, `Designator ${part.ref}`)
    const va = attrs.find(r => (r.payload as any).parentId === (da!.payload as any).parentId && (r.payload as any).key === 'Value')
    assert.equal((va!.payload as any).value, part.value)
  }

  const padNets = own.filter(r => r.type === 'PAD_NET')
  const expectedPads = d.parts.reduce((n, p) => n + footprintPads(p.device).length, 0)
  assert.equal(padNets.length, expectedPads)
  // 精确核对每个焊盘的 padNet（id 的 JSON 数组形状）
  for (const part of d.parts) {
    const compId = (attrs.find(r => (r.payload as any).key === 'Designator' && (r.payload as any).value === part.ref)!.payload as any).parentId as string
    for (const pad of footprintPads(part.device)) {
      const id = JSON.stringify(['PAD_NET', compId, pad.padNumber, pad.padId])
      const rec = padNets.find(r => r.id === id)
      assert.ok(rec, `PAD_NET for ${part.ref}.${pad.padNumber}`)
      assert.equal((rec!.payload as any).padNet, part.pins[pad.padNumber] ?? '')
    }
  }

  const lines = own.filter(r => r.type === 'LINE')
  const vias = own.filter(r => r.type === 'VIA')
  assert.ok(lines.length > 0 && vias.length > 0)
  for (const l of lines) {
    const p = l.payload as any
    assert.equal(p.width, 10)
    assert.ok(p.layerId === 1 || p.layerId === 2)
    assert.ok(d.nets[p.netName], `LINE net ${p.netName}`)
    for (const v of [p.startX, p.startY, p.endX, p.endY]) assert.equal(v % 10, 0)
    assert.ok(!(p.startX === p.endX && p.startY === p.endY))
  }
  for (const v of vias) {
    const p = v.payload as any
    assert.equal(p.holeDiameter, 12)
    assert.equal(p.viaDiameter, 24)
    assert.equal(p.viaType, 'NORMAL')
    assert.ok(d.nets[p.netName], `VIA net ${p.netName}`)
  }
})
```

- [ ] **Step 4: 运行全部测试**

Run: `node --test "packages/*/test/*.test.ts"`
Expected: 全 PASS（原 43 + 新增 3）。

- [ ] **Step 5: 提交**

```bash
git add packages/eda-engine/src/pcb/emit.ts packages/eda-engine/src/index.ts packages/eda-engine/test/pcb.test.ts
git commit -m "feat(pcb): 用例 1 PCB 记录写出器（内嵌库/布局/走线/PAD_NET）"
```

---

### Task 4: 真实无头验证脚本（`scripts/verify-case1-pcb.mjs`）

**Files:**
- Create: `scripts/verify-case1-pcb.mjs`

**Interfaces:**
- Consumes: Task 3 的 `emitPcb`、既有 `emitSchematic`/`writeProject`/`serializeRecords`/`resolveDesign`/`case1`/`CASE1_TEMPLATES`；`packages/eda-bridge/src/readback.ts` 的 `openProject`/`invokeCodeFile`/`closeSession`。
- Produces: 运行 `node scripts/verify-case1-pcb.mjs` 退出码 0 且打印 `VERIFY_CASE1_PCB_OK`。

- [ ] **Step 1: 写 `scripts/verify-case1-pcb.mjs`**

```js
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeSession, invokeCodeFile, openProject } from '../packages/eda-bridge/src/readback.ts'
import {
  CASE1_TEMPLATES,
  case1,
  emitPcb,
  emitSchematic,
  resolveDesign,
  serializeRecords,
  writeProject,
} from '../packages/eda-engine/src/index.ts'

const bin = process.env.WISH_LCEDA_BIN || 'lceda-pro'
const workDir = mkdtempSync(join(tmpdir(), 'wish-pcb-'))
const outDir = join(workDir, 'out')
const projDir = join(workDir, 'Proj')

function runLceda(args) {
  const res = spawnSync(bin, args, { encoding: 'utf8', timeout: 120000 })
  if (res.error) throw res.error
  return res
}

function validate(file) {
  const val = runLceda(['format', 'validate', '--file', file.replace(/\\/g, '/')])
  if (val.status !== 0) throw new Error(`format validate exited ${val.status}: ${val.stdout}${val.stderr}`)
  const out = JSON.parse(val.stdout)
  assert.equal(out.ok, true, `format validate ok: ${val.stdout.slice(0, 1000)}`)
  const inner = out.value
  const errors = (inner.problems || []).filter(p => String(p.severity).toLowerCase() === 'error')
  assert.equal(errors.length, 0, `validate errors: ${JSON.stringify(errors)}`)
  return { summary: inner.summary, docs: inner.docs }
}

const INVOKE_CODE = (outDirJson) => `const outDir = ${outDirJson};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const res = { drcState: null, drcTotal: null, violations: [], lineCount: null, viaCount: null, compCount: null, pcbNet: null, image: null, errors: [] };
try {
  let pcbs = (await eda.dmt_Pcb.getAllPcbsInfo()) || [];
  const deadline = Date.now() + 20000;
  while (pcbs.length === 0 && Date.now() < deadline) { await sleep(500); pcbs = (await eda.dmt_Pcb.getAllPcbsInfo()) || []; }
  if (pcbs.length === 0) throw new Error('no pcbs');
  const tab = await eda.dmt_EditorControl.openDocument(pcbs[0].uuid);
  await eda.dmt_EditorControl.activateDocument(tab);
  if (!(await eda.dmt_EditorControl.waitForDocumentReady(tab, 15000))) throw new Error('pcb not ready');
  await sleep(1000);
  const lines = (await eda.pcb_PrimitiveLine.getAll()) || [];
  const vias = (await eda.pcb_PrimitiveVia.getAll()) || [];
  const comps = (await eda.pcb_PrimitiveComponent.getAll()) || [];
  res.lineCount = lines.length;
  res.viaCount = vias.length;
  res.compCount = comps.length;
  const drc = await eda.pcb_Drc.checkDetailed();
  res.drcState = drc.state;
  res.drcTotal = drc.totalCount;
  res.violations = (drc.violations || []).slice(0, 20).map(v => ({ ruleName: v.ruleName, errorType: v.errorType, explanation: v.explanation, obj1Type: v.obj1Type }));
  try {
    const nlRaw = await eda.pcb_Net.getNetlist('JLCEDA');
    res.pcbNet = typeof nlRaw === 'string' ? JSON.parse(nlRaw) : nlRaw;
  } catch (e) { res.errors.push('pcbNet: ' + String(e && e.stack ? e.stack : e)); }
  try {
    const img = await eda.dmt_EditorControl.getCurrentRenderedAreaImage(tab);
    if (img) {
      const f = outDir + '/pcb-board.png';
      const saved = await eda.sys_FileSystem.saveFileToFileSystem(f, img);
      res.image = { file: f, size: img.size == null ? null : img.size, saved };
    }
  } catch (e) { res.errors.push('image: ' + String(e && e.stack ? e.stack : e)); }
} catch (e) {
  res.errors.push(String(e && e.stack ? e.stack : e));
}
return JSON.stringify(res);
`

try {
  const design = resolveDesign('case1', case1(), CASE1_TEMPLATES)
  const schematicUuid = 'e29c1d7709c34a2e'
  const sheetUuid = 'ea6d0c40a1576515'
  const pcbUuid = '31fcc6617aca97ff'
  const boardUuid = 'b928e3404d112d89'
  const schRecords = emitSchematic(design, { title: 'case1', schematicUuid, sheetUuid })
  const pcbRecords = emitPcb(design, { pcbUuid, boardUuid, title: 'PCB1' })
  const written = writeProject(projDir, {
    name: 'Proj',
    boardUuid,
    schematicUuid,
    sheetUuid,
    schematicName: 'Schematic1',
    sheetName: 'P1',
    sheetTitle: 'P1',
    schRecords,
    pcbUuid,
    pcbTitle: 'PCB1',
    pcbRecords: serializeRecords(pcbRecords),
  })

  const pcbValidate = validate(written.pcbPath)
  validate(written.sheetPath)

  const expectedLines = pcbRecords.filter(r => r.type === 'LINE').length
  const expectedVias = pcbRecords.filter(r => r.type === 'VIA').length
  assert.ok(expectedLines > 0 && expectedVias > 0, 'generated tracks/vias non-empty')

  const sessionId = await openProject(bin, join(projDir, 'Proj.eprj3'), { timeoutMs: 60000 })
  let res
  const codePath = join(workDir, 'invoke.js')
  try {
    writeFileSync(codePath, INVOKE_CODE(JSON.stringify(outDir)))
    res = await invokeCodeFile(bin, sessionId, codePath, { timeoutMs: 120000 })
  } finally {
    try {
      await closeSession(bin, sessionId)
    } catch {
      // ignore close error, keep original failure
    }
  }
  if (typeof res === 'string') res = JSON.parse(res)
  assert.deepEqual(res.errors, [], `errors: ${res.errors.join(' | ')}`)

  // 1. 走线/过孔被真实加载（不被静默丢弃）
  assert.equal(res.lineCount, expectedLines, `LINE count ${res.lineCount} != ${expectedLines}`)
  assert.equal(res.viaCount, expectedVias, `VIA count ${res.viaCount} != ${expectedVias}`)
  assert.equal(res.compCount, 16, `component count ${res.compCount}`)

  // 2. DRC 归零
  assert.equal(res.drcState, 'passed', `pcb drc state ${res.drcState} total ${res.drcTotal} ${JSON.stringify(res.violations)}`)
  assert.equal(res.drcTotal, 0, `pcb drc total ${res.drcTotal} ${JSON.stringify(res.violations)}`)

  // 3. PCB 网表与 Design 一致（Designator/Value/pinInfoMap）
  const net = res.pcbNet
  assert.ok(net && typeof net === 'object', 'pcb netlist object')
  const byDesignator = new Map()
  for (const c of Object.values(net.components || {})) {
    const d = c && c.props && c.props.Designator
    if (d) byDesignator.set(d, c)
  }
  assert.equal(byDesignator.size, 16, `pcb netlist designators: ${[...byDesignator.keys()].join(',')}`)
  const pinNet = (comp, pin) => {
    const map = comp.pinInfoMap || (comp.props && comp.props.pinInfoMap) || comp.pins
    const entry = map && map[pin]
    if (entry && typeof entry === 'object') return entry.net || ''
    if (typeof entry === 'string') return entry
    return ''
  }
  const mismatches = []
  for (const part of design.parts) {
    const comp = byDesignator.get(part.ref)
    if (!comp) {
      mismatches.push(`${part.ref}: missing`)
      continue
    }
    if (comp.props && comp.props.Value !== undefined && String(comp.props.Value) !== String(part.value)) {
      mismatches.push(`${part.ref}: value want ${part.value} got ${comp.props.Value}`)
    }
    for (const [pin, want] of Object.entries(part.pins)) {
      const got = pinNet(comp, pin)
      if (got !== want) mismatches.push(`${part.ref}.${pin}: want ${want} got "${got}"`)
    }
  }
  assert.deepEqual(mismatches, [], `pcb netlist mismatches: ${mismatches.join('; ')}`)

  // 4. 截图证据
  assert.ok(res.image && res.image.saved, 'pcb screenshot saved')
  assert.ok(existsSync(res.image.file), 'pcb screenshot exists')
  const imgSize = statSync(res.image.file).size
  assert.ok(imgSize > 0, 'pcb screenshot non-empty')
  assert.equal(readFileSync(res.image.file).subarray(0, 4).toString('hex'), '89504e47', 'png signature')

  // 5. 无残留 alive 会话
  const sess = runLceda(['session', 'list'])
  const sessOut = JSON.parse(sess.stdout)
  const sessAll = Array.isArray(sessOut.value) ? sessOut.value : Array.isArray(sessOut) ? sessOut : []
  const alive = sessAll.filter(s => s && s.status !== 'closed')
  assert.equal(alive.length, 0, `no alive sessions: ${JSON.stringify(alive)}`)

  console.log(JSON.stringify({
    validate: pcbValidate,
    lines: res.lineCount,
    vias: res.viaCount,
    comps: res.compCount,
    drc: { state: res.drcState, total: res.drcTotal },
    designators: [...byDesignator.keys()].sort(),
    image: { size: imgSize },
  }, null, 2))
  console.log('VERIFY_CASE1_PCB_OK')
} finally {
  rmSync(workDir, { recursive: true, force: true })
}
```

- [ ] **Step 2: 运行真实无头验证**

Run: `node scripts/verify-case1-pcb.mjs`
Expected: exit 0，输出 `VERIFY_CASE1_PCB_OK`，`drc: {"state":"passed","total":0}`，`validate.summary.error === 0`，`lines/vias` 与生成数一致（原型约 81/48，可接受不同但必须一致）。若失败，用真实输出定位（常见：`PAD_NET` 网名与原理图不一致 → Netlist Error；障碍漏标记 → Safe Spacing），修 `router.ts`/`emit.ts` 后重跑。

- [ ] **Step 3: 全量测试**

Run: `node --test "packages/*/test/*.test.ts"`
Expected: 全 PASS。

- [ ] **Step 4: 提交**

```bash
git add scripts/verify-case1-pcb.mjs
git commit -m "test(pcb): 用例 1 PCB 无头回读验证（DRC 0 + 网表一致）"
```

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

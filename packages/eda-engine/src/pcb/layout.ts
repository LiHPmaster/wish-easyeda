import type { Design } from '../types.ts'
import { getLibDevice } from './lib.ts'

export interface Placement {
  x: number
  y: number
  angle?: number
}

export interface Box {
  x1: number
  y1: number
  x2: number
  y2: number
}

export const CASE1_BOARD = { w: 3300, h: 2200 }

// 用例 1 分区布局（mil，angle=0）：左缘 USB-C 输入，右侧 TP4056 充电与电池接口，
// 右下方 555 振荡与 LED；功能块内元件贴近对应引脚，走线短直。
export const CASE1_PLACEMENT: Record<string, Placement> = {
  J1: { x: 360, y: 420 },
  R1: { x: 310, y: 750 },
  R2: { x: 450, y: 1020 },
  U1: { x: 1080, y: 1120 },
  R3: { x: 960, y: 820 },
  C1: { x: 1200, y: 760 },
  C2: { x: 1330, y: 1400 },
  J2: { x: 1650, y: 1180 },
  U2: { x: 2400, y: 1200 },
  R4: { x: 2110, y: 1340 },
  R5: { x: 2200, y: 1600 },
  C3: { x: 2320, y: 830 },
  C4: { x: 2700, y: 1340 },
  C5: { x: 2530, y: 830 },
  R6: { x: 2740, y: 950 },
  D1: { x: 3030, y: 950 },
}

export const PCB_ATTR_FONT_SIZE = 60
export const PCB_ATTR_FRAME_GAP = 18
export const PCB_ATTR_LINE_GAP = 6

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
  if (q === 90) return [-y + 0, x]
  if (q === 180) return [-x + 0, -y + 0]
  if (q === 270) return [y, -x + 0]
  const a = (angle * Math.PI) / 180
  return [x * Math.cos(a) - y * Math.sin(a) + 0, x * Math.sin(a) + y * Math.cos(a) + 0]
}

/** 位号/值丝印近似宽度：ASCII 按 0.74×字号（实测 lceda-pro 字宽），中文按字号 */
export function pcbTextWidth(text: string, fontSize: number): number {
  let w = 0
  for (const ch of text) w += ch.codePointAt(0)! > 0x2e80 ? fontSize : fontSize * 0.74
  return w
}

/** 封装外框（局部坐标）：焊盘与顶层丝印图形的最小/最大范围 */
export function footprintFrame(deviceKey: string): Box {
  const fp = getLibDevice(deviceKey).docs.footprint.records
  let x1 = Infinity
  let y1 = Infinity
  let x2 = -Infinity
  let y2 = -Infinity
  const add = (x: number, y: number): void => {
    x1 = Math.min(x1, x)
    y1 = Math.min(y1, y)
    x2 = Math.max(x2, x)
    y2 = Math.max(y2, y)
  }
  for (const r of fp) {
    const p = (r.payload ?? {}) as Record<string, unknown>
    if (r.type === 'PAD') {
      const dp = (p.defaultPad ?? {}) as Record<string, unknown>
      const cx = Number(p.centerX)
      const cy = Number(p.centerY)
      const w = Number(dp.width ?? 0)
      const h = Number(dp.height ?? 0)
      add(cx - w / 2, cy - h / 2)
      add(cx + w / 2, cy + h / 2)
    } else if ((r.type === 'POLY' || r.type === 'FILL') && Number(p.layerId) === 3) {
      const path = (p.path ?? []) as unknown[]
      let i = 0
      while (i < path.length) {
        const tok = path[i]
        if (typeof tok === 'number') {
          if (typeof path[i + 1] === 'number') {
            add(tok, path[i + 1] as number)
            i += 2
          } else {
            i += 1
          }
        } else if (tok === 'L') {
          i += 1
          while (typeof path[i] === 'number' && typeof path[i + 1] === 'number') {
            add(path[i] as number, path[i + 1] as number)
            i += 2
          }
        } else if (tok === 'ARC') {
          i += 2
          if (typeof path[i] === 'number' && typeof path[i + 1] === 'number') {
            add(path[i] as number, path[i + 1] as number)
            i += 2
          } else {
            i += 1
          }
        } else if (tok === 'CIRCLE') {
          const cx = Number(path[i + 1])
          const cy = Number(path[i + 2])
          const rad = Number(path[i + 3])
          add(cx - rad, cy - rad)
          add(cx + rad, cy + rad)
          i += 4
        } else {
          i += 1
        }
      }
    }
  }
  return { x1, y1, x2, y2 }
}

export function worldFrame(deviceKey: string, pos: Placement): Box {
  const f = footprintFrame(deviceKey)
  const angle = pos.angle ?? 0
  const corners: Array<[number, number]> = [
    [f.x1, f.y1],
    [f.x1, f.y2],
    [f.x2, f.y1],
    [f.x2, f.y2],
  ]
  const xs: number[] = []
  const ys: number[] = []
  for (const [x, y] of corners) {
    const [rx, ry] = rotatePoint(x, y, angle)
    xs.push(pos.x + rx)
    ys.push(pos.y + ry)
  }
  return { x1: Math.min(...xs), y1: Math.min(...ys), x2: Math.max(...xs), y2: Math.max(...ys) }
}

export interface SilkTextPlacement {
  designator: { x: number; y: number }
  value: { x: number; y: number }
  designatorBox: Box
  valueBox: Box
}

// 默认标注在元件上方；底部元件放下方、板边连接器放右侧，避开上方走线通道
export const SILK_TEXT_SIDE: Record<string, 'above' | 'below' | 'right'> = {
  J1: 'right',
  R3: 'below',
  C1: 'right',
  C3: 'below',
  C5: 'below',
  R6: 'below',
  D1: 'below',
}

/** 位号与值两行横排正立放在元件外框外侧 */
export function silkTextPlacement(deviceKey: string, ref: string, value: string, pos: Placement): SilkTextPlacement {
  const frame = worldFrame(deviceKey, pos)
  const fs = PCB_ATTR_FONT_SIZE
  const lineH = fs * 1.2
  const desW = pcbTextWidth(ref, fs)
  const valW = pcbTextWidth(value, fs)
  const side = SILK_TEXT_SIDE[ref] ?? 'above'
  let des: { x: number; y: number }
  let val: { x: number; y: number }
  if (side === 'below') {
    const valY = frame.y1 - PCB_ATTR_FRAME_GAP - lineH
    const desY = valY - PCB_ATTR_LINE_GAP - lineH
    des = { x: pos.x - desW / 2, y: desY }
    val = { x: pos.x - valW / 2, y: valY }
  } else if (side === 'right') {
    const top = pos.y + lineH + PCB_ATTR_LINE_GAP / 2
    des = { x: frame.x2 + PCB_ATTR_FRAME_GAP + 10, y: top - lineH }
    val = { x: frame.x2 + PCB_ATTR_FRAME_GAP + 10, y: top - lineH - PCB_ATTR_LINE_GAP - lineH }
  } else {
    const desY = frame.y2 + PCB_ATTR_FRAME_GAP
    const valY = desY + lineH + PCB_ATTR_LINE_GAP
    des = { x: pos.x - desW / 2, y: desY }
    val = { x: pos.x - valW / 2, y: valY }
  }
  return {
    designator: des,
    value: val,
    designatorBox: { x1: des.x, y1: des.y, x2: des.x + desW, y2: des.y + lineH },
    valueBox: { x1: val.x, y1: val.y, x2: val.x + valW, y2: val.y + lineH },
  }
}

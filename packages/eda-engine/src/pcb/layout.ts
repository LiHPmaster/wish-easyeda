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
  if (q === 90) return [-y + 0, x]
  if (q === 180) return [-x + 0, -y + 0]
  if (q === 270) return [y, -x + 0]
  const a = (angle * Math.PI) / 180
  return [x * Math.cos(a) - y * Math.sin(a) + 0, x * Math.sin(a) + y * Math.cos(a) + 0]
}

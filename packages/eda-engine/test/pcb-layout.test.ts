import { test } from 'node:test'
import assert from 'node:assert/strict'
import { footprintPads } from '../src/pcb/lib.ts'
import {
  CASE1_BOARD,
  PCB_ATTR_FONT_SIZE,
  defaultPlacement,
  footprintFrame,
  pcbTextWidth,
  rotatePoint,
  silkTextPlacement,
  worldFrame,
} from '../src/pcb/layout.ts'
import { routeNets } from '../src/pcb/router.ts'
import { CASE1_TEMPLATES, case1, emitPcb, resolveDesign } from '../src/index.ts'

type Box = { x1: number; y1: number; x2: number; y2: number }

function overlap(a: Box, b: Box): boolean {
  return a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2
}

function padBoxes(part: { device: string; ref: string }, pos: { x: number; y: number; angle?: number }): Array<{ ref: string; num: string; box: Box }> {
  const angle = pos.angle ?? 0
  const swapped = Math.abs(((Math.round(angle) % 180) + 180) % 180) === 90
  return footprintPads(part.device).map(pad => {
    const [ox, oy] = rotatePoint(pad.centerX, pad.centerY, angle)
    const w = swapped ? pad.height : pad.width
    const h = swapped ? pad.width : pad.height
    const cx = pos.x + ox
    const cy = pos.y + oy
    return {
      ref: part.ref,
      num: pad.padNumber,
      box: { x1: cx - w / 2, y1: cy - h / 2, x2: cx + w / 2, y2: cy + h / 2 },
    }
  })
}

const BLOCKS: Record<string, string[]> = {
  usb: ['J1', 'R1', 'R2'],
  charger: ['U1', 'R3', 'C1', 'C2'],
  battery: ['J2'],
  osc: ['U2', 'R4', 'R5', 'C3', 'C4', 'C5', 'R6'],
  led: ['D1'],
}

test('PCB 布局：板框贴合内容，元件与焊盘在板内且留 ≥100 mil 边距', () => {
  const d = resolveDesign('case1', case1(), CASE1_TEMPLATES)
  const pl = defaultPlacement(d)
  assert.ok(CASE1_BOARD.w >= 3000 && CASE1_BOARD.w <= 4200, `board width ${CASE1_BOARD.w}`)
  assert.ok(CASE1_BOARD.h >= 2200 && CASE1_BOARD.h <= 3200, `board height ${CASE1_BOARD.h}`)

  for (const part of d.parts) {
    const pos = pl[part.ref]
    const frame = worldFrame(part.device, pos)
    assert.ok(frame.x1 >= 100, `${part.ref} frame x1 ${frame.x1}`)
    assert.ok(frame.y1 >= 100, `${part.ref} frame y1 ${frame.y1}`)
    assert.ok(frame.x2 <= CASE1_BOARD.w - 100, `${part.ref} frame x2 ${frame.x2}`)
    assert.ok(frame.y2 <= CASE1_BOARD.h - 100, `${part.ref} frame y2 ${frame.y2}`)
    for (const pad of padBoxes(part, pos)) {
      assert.ok(pad.box.x1 >= 100, `${part.ref}.${pad.num} pad x1 ${pad.box.x1}`)
      assert.ok(pad.box.y1 >= 100, `${part.ref}.${pad.num} pad y1 ${pad.box.y1}`)
      assert.ok(pad.box.x2 <= CASE1_BOARD.w - 100, `${part.ref}.${pad.num} pad x2 ${pad.box.x2}`)
      assert.ok(pad.box.y2 <= CASE1_BOARD.h - 100, `${part.ref}.${pad.num} pad y2 ${pad.box.y2}`)
    }
  }
})

test('PCB 布局：元件外框不重叠、分块紧凑、整体覆盖率 ≥50%', () => {
  const d = resolveDesign('case1', case1(), CASE1_TEMPLATES)
  const pl = defaultPlacement(d)
  const frames = new Map(d.parts.map(part => [part.ref, worldFrame(part.device, pl[part.ref])]))
  const refs = d.parts.map(part => part.ref)
  for (let i = 0; i < refs.length; i++) {
    for (let j = i + 1; j < refs.length; j++) {
      const a = frames.get(refs[i])!
      const b = frames.get(refs[j])!
      assert.ok(!overlap(a, b), `frame overlap ${refs[i]} vs ${refs[j]}`)
    }
  }
  for (const [name, members] of Object.entries(BLOCKS)) {
    for (let i = 0; i < members.length; i++) {
      for (let j = i + 1; j < members.length; j++) {
        const a = pl[members[i]]
        const b = pl[members[j]]
        const dist = Math.hypot(a.x - b.x, a.y - b.y)
        assert.ok(dist <= 900, `block ${name}: ${members[i]}-${members[j]} center distance ${dist}`)
      }
    }
  }
  const x1 = Math.min(...[...frames.values()].map(f => f.x1))
  const y1 = Math.min(...[...frames.values()].map(f => f.y1))
  const x2 = Math.max(...[...frames.values()].map(f => f.x2))
  const y2 = Math.max(...[...frames.values()].map(f => f.y2))
  assert.ok((x2 - x1) / CASE1_BOARD.w >= 0.5, `content width coverage ${(x2 - x1) / CASE1_BOARD.w}`)
  assert.ok((y2 - y1) / CASE1_BOARD.h >= 0.5, `content height coverage ${(y2 - y1) / CASE1_BOARD.h}`)
})

test('PCB 丝印：位号/值正立大字号、不重叠、不压焊盘、不出板', () => {
  const d = resolveDesign('case1', case1(), CASE1_TEMPLATES)
  const pl = defaultPlacement(d)
  const records = emitPcb(d)
  const start = records.findIndex(r => r.type === 'DOCHEAD' && (r.payload as any).docType === 'PCB')
  const own = records.slice(start)
  const attrs = own.filter(r => r.type === 'ATTR' && ['Designator', 'Value'].includes((r.payload as any).key))
  assert.equal(attrs.length, d.parts.length * 2)

  const texts: Array<{ label: string; box: Box }> = []
  for (const r of attrs) {
    const p = r.payload as any
    assert.equal(p.valueVisible, true, `${p.key} ${p.value} visible`)
    assert.equal(p.angle, 0, `${p.key} ${p.value} angle`)
    assert.ok(p.fontSize >= 60, `${p.key} ${p.value} fontSize ${p.fontSize}`)
    const w = pcbTextWidth(String(p.value), p.fontSize)
    const h = p.fontSize * 1.2
    const box = { x1: p.x, y1: p.y, x2: p.x + w, y2: p.y + h }
    assert.ok(box.x1 >= 0 && box.y1 >= 0 && box.x2 <= CASE1_BOARD.w && box.y2 <= CASE1_BOARD.h, `${p.key} ${p.value} inside board`)
    texts.push({ label: `${p.key}:${p.value}`, box })
  }
  for (let i = 0; i < texts.length; i++) {
    for (let j = i + 1; j < texts.length; j++) {
      assert.ok(!overlap(texts[i].box, texts[j].box), `silk text overlap ${texts[i].label} vs ${texts[j].label}`)
    }
  }
  const pads = d.parts.flatMap(part => padBoxes(part, pl[part.ref]))
  for (const t of texts) {
    for (const pad of pads) {
      assert.ok(!overlap(t.box, pad.box), `silk ${t.label} over pad ${pad.ref}.${pad.num}`)
    }
  }
  for (const part of d.parts) {
    const expected = silkTextPlacement(part.device, part.ref, part.value, pl[part.ref])
    const des = attrs.find(r => (r.payload as any).key === 'Designator' && (r.payload as any).value === part.ref)!
    const val = attrs.find(r => (r.payload as any).key === 'Value' && (r.payload as any).parentId === (des.payload as any).parentId)!
    assert.equal((des.payload as any).x, expected.designator.x)
    assert.equal((des.payload as any).y, expected.designator.y)
    assert.equal((val.payload as any).x, expected.value.x)
    assert.equal((val.payload as any).y, expected.value.y)
    assert.equal((des.payload as any).fontSize, PCB_ATTR_FONT_SIZE)
  }
})

test('PCB 走线：重做布局下布通且最长单段受控', () => {
  const d = resolveDesign('case1', case1(), CASE1_TEMPLATES)
  const pl = defaultPlacement(d)
  const routed = routeNets(d, pl, CASE1_BOARD.w, CASE1_BOARD.h)
  assert.deepEqual(routed.failures, [])
  const longest = Math.max(...routed.tracks.map(t => Math.hypot(t.x2 - t.x1, t.y2 - t.y1)))
  assert.ok(longest <= 1400, `longest track ${longest} <= 1400 mil`)
  assert.ok(routed.tracks.length > 0 && routed.vias.length > 0)
})

test('PCB 封装外框：覆盖焊盘与顶层丝印范围', () => {
  const j1 = footprintFrame('USB-C-16P')
  assert.ok(j1.x1 <= -193 && j1.x2 >= 193 && j1.y1 <= -200 && j1.y2 >= 123)
  const r = footprintFrame('RES-0603')
  assert.ok(r.x1 <= -54 && r.x2 >= 54 && r.y1 <= -26 && r.y2 >= 26)
})

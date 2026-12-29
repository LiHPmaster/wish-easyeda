import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CASE1_TEMPLATES, case1, emitSchematic, resolveDesign, type DocRecord } from '../src/index.ts'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const lib = JSON.parse(fs.readFileSync(path.join(HERE, '../src/lib/lib-docs.json'), 'utf8'))

type Box = { x1: number; y1: number; x2: number; y2: number }

function schRecords(records: DocRecord[]): DocRecord[] {
  const out: DocRecord[] = []
  let inSch = false
  for (const r of records) {
    if (r.type === 'DOCHEAD') inSch = (r.payload as any).docType === 'SCH_PAGE'
    if (inSch) out.push(r)
  }
  return out
}

function textWidth(s: string, fontSize: number): number {
  let w = 0
  for (const ch of s) w += ch.codePointAt(0)! > 0x2e80 ? fontSize : fontSize * 0.65
  return w
}

// 近似文字包围盒（与实现同一约定：宽≈字符数×字号×0.65、中文按字号，高≈字号×1.2）。
// 实测 lceda-pro 渲染 TEXT 的 y 轴与 RECT/LINE/ATTR 相反，标题记录以世界坐标 y = -TEXT.y 参与几何判断。
function textBox(x: number, y: number, align: string, value: string, fontSize: number): Box {
  const w = textWidth(value, fontSize)
  const h = fontSize * 1.2
  const [hAlign, vAlign] = align.split('_') as [string, string]
  let x1 = x
  if (hAlign === 'CENTER') x1 = x - w / 2
  else if (hAlign === 'RIGHT') x1 = x - w
  let y1 = y
  if (vAlign === 'MIDDLE') y1 = y - h / 2
  else if (vAlign === 'TOP') y1 = y - h
  return { x1, y1, x2: x1 + w, y2: y1 + h }
}

function overlap(a: Box, b: Box): boolean {
  return a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2
}

function symbolPins(records: DocRecord[]): Record<string, { x: number; y: number; rotation: number }> {
  const out: Record<string, { x: number; y: number; rotation: number }> = {}
  for (const pin of records) {
    if (pin.type !== 'PIN' || pin.id === undefined) continue
    const attrs = records.filter(r => r.type === 'ATTR' && (r.payload as any).parentId === pin.id)
    const num = attrs.find(a => (a.payload as any).key === 'Pin Number')?.payload as any
    if (!num) continue
    const p = pin.payload as any
    out[String(num.value)] = { x: Number(p.x), y: Number(p.y), rotation: Number(p.rotation ?? 0) }
  }
  return out
}

function pinWorld(comp: any, pin: { x: number; y: number; rotation: number }): { x: number; y: number } {
  const rad = (-comp.rotation * Math.PI) / 180
  const c = Math.round(Math.cos(rad))
  const s = Math.round(Math.sin(rad))
  return { x: comp.x + pin.x * c - pin.y * s, y: comp.y + pin.x * s + pin.y * c }
}

function symbolBBox(records: DocRecord[]): Box {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity
  const add = (x: number, y: number) => {
    x1 = Math.min(x1, x); y1 = Math.min(y1, y); x2 = Math.max(x2, x); y2 = Math.max(y2, y)
  }
  for (const r of records) {
    const p = r.payload as any
    if (!p || typeof p !== 'object') continue
    if (r.type === 'RECT') { add(p.dotX1, p.dotY1); add(p.dotX2, p.dotY2) }
    else if (r.type === 'CIRCLE') { add(p.centerX - p.radius, p.centerY - p.radius); add(p.centerX + p.radius, p.centerY + p.radius) }
    else if (r.type === 'POLY') for (const pt of p.points ?? []) add(pt.x, pt.y)
    else if (r.type === 'PIN') add(p.x, p.y)
  }
  if (!Number.isFinite(x1)) throw new Error('empty symbol bbox')
  return { x1, y1, x2, y2 }
}

test('可读性：字号与正立', () => {
  const design = resolveDesign('case1', case1(), CASE1_TEMPLATES)
  const sch = schRecords(emitSchematic(design))
  const comps = sch.filter(r => r.type === 'COMPONENT')
  assert.equal(comps.length, 16)

  for (const r of sch) {
    if (r.type === 'TEXT' || r.type === 'ATTR') {
      if (r.type === 'ATTR' && !['Designator', 'Value', 'NET'].includes((r.payload as any).key)) continue
      assert.equal((r.payload as any).rotation, 0, `${r.type} ${(r.payload as any).value} rotation 0`)
    }
  }

  for (const c of comps) {
    const attrs = sch.filter(r => r.type === 'ATTR' && (r.payload as any).parentId === c.id)
    const des = attrs.find(a => (a.payload as any).key === 'Designator')!.payload as any
    const val = attrs.find(a => (a.payload as any).key === 'Value')!.payload as any
    assert.equal(des.rotation, 0)
    assert.equal(val.rotation, 0)
    assert.ok(des.fontSize >= 10, `Designator ${des.value} fontSize ${des.fontSize} >= 10`)
    assert.ok(val.fontSize >= 10, `Value ${val.value} fontSize ${val.fontSize} >= 10`)
  }

  const titles = sch.filter(r => r.type === 'TEXT')
  assert.equal(titles.length, design.blocks.length, 'one block title per block')
  for (const t of titles) {
    const p = t.payload as any
    assert.equal(p.rotation, 0)
    assert.ok(p.fontSize >= 14, `title ${p.value} fontSize ${p.fontSize} >= 14`)
  }
})

test('可读性：无隐形网络与网络名可见', () => {
  const design = resolveDesign('case1', case1(), CASE1_TEMPLATES)
  const sch = schRecords(emitSchematic(design))
  const wires = new Map<string, DocRecord>()
  const visibleNets = new Set<string>()
  for (const r of sch) {
    if (r.type === 'WIRE') wires.set(r.id!, r)
    if (r.type === 'ATTR' && (r.payload as any).key === 'NET' && (r.payload as any).valueVisible === true) {
      visibleNets.add((r.payload as any).value)
    }
  }
  assert.ok(wires.size > 0)
  for (const r of sch) {
    if (r.type !== 'ATTR' || (r.payload as any).key !== 'NET') continue
    const p = r.payload as any
    assert.ok(wires.has(p.parentId), 'NET attr parent is WIRE')
    assert.equal(p.valueVisible, true, `wire net ${p.value} has visible label`)
    assert.ok(p.fontSize >= 10, `net label ${p.value} fontSize ${p.fontSize} >= 10`)
  }
  for (const net of Object.keys(design.nets)) {
    assert.ok(visibleNets.has(net), `net ${net} visibly labeled`)
  }
  for (const net of visibleNets) assert.ok(Object.hasOwn(design.nets, net), `labeled net ${net} exists`)
})

test('可读性：文字包围盒互不重叠', () => {
  const design = resolveDesign('case1', case1(), CASE1_TEMPLATES)
  const sch = schRecords(emitSchematic(design))
  const boxes: Array<{ label: string; box: Box }> = []
  for (const r of sch) {
    const p = r.payload as any
    if (r.type === 'TEXT') {
      boxes.push({ label: `TEXT:${p.value}`, box: textBox(p.x, -p.y, p.align, p.value, p.fontSize) })
    } else if (r.type === 'ATTR' && ['Designator', 'Value', 'NET'].includes(p.key) && p.valueVisible) {
      boxes.push({ label: `${p.key}:${p.value}`, box: textBox(p.x, p.y, p.align, p.value, p.fontSize) })
    }
  }
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      assert.ok(
        !overlap(boxes[i].box, boxes[j].box),
        `text overlap: ${boxes[i].label} ${JSON.stringify(boxes[i].box)} vs ${boxes[j].label} ${JSON.stringify(boxes[j].box)}`,
      )
    }
  }
})

test('可读性：分块左到右、间隙与标题位置', () => {
  const design = resolveDesign('case1', case1(), CASE1_TEMPLATES)
  const sch = schRecords(emitSchematic(design))
  const rects = sch.filter(r => r.type === 'RECT').map(r => {
    const p = r.payload as any
    return { x1: Math.min(p.dotX1, p.dotX2), y1: Math.min(p.dotY1, p.dotY2), x2: Math.max(p.dotX1, p.dotX2), y2: Math.max(p.dotY1, p.dotY2) }
  }).sort((a, b) => a.x1 - b.x1)
  assert.equal(rects.length, design.blocks.length, 'one frame per block')
  for (let i = 1; i < rects.length; i++) {
    const gap = rects[i].x1 - rects[i - 1].x2
    assert.ok(gap >= 160, `block gap ${gap} >= 160`)
  }

  const titles = sch.filter(r => r.type === 'TEXT')
    .map(r => {
      const p = r.payload as any
      return { value: p.value, box: textBox(p.x, -p.y, p.align, p.value, p.fontSize) }
    })
    .sort((a, b) => a.box.x1 - b.box.x1)
  assert.equal(titles.length, rects.length)
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i]
    const t = titles[i]
    assert.ok(t.box.x1 >= r.x1 && t.box.x2 <= r.x2, `title ${t.value} inside block horizontally`)
    assert.ok(t.box.y1 >= r.y1 && t.box.y2 <= r.y2, `title ${t.value} inside block vertically`)
    assert.ok(t.box.x1 <= r.x1 + (r.x2 - r.x1) * 0.35, `title ${t.value} at left of block`)
    assert.ok(r.y2 - t.box.y2 <= 80, `title ${t.value} near top of block (${r.y2 - t.box.y2})`)
  }
})

test('可读性：电源与 GND 符号方向', () => {
  const design = resolveDesign('case1', case1(), CASE1_TEMPLATES)
  const sch = schRecords(emitSchematic(design))
  const lines = sch.filter(r => r.type === 'LINE').map(r => r.payload as any)
  const netAttrs = sch.filter(r => r.type === 'ATTR' && (r.payload as any).key === 'NET').map(r => r.payload as any)
  const polys = sch.filter(r => r.type === 'POLY').map(r => (r.payload as any).points as Array<{ x: number; y: number }>)
  const polyCentroid = (pts: Array<{ x: number; y: number }>) => ({
    x: pts.reduce((s, p) => s + p.x, 0) / pts.length,
    y: pts.reduce((s, p) => s + p.y, 0) / pts.length,
  })

  const comps = sch.filter(r => r.type === 'COMPONENT')
  const devByUuid = new Map<string, any>()
  for (const dev of Object.values<any>(lib.devices)) devByUuid.set(dev.deviceUuid, dev)
  const desByComp = new Map<string, string>()
  for (const c of comps) {
    const des = sch.find(r => r.type === 'ATTR' && (r.payload as any).parentId === c.id && (r.payload as any).key === 'Designator')
    desByComp.set(c.id!, (des!.payload as any).value)
  }

  const isPower = (net: string) => /^(V(BUS|BAT|CC|DD|SS)|\+?\d+V\d*|3V3|5V)$/i.test(net)
  let gndCount = 0
  let powerCount = 0
  for (const part of design.parts) {
    const c = comps.find(comp => desByComp.get(comp.id!) === part.ref)!
    const payload = c.payload as any
    const dev = devByUuid.get(JSON.parse(payload.attrs.DeviceName).uuid)
    const pins = symbolPins(dev.docs.symbol.records as DocRecord[])
    const netOfPin = new Map<string, string>()
    for (const [net, refs] of Object.entries(design.nets)) {
      for (const r of refs) if (r.ref === part.ref) netOfPin.set(r.pin, net)
    }
    for (const [pin, net] of netOfPin) {
      if (net !== 'GND' && !isPower(net)) continue
      const world = pinWorld(payload, pins[pin])
      const wire = lines.find(l => (l.startX === world.x && l.startY === world.y) || (l.endX === world.x && l.endY === world.y))
      assert.ok(wire, `${part.ref}.${pin} ${net} wire starts at pin`)
      const attr = netAttrs.find(a => a.parentId === wire.lineGroup)
      assert.ok(attr && attr.value === net && attr.valueVisible === true, `${part.ref}.${pin} ${net} visible net label`)
      const endpoints = lines.filter(l => l.lineGroup === wire.lineGroup)
        .flatMap(l => [{ x: l.startX, y: l.startY }, { x: l.endX, y: l.endY }])
      const glyph = polys.find(pts => pts.length > 0 && endpoints.some(e => e.x === pts[0].x && e.y === pts[0].y))
      assert.ok(glyph, `${part.ref}.${pin} ${net} has symbol glyph`)
      const centroid = polyCentroid(glyph!)
      if (net === 'GND') {
        gndCount++
        assert.ok(centroid.y < glyph![0].y - 3, `${part.ref}.${pin} GND glyph points downward`)
      } else {
        powerCount++
        assert.ok(centroid.y > glyph![0].y + 3, `${part.ref}.${pin} ${net} power glyph points upward`)
      }
    }
  }
  assert.ok(gndCount >= 10, `GND symbols ${gndCount}`)
  assert.ok(powerCount >= 6, `power symbols ${powerCount}`)
})

test('可读性：内容总包围盒', () => {
  const design = resolveDesign('case1', case1(), CASE1_TEMPLATES)
  const sch = schRecords(emitSchematic(design))
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity
  const add = (x: number, y: number) => {
    x1 = Math.min(x1, x); y1 = Math.min(y1, y); x2 = Math.max(x2, x); y2 = Math.max(y2, y)
  }
  const devByUuid = new Map<string, any>()
  for (const dev of Object.values<any>(lib.devices)) devByUuid.set(dev.deviceUuid, dev)
  for (const r of sch) {
    const p = r.payload as any
    if (!p || typeof p !== 'object') continue
    if (r.type === 'COMPONENT') {
      const dev = devByUuid.get(JSON.parse(p.attrs.DeviceName).uuid)
      const bb = symbolBBox(dev.docs.symbol.records as DocRecord[])
      add(p.x + bb.x1, p.y + bb.y1); add(p.x + bb.x2, p.y + bb.y2)
    } else if (r.type === 'RECT') {
      add(p.dotX1, p.dotY1); add(p.dotX2, p.dotY2)
    } else if (r.type === 'TEXT') {
      const b = textBox(p.x, -p.y, p.align, p.value, p.fontSize)
      add(b.x1, b.y1); add(b.x2, b.y2)
    } else if (r.type === 'ATTR' && ['Designator', 'Value', 'NET'].includes(p.key) && p.valueVisible) {
      const b = textBox(p.x, p.y, p.align, p.value, p.fontSize)
      add(b.x1, b.y1); add(b.x2, b.y2)
    } else if (r.type === 'LINE') {
      add(p.startX, p.startY); add(p.endX, p.endY)
    } else if (r.type === 'POLY') {
      for (const pt of p.points ?? []) add(pt.x, pt.y)
    }
  }
  assert.ok(x2 - x1 >= 800, `content width ${x2 - x1} >= 800`)
  assert.ok(y2 - y1 >= 500, `content height ${y2 - y1} >= 500`)
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CASE1_TEMPLATES, case1, emitSchematic, resolveDesign, type DocRecord } from '../src/index.ts'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const lib = JSON.parse(fs.readFileSync(path.join(HERE, '../src/lib/lib-docs.json'), 'utf8'))

function docs(records: DocRecord[]): { docType: string; uuid: string; records: DocRecord[] }[] {
  const out: { docType: string; uuid: string; records: DocRecord[] }[] = []
  for (const r of records) {
    if (r.type === 'DOCHEAD') {
      const p = r.payload as Record<string, unknown>
      out.push({ docType: String(p.docType), uuid: String(p.uuid), records: [] })
    }
    out[out.length - 1].records.push(r)
  }
  return out
}

function symbolPins(records: DocRecord[]): Record<string, { x: number; y: number; rotation: number }> {
  const out: Record<string, { x: number; y: number; rotation: number }> = {}
  for (const pin of records) {
    if (pin.type !== 'PIN' || pin.id === undefined) continue
    const attrs = records.filter(r => r.type === 'ATTR' && (r.payload as any).parentId === pin.id)
    const num = attrs.find(a => (a.payload as any).key === 'Pin Number')?.payload as any
    const p = pin.payload as any
    out[String(num.value)] = { x: p.x, y: p.y, rotation: p.rotation ?? 0 }
  }
  return out
}

function pinWorld(comp: any, pin: { x: number; y: number; rotation: number }): { x: number; y: number } {
  const rad = ((-comp.rotation * Math.PI) / 180)
  const c = Math.round(Math.cos(rad))
  const s = Math.round(Math.sin(rad))
  return { x: comp.x + pin.x * c - pin.y * s, y: comp.y + pin.x * s + pin.y * c }
}

test('emitSchematic：文档块、内嵌库文档与 16 个 COMPONENT', () => {
  const design = resolveDesign('case1', case1(), CASE1_TEMPLATES)
  const records = emitSchematic(design)
  const blocks = docs(records)
  const schIndex = blocks.findIndex(b => b.docType === 'SCH_PAGE')
  assert.ok(schIndex > 0, 'SCH_PAGE block exists')
  const embedded = blocks.slice(0, schIndex)
  const usedDevices = [...new Set(design.parts.map(p => p.device))]
  assert.equal(embedded.length, usedDevices.length * 3)
  for (const key of usedDevices) {
    const dev = lib.devices[key]
    const find = (uuid: string, docType: string) =>
      embedded.find(b => b.uuid === uuid && b.docType === docType)
    assert.ok(find(dev.symbolUuid, 'SYMBOL'), `${key} SYMBOL embedded`)
    assert.ok(find(dev.deviceUuid, 'DEVICE'), `${key} DEVICE embedded`)
    assert.ok(find(dev.footprintUuid, 'FOOTPRINT'), `${key} FOOTPRINT embedded`)
  }

  const sch = blocks[schIndex]
  const meta = sch.records.find(r => r.type === 'META')?.payload as any
  assert.equal(meta.title, 'case1')
  assert.match(meta.schematic, /^[0-9a-f]{16}$/)
  const canvas = sch.records.find(r => r.type === 'CANVAS')?.payload as any
  assert.equal(canvas.originX, 0)
  assert.equal(canvas.originY, 0)
  assert.equal(canvas.yAxisDirection, 'up')
  const head = sch.records[0].payload as any
  assert.equal(head.docType, 'SCH_PAGE')
  assert.match(head.uuid, /^[0-9a-f]{16}$/)

  const comps = sch.records.filter(r => r.type === 'COMPONENT')
  assert.equal(comps.length, 16)
  const designators = new Set<string>()
  for (const c of comps) {
    const p = c.payload as any
    for (const key of ['DeviceName', 'Devices', 'SymbolName', 'Symbols', 'FootprintName', 'Footprints']) {
      assert.equal(typeof p.attrs[key], 'string', `attrs.${key} is string`)
      JSON.parse(p.attrs[key])
    }
    const attrs = sch.records.filter(r => r.type === 'ATTR' && (r.payload as any).parentId === c.id)
    const des = attrs.find(a => (a.payload as any).key === 'Designator')
    const val = attrs.find(a => (a.payload as any).key === 'Value')
    assert.ok(des && val, 'Designator/Value ATTR present')
    assert.ok('zIndex' in (des!.payload as any), 'ATTR has zIndex')
    designators.add((des!.payload as any).value)
  }
  assert.deepEqual([...designators].sort(), design.parts.map(p => p.ref).sort())
  assert.equal(designators.size, 16)

  // COMPONENT attrs uuid 与 lib-docs 一致（每个 COMPONENT 的 DeviceName/SymbolName/FootprintName）
  const libByUuid = new Map<string, string>()
  for (const [key, dev] of Object.entries<any>(lib.devices)) {
    libByUuid.set(dev.symbolUuid, `symbol:${key}`)
    libByUuid.set(dev.deviceUuid, `device:${key}`)
    libByUuid.set(dev.footprintUuid, `footprint:${key}`)
  }
  for (const c of comps) {
    const p = c.payload as any
    const devUuid = JSON.parse(p.attrs.DeviceName).uuid
    const symUuid = JSON.parse(p.attrs.SymbolName).uuid
    const fpUuid = JSON.parse(p.attrs.FootprintName).uuid
    assert.ok(libByUuid.has(devUuid) && libByUuid.has(symUuid) && libByUuid.has(fpUuid), 'uuids match lib-docs')
    const devKey = libByUuid.get(devUuid)!.split(':')[1]
    assert.equal(libByUuid.get(symUuid), `symbol:${devKey}`)
    assert.equal(libByUuid.get(fpUuid), `footprint:${devKey}`)
  }
})

test('emitSchematic：导线组、网络名与引脚端点覆盖', () => {
  const design = resolveDesign('case1', case1(), CASE1_TEMPLATES)
  const records = emitSchematic(design)
  const schDocs = docs(records).find(b => b.docType === 'SCH_PAGE')!
  const sch = schDocs.records

  const wires = new Map<string, DocRecord>()
  const lines: DocRecord[] = []
  const netAttrs: Array<{ parentId: string; value: string }> = []
  for (const r of sch) {
    if (r.type === 'WIRE') wires.set(r.id!, r)
    else if (r.type === 'LINE') lines.push(r)
    else if (r.type === 'ATTR' && (r.payload as any).key === 'NET') {
      netAttrs.push({ parentId: (r.payload as any).parentId, value: (r.payload as any).value })
    }
  }
  for (const line of lines) {
    const p = line.payload as any
    assert.ok(wires.has(p.lineGroup), `lineGroup ${p.lineGroup} exists`)
    const dx = Math.abs(p.endX - p.startX)
    const dy = Math.abs(p.endY - p.startY)
    assert.ok(dx === 0 || dy === 0, 'orthogonal line')
    assert.ok(dx > 0 || dy > 0, 'non-zero length line')
  }
  assert.equal(netAttrs.length, wires.size, 'each wire has one NET attr')
  for (const a of netAttrs) assert.ok(wires.has(a.parentId), 'NET attr parent is a WIRE')
  const netNames = new Set(netAttrs.map(a => a.value))
  for (const net of Object.keys(design.nets)) assert.ok(netNames.has(net), `net ${net} covered`)
  for (const net of netNames) assert.ok(Object.hasOwn(design.nets, net), `net ${net} exists in design`)

  // 每个已连接引脚端点至少有一条 LINE 端点落在其上
  const devByUuid = new Map<string, any>()
  for (const dev of Object.values<any>(lib.devices)) devByUuid.set(dev.deviceUuid, dev)
  const endpoints = new Set<string>()
  for (const line of lines) {
    const p = line.payload as any
    endpoints.add(`${p.startX},${p.startY}`)
    endpoints.add(`${p.endX},${p.endY}`)
  }
  const comps = sch.filter(r => r.type === 'COMPONENT')
  const desByComp = new Map<string, string>()
  for (const c of comps) {
    const des = sch.find(r => r.type === 'ATTR' && (r.payload as any).parentId === c.id && (r.payload as any).key === 'Designator')
    desByComp.set(c.id!, (des!.payload as any).value)
  }
  for (const part of design.parts) {
    const c = comps.find(comp => desByComp.get(comp.id!) === part.ref)
    assert.ok(c, `component for ${part.ref}`)
    const payload = c!.payload as any
    const dev = devByUuid.get(JSON.parse(payload.attrs.DeviceName).uuid)
    assert.ok(dev, `lib device for ${part.ref}`)
    const pins = symbolPins(dev.docs.symbol.records as DocRecord[])
    for (const pin of Object.keys(part.pins)) {
      const info = pins[pin]
      assert.ok(info, `${part.ref} pin ${pin} exists in symbol`)
      const world = pinWorld(payload, info)
      assert.ok(endpoints.has(`${world.x},${world.y}`), `${part.ref}.${pin} endpoint hit at ${world.x},${world.y}`)
    }
  }
  // 未连接的符号脚（USB 其余信号脚与外壳 0）不应被导线碰到
  for (const part of design.parts) {
    if (part.device !== 'USB-C-16P') continue
    const c = comps.find(comp => desByComp.get(comp.id!) === part.ref)!
    const payload = c.payload as any
    const dev = devByUuid.get(JSON.parse(payload.attrs.DeviceName).uuid)
    const pins = symbolPins(dev.docs.symbol.records as DocRecord[])
    for (const [num, info] of Object.entries(pins)) {
      if (Object.hasOwn(part.pins, num)) continue
      const world = pinWorld(payload, info)
      assert.ok(!endpoints.has(`${world.x},${world.y}`), `unconnected pin ${part.ref}.${num} untouched`)
    }
  }
})

test('emitSchematic：两次生成完全一致', () => {
  const design = resolveDesign('case1', case1(), CASE1_TEMPLATES)
  assert.deepEqual(emitSchematic(design), emitSchematic(design))
})

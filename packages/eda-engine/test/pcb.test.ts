import { test } from 'node:test'
import assert from 'node:assert/strict'
import { footprintPads } from '../src/pcb/lib.ts'
import { CASE1_BOARD, CASE1_PLACEMENT, defaultPlacement, rotatePoint } from '../src/pcb/layout.ts'
import { PCB_GRID, routeNets, TRACK_WIDTH, VIA_DIA, VIA_HOLE } from '../src/pcb/router.ts'
import { CASE1_TEMPLATES, case1, emitPcb, resolveDesign, type DocRecord } from '../src/index.ts'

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

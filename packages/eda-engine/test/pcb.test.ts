import { test } from 'node:test'
import assert from 'node:assert/strict'
import { footprintPads } from '../src/pcb/lib.ts'
import { CASE1_BOARD, CASE1_PLACEMENT, defaultPlacement, rotatePoint } from '../src/pcb/layout.ts'
import { PCB_GRID, routeNets, TRACK_WIDTH, VIA_DIA, VIA_HOLE } from '../src/pcb/router.ts'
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

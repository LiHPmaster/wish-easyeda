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

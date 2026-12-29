import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CASE1_TEMPLATES, case1, resolveDesign } from '../src/index.ts'

const refs = (design: ReturnType<typeof resolveDesign>, net: string) =>
  (design.nets[net] ?? []).map(p => `${p.ref}.${p.pin}`)

test('用例 1 默认 500mA：器件数、位号与 PROG 电阻', () => {
  const d = resolveDesign('case1', case1(), CASE1_TEMPLATES)
  assert.equal(d.parts.length, 16)
  assert.deepEqual(d.parts.map(p => p.ref), ['J1', 'R1', 'R2', 'U1', 'R3', 'C1', 'C2', 'J2', 'U2', 'R4', 'R5', 'C3', 'C4', 'C5', 'R6', 'D1'])
  const rProg = d.parts.find(p => p.value === '2.4k')
  assert.equal(rProg?.ref, 'R3')
  assert.deepEqual(rProg?.pins, { '1': 'chg1_PROG', '2': 'GND' })
  for (const net of Object.keys(d.nets)) assert.ok(d.nets[net].length >= 2, net)
})

test('改版参数：充电电流 1A → PROG 电阻 1.2k', () => {
  const d = resolveDesign('case1', case1({ chg1: { iCharge: 1000 } }), CASE1_TEMPLATES)
  assert.equal(d.parts.find(p => p.ref === 'R3')?.value, '1.2k')
  assert.throws(() => resolveDesign('case1', case1({ chg1: { iCharge: 2000 } }), CASE1_TEMPLATES))
})

test('关键网络拓扑', () => {
  const d = resolveDesign('case1', case1(), CASE1_TEMPLATES)
  assert.deepEqual(refs(d, 'VBAT'), ['U1.5', 'C2.1', 'J2.1', 'U2.4', 'U2.8', 'R4.1', 'C5.1'])
  assert.deepEqual(refs(d, 'osc1_TRIG'), ['U2.2', 'U2.6', 'R5.2', 'C3.1'])
  assert.deepEqual(refs(d, 'osc1_DISCH'), ['U2.7', 'R4.2', 'R5.1'])
  assert.deepEqual(refs(d, 'LED_IN'), ['R6.2', 'D1.2'])
  assert.equal(d.nets['GND'].length, 18)
  assert.deepEqual(refs(d, 'VBUS'), ['J1.A4', 'J1.A9', 'J1.B4', 'J1.B9', 'U1.4', 'U1.8', 'C1.1'])
  assert.deepEqual(refs(d, 'GND').slice(0, 4), ['J1.A1', 'J1.A12', 'J1.B1', 'J1.B12'])
  assert.ok(refs(d, 'usb1_CC1').includes('J1.A5'))
  assert.ok(refs(d, 'usb1_CC2').includes('J1.B5'))
})

test('未知块类型与重复块 id 抛错', () => {
  assert.throws(() => resolveDesign('x', [{ id: 'a', type: 'nope' }], CASE1_TEMPLATES))
  assert.throws(() => resolveDesign('x', [{ id: 'a', type: 'battery-1s' }, { id: 'a', type: 'battery-1s' }], CASE1_TEMPLATES))
})

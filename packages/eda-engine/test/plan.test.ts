import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CASE1_TEMPLATES, case1, planCase1, resolveDesign } from '../src/index.ts'

test('用例 1 方案卡：块/器件/网络与设计一致', () => {
  const plan = planCase1('做一个 USB-C 充电的 555 呼吸灯')
  assert.equal(plan.design, 'case1')
  assert.ok(plan.title.length > 0)
  assert.match(plan.title, /USB|呼吸灯/)
  assert.equal(plan.blocks.length, 5)
  assert.deepEqual(
    plan.blocks.map(b => b.type),
    ['usb-c-input', 'tp4056-charger', 'battery-1s', 'ne555-astable', 'led-indicator'],
  )
  for (const b of plan.blocks) {
    assert.ok(typeof b.id === 'string' && b.id.length > 0)
    assert.ok(typeof b.type === 'string' && b.type.length > 0)
    assert.ok(typeof b.title === 'string' && b.title.length > 0)
    assert.ok(b.params && typeof b.params === 'object')
  }
  assert.equal(plan.blocks.find(b => b.type === 'tp4056-charger')?.params.iCharge, 500)

  const design = resolveDesign('case1', case1(), CASE1_TEMPLATES)
  assert.equal(plan.parts.length, 16)
  assert.deepEqual(
    plan.parts,
    design.parts.map(p => ({ ref: p.ref, value: p.value, device: p.device, footprint: p.footprint })),
  )
  assert.deepEqual(plan.nets, Object.keys(design.nets))
  assert.ok(plan.assumptions.length >= 2)
  for (const a of plan.assumptions) assert.ok(a.length > 0)
  assert.ok(plan.assumptions.some(a => /500mA|充电电流/.test(a)))
  assert.ok(plan.assumptions.some(a => /1S/.test(a)))
  assert.deepEqual(plan.warnings, [])
})

test('未支持功能进入 warnings 且仍返回完整 case1 方案卡', () => {
  const plan = planCase1('要 3.3V Buck + STM32 + WiFi 的板子')
  assert.ok(plan.warnings.length >= 2)
  for (const w of plan.warnings) {
    assert.ok(w.length > 0)
    assert.match(w, /3\.3V|Buck|STM32|WiFi/i)
  }
  assert.equal(plan.blocks.length, 5)
})

test('确定性：同一请求两次结果一致', () => {
  const req = '做一个 USB-C 充电的 555 呼吸灯'
  const a = planCase1(req)
  const b = planCase1(req)
  assert.equal(a.request, req)
  assert.deepEqual(a, b)
})

test('空请求不抛错并提示默认采用用例 1 方案', () => {
  for (const req of ['', '   ']) {
    const plan = planCase1(req)
    assert.equal(plan.design, 'case1')
    assert.ok(plan.assumptions.some(a => a.includes('默认')))
  }
})

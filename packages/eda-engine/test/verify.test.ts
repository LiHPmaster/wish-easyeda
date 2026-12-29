import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CASE1_TEMPLATES, case1, resolveDesign } from '../src/index.ts'
import type { Design } from '../src/types.ts'
import {
  verifyAll,
  verifyBom,
  verifyConnectivity,
  verifyNetlistEquivalent,
  verifyPcbDrc,
  verifySchDrc,
} from '../src/verify.ts'

function case1Design(): Design {
  return resolveDesign('case1', case1(), CASE1_TEMPLATES)
}

function netlistFrom(design: Design) {
  const components: Record<string, unknown> = {}
  design.parts.forEach((p, i) => {
    const pinInfoMap: Record<string, { net: string }> = {}
    for (const [pin, net] of Object.entries(p.pins)) pinInfoMap[pin] = { net }
    components[`c${i}`] = { props: { Designator: p.ref, Value: p.value }, pinInfoMap }
  })
  return { components }
}

const passedPcbDrc = { state: 'passed', totalCount: 0, violations: [] }

test('verifyAll: case1 合成网表与 DRC 全通过，ruleId 顺序固定', () => {
  const design = case1Design()
  const report = verifyAll(design, {
    netlist: netlistFrom(design),
    pcbDrc: passedPcbDrc,
    schDrc: [],
  })
  assert.equal(report.ok, true, JSON.stringify(report.checks.filter(c => !c.ok), null, 2))
  assert.deepEqual(
    report.checks.map(c => c.ruleId),
    ['netlist-equivalent', 'connectivity', 'drc-zero', 'sch-drc-zero', 'bom'],
  )
})

test('verifyNetlistEquivalent: 引脚网络不一致报对应 object', () => {
  const design = case1Design()
  const netlist = netlistFrom(design) as unknown as {
    components: Record<string, { props: { Designator: string }; pinInfoMap: Record<string, { net: string }> }>
  }
  const comp = Object.values(netlist.components).find(c => c.props.Designator === 'R1')
  assert.ok(comp, 'R1 exists')
  comp.pinInfoMap['1'].net = 'WRONG'
  const res = verifyNetlistEquivalent(design, netlist)
  assert.equal(res.ok, false)
  assert.ok(res.violations.some(v => v.object === 'R1.1'))
})

test('verifyNetlistEquivalent: 缺器件与设计外器件', () => {
  const design = case1Design()
  const netlist = netlistFrom(design) as {
    components: Record<string, unknown>
  }
  for (const [key, comp] of Object.entries(netlist.components)) {
    const d = (comp as { props?: { Designator?: string } }).props?.Designator
    if (d === 'R1') delete netlist.components[key]
  }
  netlist.components.extra = {
    props: { Designator: 'X9', Value: '1k' },
    pinInfoMap: {},
  }
  const res = verifyNetlistEquivalent(design, netlist)
  assert.equal(res.ok, false)
  assert.ok(res.violations.some(v => v.object === 'R1' && /缺少/.test(v.message)))
  assert.ok(res.violations.some(v => v.object === 'X9' && /设计外/.test(v.message)))
})

test('verifyPcbDrc: 通过/失败/null', () => {
  const failed = verifyPcbDrc({
    state: 'failed',
    totalCount: 2,
    violations: [{ ruleName: 'Common', errorType: 'No Connection', explanation: 'x' }],
  })
  assert.equal(failed.ok, false)
  assert.equal(failed.total, 1)
  assert.equal(failed.violations[0].object, 'No Connection')
  assert.match(failed.violations[0].message, /No Connection/)

  assert.equal(verifyPcbDrc({ state: 'passed', totalCount: 0 }).ok, true)
  assert.equal(verifyPcbDrc(null).ok, false)
  assert.equal(verifyPcbDrc({ state: 'failed', totalCount: 3 }).ok, false)
  assert.ok(verifyPcbDrc({ state: 'failed', totalCount: 3 }).violations[0].message.includes('3'))
})

test('verifySchDrc: 仅 error 项判失败', () => {
  assert.equal(verifySchDrc([]).ok, true)
  assert.equal(verifySchDrc([{ severity: 'warning' }]).ok, true)
  assert.equal(verifySchDrc([{ severity: 'error', message: 'E' }]).ok, false)
  assert.equal(verifySchDrc([{ isError: true }]).ok, false)
  assert.equal(verifySchDrc([{ success: false }]).ok, false)
  assert.equal(verifySchDrc(null).ok, true)
})

test('verifyConnectivity: 单端网络与未定义网络均失败', () => {
  const design = case1Design()
  assert.equal(verifyConnectivity(design).ok, true)

  const single = structuredClone(design)
  const netName = Object.keys(single.nets)[0]
  single.nets[netName] = single.nets[netName].slice(0, 1)
  const res = verifyConnectivity(single)
  assert.equal(res.ok, false)
  assert.ok(res.violations.some(v => v.object === netName))

  const unknown = structuredClone(design)
  unknown.parts[0].pins[Object.keys(unknown.parts[0].pins)[0]] = 'NOT_A_NET'
  const res2 = verifyConnectivity(unknown)
  assert.equal(res2.ok, false)
  assert.ok(res2.violations.some(v => v.object?.startsWith(`${unknown.parts[0].ref}.`)))
})

test('verifyBom: 缺 value 或 footprint 失败', () => {
  const design = case1Design()
  assert.equal(verifyBom(design).ok, true)

  const noValue = structuredClone(design)
  noValue.parts[0].value = ''
  assert.equal(verifyBom(noValue).ok, false)

  const noFootprint = structuredClone(design)
  noFootprint.parts[0].footprint = ''
  assert.equal(verifyBom(noFootprint).ok, false)

  const noDevice = structuredClone(design)
  noDevice.parts[0].device = ''
  assert.equal(verifyBom(noDevice).ok, false)
})

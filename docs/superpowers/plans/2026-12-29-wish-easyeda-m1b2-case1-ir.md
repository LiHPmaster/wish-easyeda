# M1b2 设计 IR 与用例 1 块模板 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 建立设计中间表示（Design IR）与解析器 `resolveDesign`，固化用例 1（Type-C 充电 555 呼吸灯）的 5 个块模板，能按参数派生（如充电电流 500mA/1A → PROG 电阻）并解析出器件清单与网络表。

**Architecture:** `src/types.ts` 定义块模板/实例/设计/网络类型；`src/blocks/case1.ts` 给出 5 个块模板与用例 1 实例列表；`src/design.ts` 的 `resolveDesign` 做参数默认值/派生校验、位号统一编号（按器件种类字母 J/R/C/U/D 计数器）、本地网络作用域（`~name` → `<blockId>_<name>`）、端口声明校验与单引脚网络校验。纯函数，无 IO。

**Tech Stack:** Node 24 原生 TS、`node:test`。依赖 M1b1 已有 `packages/eda-engine`。

**Spec:** `docs/superpowers/specs/2026-12-29-wish-easyeda-design.md` §4.2、§5.1、§5.2、§8.1 用例 1。

## Global Constraints

- 全局网络名仅限块模板 `ports` 声明的名字（用例 1：`VBUS`、`GND`、`VBAT`、`LED_IN`）；模板内部网络以 `~` 开头，解析后变为 `<blockId>_<name>`。
- 每个网络至少 2 个引脚，否则 `resolveDesign` 抛错；未列出的引脚视为 NC。
- 位号由解析器统一分配（J/R/C/U/D 计数器），不依赖模板手写位号。
- 纯函数、无 IO、无模型调用。

---

### Task 1: 类型、解析器、用例 1 块模板与测试

**Files:**
- Create: `packages/eda-engine/src/types.ts`
- Create: `packages/eda-engine/src/design.ts`
- Create: `packages/eda-engine/src/blocks/case1.ts`
- Create: `packages/eda-engine/src/blocks/index.ts`
- Modify: `packages/eda-engine/src/index.ts`
- Create: `packages/eda-engine/test/case1.test.ts`

**Interfaces:**
- Consumes: 无（只新增文件）。
- Produces: `BlockInstance`、`TemplatePart`、`BlockTemplate`、`DesignPart`、`Design`、`PinRef`（`src/types.ts`）；`resolveDesign(name, instances, templates): Design`（`src/design.ts`）；`CASE1_TEMPLATES: Record<string, BlockTemplate>`、`case1(overrides?: Record<string, Record<string, number>>): BlockInstance[]`（`src/blocks/case1.ts`）；`src/blocks/index.ts` 重导出 `CASE1_TEMPLATES`、`case1`；`src/index.ts` 重导出上述全部类型与函数。

- [ ] **Step 1: 写失败测试**

`packages/eda-engine/test/case1.test.ts`：

```ts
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
  assert.deepEqual(refs(d, 'LED_IN'), ['R6.2', 'D1.A'])
  assert.equal(d.nets['GND'].length, 15)
  assert.ok(refs(d, 'VBUS').includes('U1.4'))
  assert.ok(refs(d, 'VBUS').includes('U1.8'))
})

test('未知块类型与重复块 id 抛错', () => {
  assert.throws(() => resolveDesign('x', [{ id: 'a', type: 'nope' }], CASE1_TEMPLATES))
  assert.throws(() => resolveDesign('x', [{ id: 'a', type: 'battery-1s' }, { id: 'a', type: 'battery-1s' }], CASE1_TEMPLATES))
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test "packages/*/test/*.test.ts"`
Expected: FAIL，`Cannot find module '../src/index.ts'`（或导出缺失）。

- [ ] **Step 3: 写实现**

`packages/eda-engine/src/types.ts`：

```ts
export interface PinRef {
  ref: string
  pin: string
}

export interface BlockInstance {
  id: string
  type: string
  params?: Record<string, number>
}

export interface TemplatePart {
  kind: 'J' | 'R' | 'C' | 'U' | 'D'
  value: string
  device: string
  footprint: string
  lcsc?: string
  pins: Record<string, string>
}

export interface BlockTemplate {
  type: string
  title: string
  ports: string[]
  params: Record<string, { default: number; unit: string }>
  build(params: Record<string, number>): TemplatePart[]
}

export interface DesignPart {
  ref: string
  value: string
  device: string
  footprint: string
  lcsc?: string
  blockId: string
  pins: Record<string, string>
}

export interface Design {
  name: string
  blocks: Array<{ id: string; type: string; params: Record<string, number> }>
  parts: DesignPart[]
  nets: Record<string, PinRef[]>
}
```

`packages/eda-engine/src/design.ts`：

```ts
import type { BlockInstance, BlockTemplate, Design, DesignPart, PinRef } from './types.ts'

export function resolveDesign(
  name: string,
  instances: BlockInstance[],
  templates: Record<string, BlockTemplate>,
): Design {
  const counters: Record<string, number> = {}
  const parts: DesignPart[] = []
  const nets: Record<string, PinRef[]> = {}
  const seen = new Set<string>()
  const blocks: Design['blocks'] = []

  for (const inst of instances) {
    if (seen.has(inst.id)) throw new Error(`duplicate block id: ${inst.id}`)
    seen.add(inst.id)
    const tpl = templates[inst.type]
    if (!tpl) throw new Error(`unknown block type: ${inst.type}`)

    const params: Record<string, number> = {}
    for (const [key, spec] of Object.entries(tpl.params)) {
      const value = inst.params?.[key] ?? spec.default
      if (!Number.isFinite(value)) throw new Error(`invalid param ${inst.id}.${key}: ${value}`)
      params[key] = value
    }
    blocks.push({ id: inst.id, type: inst.type, params })

    for (const tp of tpl.build(params)) {
      const n = (counters[tp.kind] ?? 0) + 1
      counters[tp.kind] = n
      const ref = `${tp.kind}${n}`
      const pins: Record<string, string> = {}
      for (const [pin, rawNet] of Object.entries(tp.pins)) {
        const local = rawNet.startsWith('~')
        if (!local && !tpl.ports.includes(rawNet)) {
          throw new Error(`block ${inst.type} pin ${ref}.${pin} uses undeclared port ${rawNet}`)
        }
        const net = local ? `${inst.id}_${rawNet.slice(1)}` : rawNet
        pins[pin] = net
        ;(nets[net] ??= []).push({ ref, pin })
      }
      parts.push({ ref, value: tp.value, device: tp.device, footprint: tp.footprint, lcsc: tp.lcsc, blockId: inst.id, pins })
    }
  }

  for (const [net, refs] of Object.entries(nets)) {
    if (refs.length < 2) throw new Error(`net ${net} has only ${refs.length} pin`)
  }
  return { name, blocks, parts, nets }
}
```

`packages/eda-engine/src/blocks/case1.ts`：

```ts
import type { BlockInstance, BlockTemplate, TemplatePart } from '../types.ts'

const R_PROG_MAX_MA = 1000

function formatOhm(ohm: number): string {
  return ohm >= 1000 ? `${ohm / 1000}k` : `${ohm}`
}

export const usbCInput: BlockTemplate = {
  type: 'usb-c-input',
  title: 'USB Type-C 5V 输入',
  ports: ['VBUS', 'GND'],
  params: {},
  build: (): TemplatePart[] => [
    { kind: 'J', value: 'USB-C-16P', device: 'USB-C-16P', footprint: 'USB-C-SMT-16P', pins: { VBUS: 'VBUS', GND: 'GND', CC1: '~CC1', CC2: '~CC2' } },
    { kind: 'R', value: '5.1k', device: 'RES-0603', footprint: 'R0603', pins: { '1': '~CC1', '2': 'GND' } },
    { kind: 'R', value: '5.1k', device: 'RES-0603', footprint: 'R0603', pins: { '1': '~CC2', '2': 'GND' } },
  ],
}

export const tp4056Charger: BlockTemplate = {
  type: 'tp4056-charger',
  title: 'TP4056 单节锂电充电',
  ports: ['VBUS', 'GND', 'VBAT'],
  params: { iCharge: { default: 500, unit: 'mA' } },
  build: ({ iCharge }): TemplatePart[] => {
    if (iCharge <= 0 || iCharge > R_PROG_MAX_MA) throw new Error(`iCharge out of range: ${iCharge}mA`)
    const rProg = Math.round(1200000 / iCharge)
    return [
      { kind: 'U', value: 'TP4056', device: 'TP4056', footprint: 'ESOP-8', pins: { '1': 'GND', '2': '~PROG', '3': 'GND', '4': 'VBUS', '5': 'VBAT', '8': 'VBUS', '9': 'GND' } },
      { kind: 'R', value: formatOhm(rProg), device: 'RES-0603', footprint: 'R0603', pins: { '1': '~PROG', '2': 'GND' } },
      { kind: 'C', value: '10uF', device: 'CAP-0805', footprint: 'C0805', pins: { '1': 'VBUS', '2': 'GND' } },
      { kind: 'C', value: '10uF', device: 'CAP-0805', footprint: 'C0805', pins: { '1': 'VBAT', '2': 'GND' } },
    ]
  },
}

export const battery1s: BlockTemplate = {
  type: 'battery-1s',
  title: '单节锂电池接口',
  ports: ['VBAT', 'GND'],
  params: {},
  build: (): TemplatePart[] => [
    { kind: 'J', value: 'BAT-1S', device: 'JST-PH-2P', footprint: 'JST-PH-2P', pins: { '1': 'VBAT', '2': 'GND' } },
  ],
}

export const ne555Astable: BlockTemplate = {
  type: 'ne555-astable',
  title: '555 低频振荡呼吸灯',
  ports: ['VBAT', 'GND', 'LED_IN'],
  params: {},
  build: (): TemplatePart[] => [
    { kind: 'U', value: 'TLC555', device: 'TLC555', footprint: 'SOIC-8', pins: { '1': 'GND', '2': '~TRIG', '3': '~OUT', '4': 'VBAT', '5': '~CV', '6': '~TRIG', '7': '~DISCH', '8': 'VBAT' } },
    { kind: 'R', value: '1k', device: 'RES-0603', footprint: 'R0603', pins: { '1': 'VBAT', '2': '~DISCH' } },
    { kind: 'R', value: '100k', device: 'RES-0603', footprint: 'R0603', pins: { '1': '~DISCH', '2': '~TRIG' } },
    { kind: 'C', value: '10uF', device: 'CAP-0603', footprint: 'C0603', pins: { '1': '~TRIG', '2': 'GND' } },
    { kind: 'C', value: '100nF', device: 'CAP-0603', footprint: 'C0603', pins: { '1': '~CV', '2': 'GND' } },
    { kind: 'C', value: '10uF', device: 'CAP-0603', footprint: 'C0603', pins: { '1': 'VBAT', '2': 'GND' } },
    { kind: 'R', value: '330', device: 'RES-0603', footprint: 'R0603', pins: { '1': '~OUT', '2': 'LED_IN' } },
  ],
}

export const ledIndicator: BlockTemplate = {
  type: 'led-indicator',
  title: 'LED 指示',
  ports: ['LED_IN', 'GND'],
  params: {},
  build: (): TemplatePart[] => [
    { kind: 'D', value: 'LED', device: 'LED-0805', footprint: 'LED0805', pins: { A: 'LED_IN', K: 'GND' } },
  ],
}

export const CASE1_TEMPLATES: Record<string, BlockTemplate> = {
  'usb-c-input': usbCInput,
  'tp4056-charger': tp4056Charger,
  'battery-1s': battery1s,
  'ne555-astable': ne555Astable,
  'led-indicator': ledIndicator,
}

export function case1(overrides: Record<string, Record<string, number>> = {}): BlockInstance[] {
  const base: BlockInstance[] = [
    { id: 'usb1', type: 'usb-c-input' },
    { id: 'chg1', type: 'tp4056-charger', params: { iCharge: 500 } },
    { id: 'bat1', type: 'battery-1s' },
    { id: 'osc1', type: 'ne555-astable' },
    { id: 'led1', type: 'led-indicator' },
  ]
  return base.map(b => (overrides[b.id] ? { ...b, params: { ...b.params, ...overrides[b.id] } } : b))
}
```

`packages/eda-engine/src/blocks/index.ts`：

```ts
export { CASE1_TEMPLATES, battery1s, case1, ledIndicator, ne555Astable, tp4056Charger, usbCInput } from './case1.ts'
```

`packages/eda-engine/src/index.ts`（在现有导出后追加）：

```ts
export { resolveDesign } from './design.ts'
export { CASE1_TEMPLATES, case1 } from './blocks/index.ts'
export type { BlockInstance, BlockTemplate, Design, DesignPart, PinRef, TemplatePart } from './types.ts'
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test "packages/*/test/*.test.ts"`
Expected: 23 个测试全 PASS（既有 19 + 新增 4）。若位号/网络明细与断言不符，核对 `resolveDesign` 的遍历顺序（块顺序 → 块内 part 顺序 → pin 顺序）后再改。

- [ ] **Step 5: 提交**

```bash
git add packages/eda-engine
git commit -m "feat(engine): 设计 IR 解析器与用例 1 块模板"
```

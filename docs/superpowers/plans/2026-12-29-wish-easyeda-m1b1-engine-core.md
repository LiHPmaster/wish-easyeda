# M1b1 引擎核心：单位、DOCHEAD 记录流与确定性 ID Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 建立 `packages/eda-engine` 的最小核心：IR 统一单位（mil）、DOCHEAD 记录流序列化（与真实 `fixtures/dochead/valid/minimal-sheet.esch2` 逐字节一致）、确定性 16 位 hex ID 生成。

**Architecture:** 纯 ESM TypeScript，Node 24 原生执行，无构建步骤。`units.ts` 只做 mil ↔ 原理图单位（0.01in）换算；`records.ts` 只做记录流写出与 DOCHEAD 构造；`ids.ts` 用 sha256(seed:counter) 取前 16 位作为可复现 ID。后续块模板、原理图/PCB 生成器、校验器都基于这些导出。

**Tech Stack:** Node.js 24、`node:test`、`node:crypto`。

**Spec:** `docs/superpowers/specs/2026-12-29-wish-easyeda-design.md` §5.1、§5.3、§5.4；格式事实见 `docs/notes/lceda-pro-format-probe.md`。

## Global Constraints

- 坐标/长度 IR 一律用 mil；原理图盘上单位 0.01 inch（10 mil），PCB 盘上单位 mil。
- 记录流每行格式：`{"type":...,"ticket":N,"id":"..."}||{...}|` + LF；`DOCHEAD` 行无 `id`；行末恒为 LF。
- 引擎不调用模型、不直接起编辑器；纯函数可单测。
- 测试不联网、不调用 lceda-pro（格式一致性以仓库 fixture 比对）。

---

### Task 1: eda-engine 包与核心模块

**Files:**
- Create: `packages/eda-engine/package.json`
- Create: `packages/eda-engine/src/units.ts`
- Create: `packages/eda-engine/src/records.ts`
- Create: `packages/eda-engine/src/ids.ts`
- Create: `packages/eda-engine/src/index.ts`
- Create: `packages/eda-engine/test/core.test.ts`

**Interfaces:**
- Produces: `SCH_UNIT_MIL`、`milToSchUnit(mil: number): number`；`DocRecord = { type: string; id?: string; payload: Record<string, unknown> | '' }`、`serializeRecords(records: DocRecord[]): string`、`docHead(opts: { docType: string; uuid: string; client?: string }): DocRecord`；`createIdGen(seed?: string): () => string`、`isValidDocId(id: string): boolean`；`src/index.ts` 重导出全部。

- [ ] **Step 1: 写失败测试**

`packages/eda-engine/test/core.test.ts`：

```ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { SCH_UNIT_MIL, createIdGen, docHead, isValidDocId, milToSchUnit, serializeRecords, type DocRecord } from '../src/index.ts'

const UUID = '0123456789abcdef'
const fixture = readFileSync(new URL('../../../fixtures/dochead/valid/minimal-sheet.esch2', import.meta.url), 'utf8')

test('mil 换算原理图单位', () => {
  assert.equal(SCH_UNIT_MIL, 10)
  assert.equal(milToSchUnit(100), 10)
  assert.equal(milToSchUnit(-25), -2.5)
  assert.throws(() => milToSchUnit(Number.NaN))
})

test('记录流与真实 fixture 逐字节一致', () => {
  const records: DocRecord[] = [
    docHead({ docType: 'SCH_PAGE', uuid: UUID }),
    { type: 'META', id: 'META', payload: { schematic: UUID, title: 'Sheet1', source: '', zIndex: null } },
    { type: 'CANVAS', id: 'CANVAS', payload: { originX: 0, originY: 0, yAxisDirection: 'up' } },
  ]
  assert.equal(serializeRecords(records), fixture)
})

test('删除记录序列化为空字符串载荷', () => {
  const out = serializeRecords([{ type: 'LINE', id: 'aaaaaaaaaaaaaaaa', payload: '' }])
  assert.equal(out, '{"type":"LINE","ticket":1,"id":"aaaaaaaaaaaaaaaa"}||""|\n')
})

test('确定性 ID：16 位小写 hex、可复现、不重复', () => {
  const a = createIdGen('seed-a')
  const b = createIdGen('seed-a')
  const ids = [a(), a(), a()]
  assert.equal(ids[0], b())
  assert.equal(new Set(ids).size, 3)
  for (const id of ids) {
    assert.match(id, /^[0-9a-f]{16}$/)
    assert.equal(isValidDocId(id), true)
  }
  assert.equal(isValidDocId('not-an-id'), false)
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test "packages/*/test/*.test.ts"`
Expected: FAIL，`Cannot find module '../src/index.ts'`。

- [ ] **Step 3: 写实现**

`packages/eda-engine/package.json`：

```json
{
  "name": "eda-engine",
  "version": "0.1.0",
  "type": "module",
  "main": "src/index.ts"
}
```

`packages/eda-engine/src/units.ts`：

```ts
export const SCH_UNIT_MIL = 10

export function milToSchUnit(mil: number): number {
  if (!Number.isFinite(mil)) throw new Error(`invalid mil: ${mil}`)
  return mil / SCH_UNIT_MIL
}
```

`packages/eda-engine/src/ids.ts`：

```ts
import { createHash } from 'node:crypto'

export function createIdGen(seed = 'wish-easyeda'): () => string {
  let n = 0
  return () => createHash('sha256').update(`${seed}:${n++}`).digest('hex').slice(0, 16)
}

export function isValidDocId(id: string): boolean {
  return /^[0-9a-f]{16}$/.test(id)
}
```

`packages/eda-engine/src/records.ts`：

```ts
export interface DocRecord {
  type: string
  id?: string
  payload: Record<string, unknown> | ''
}

export function serializeRecords(records: DocRecord[]): string {
  let out = ''
  for (let i = 0; i < records.length; i++) {
    const r = records[i]
    const head: Record<string, unknown> = { type: r.type, ticket: i + 1 }
    if (r.id !== undefined) head.id = r.id
    out += `${JSON.stringify(head)}||${JSON.stringify(r.payload)}|\n`
  }
  return out
}

export function docHead(opts: { docType: string; uuid: string; client?: string }): DocRecord {
  return {
    type: 'DOCHEAD',
    payload: { docType: opts.docType, uuid: opts.uuid, client: opts.client ?? opts.uuid },
  }
}
```

`packages/eda-engine/src/index.ts`：

```ts
export { SCH_UNIT_MIL, milToSchUnit } from './units.ts'
export { createIdGen, isValidDocId } from './ids.ts'
export { docHead, serializeRecords, type DocRecord } from './records.ts'
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test "packages/*/test/*.test.ts"`
Expected: 19 个测试全部 PASS（既有 15 + 新增 4）。

若 fixture 比对因换行符不一致失败，用 `xxd fixtures/dochead/valid/minimal-sheet.esch2` 或 Node 读取确认 fixture 实际行尾，并以真实 fixture 为准调整 `serializeRecords` 的结尾（写出协议恒为 LF）。

- [ ] **Step 5: 提交**

```bash
git add packages/eda-engine
git commit -m "feat(engine): 单位换算、DOCHEAD 记录流与确定性 ID"
```

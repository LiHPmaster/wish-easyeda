import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { SCH_UNIT_MIL, createIdGen, docHead, isValidDocId, milToSchUnit, serializeRecords, type DocRecord } from '../src/index.ts'

const UUID = '0123456789abcdef'
// Windows checkout may convert LF to CRLF in the working tree; the protocol and repo blob are LF
const fixture = readFileSync(new URL('../../../fixtures/dochead/valid/minimal-sheet.esch2', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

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

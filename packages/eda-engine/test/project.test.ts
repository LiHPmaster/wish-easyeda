import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateEcfg, generateEprj3, generateEvar, writeProject, type ProjectInput } from '../src/project.ts'

const fixtureRoot = new URL('../../../fixtures/project-lib/project-minimal/', import.meta.url)
const read = (rel: string) => readFileSync(new URL(rel, fixtureRoot), 'utf8').replace(/\r\n/g, '\n')

const sampleRows = read('project-minimal.eprj3')
const sample = JSON.parse(sampleRows)

const baseInput: ProjectInput = {
  name: 'project-minimal',
  boardUuid: 'b928e3404d112d89',
  schematicUuid: 'e29c1d7709c34a2e',
  sheetUuid: 'ea6d0c40a1576515',
  schematicName: 'Schematic1',
  sheetName: 'P1',
  sheetTitle: 'P1',
  schRecords: read('sch/Schematic1/P1.esch2'),
  pcbUuid: '31fcc6617aca97ff',
  pcbTitle: 'PCB1',
  pcbRecords: read('pcb/PCB1.epcb2'),
  ownerUuid: '70fdbe422b754f5088c0a554a06ba72b',
  schUpdateTime: 1798515853190,
  pcbUpdateTime: 1798516149372,
  ecfgUpdateTime: 1787900071364,
  schClient: 'ecab056ca49c02e8',
  pcbClient: 'db9a38da04d92ef7',
  createdAt: '2026-08-28 14:52:43',
  updatedAt: '2026-08-28 14:52:43',
}

test('generateEprj3 复现样例工程索引', () => {
  const idx = generateEprj3(baseInput)
  assert.deepEqual(idx, sample)
  assert.deepEqual(JSON.parse(JSON.stringify(idx)), JSON.parse(sampleRows))
})

test('generateEcfg 复现样例原理图配置记录流', () => {
  assert.equal(generateEcfg(baseInput), read('sch/Schematic1/Schematic1.ecfg'))
})

test('generateEvar 生成 VARIANT 文档记录流', () => {
  const evar = generateEvar(baseInput)
  const expected = read('sch/Schematic1/Schematic1.evar')
  const rows = evar.trimEnd().split('\n')
  assert.equal(rows.length, 3)
  assert.equal(rows[0].split('||')[0], '{"type":"DOCHEAD"}')
  const head = JSON.parse(rows[0].split('||')[1].replace(/\|$/, ''))
  assert.equal(head.docType, 'VARIANT')
  assert.match(head.uuid, /^[0-9a-f]{16}$/)
  assert.ok(head.uuid !== baseInput.schematicUuid)
  assert.equal(rows[1].split('||')[1], expected.trimEnd().split('\n')[1].split('||')[1])
  assert.equal(rows[2].split('||')[1], '{"zIndex":1}|')
  assert.equal(generateEvar(baseInput), evar)
})

test('writeProject 写出完整文件夹工程', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wish-project-'))
  try {
    const out = writeProject(dir, baseInput)
    for (const p of [out.eprj3Path, out.ecfgPath, out.sheetPath, out.evarPath, out.pcbPath]) {
      assert.equal(existsSync(p), true, p)
    }
    assert.equal(out.eprj3Path, join(dir, 'project-minimal.eprj3'))
    assert.equal(out.ecfgPath, join(dir, 'sch', 'Schematic1', 'Schematic1.ecfg'))
    assert.equal(out.sheetPath, join(dir, 'sch', 'Schematic1', 'P1.esch2'))
    assert.equal(out.evarPath, join(dir, 'sch', 'Schematic1', 'Schematic1.evar'))
    assert.equal(out.pcbPath, join(dir, 'pcb', 'PCB1.epcb2'))
    assert.deepEqual(JSON.parse(readFileSync(out.eprj3Path, 'utf8')), sample)
    assert.equal(readFileSync(out.ecfgPath, 'utf8'), read('sch/Schematic1/Schematic1.ecfg'))
    assert.equal(readFileSync(out.sheetPath, 'utf8'), read('sch/Schematic1/P1.esch2'))
    assert.equal(readFileSync(out.pcbPath, 'utf8'), read('pcb/PCB1.epcb2'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

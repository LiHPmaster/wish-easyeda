import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CASE1_TEMPLATES, case1, resolveDesign, type Design } from '../../eda-engine/src/index.ts'
import type { ReadbackResult } from '../../eda-bridge/src/readback.ts'
import type { ExportResult } from '../../eda-bridge/src/export.ts'
import type { ValidateResult } from '../../eda-bridge/src/validate.ts'
import { buildCase1 } from '../src/build.ts'

function netlistFrom(design: Design) {
  const components: Record<string, unknown> = {}
  design.parts.forEach((p, i) => {
    const pinInfoMap: Record<string, { net: string }> = {}
    for (const [pin, net] of Object.entries(p.pins)) pinInfoMap[pin] = { net }
    components[`c${i}`] = { props: { Designator: p.ref, Value: p.value }, pinInfoMap }
  })
  return { components }
}

const design = resolveDesign('case1', case1(), CASE1_TEMPLATES)

function writeStubArtifacts(dir: string) {
  mkdirSync(dir, { recursive: true })
  const schBom = join(dir, 'sch-bom.csv')
  const pcbBom = join(dir, 'pcb-bom.csv')
  const schPng = join(dir, 'sch-sheet.png')
  const pcbPng = join(dir, 'pcb-board.png')
  writeFileSync(schBom, Buffer.from('\ufeffref,value\nR1,1k\n', 'utf16le'))
  writeFileSync(pcbBom, Buffer.from('\ufeffref,value\nR1,1k\n', 'utf16le'))
  writeFileSync(schPng, Buffer.from('89504e470d0a1a0a', 'hex'))
  writeFileSync(pcbPng, Buffer.from('89504e470d0a1a0a', 'hex'))
  const bomFiles = [
    { kind: 'sch', file: schBom, size: 1, saved: true },
    { kind: 'pcb', file: pcbBom, size: 1, saved: true },
  ]
  const imageFiles = [
    { kind: 'sch', name: 'P1', file: schPng, size: 8, type: 'image/png', saved: true },
    { kind: 'pcb', name: 'PCB1', file: pcbPng, size: 8, type: 'image/png', saved: true },
  ]
  return { bomFiles, imageFiles, schBom, pcbBom, schPng, pcbPng }
}

function okValidate(): ValidateResult {
  return { ok: true, errorCount: 0, problems: [], summary: { error: 0 }, docs: [] }
}

function makeStubs(overrides: {
  validate?: (bin: string, file: string, opts?: unknown) => Promise<ValidateResult>
  pcbDrc?: unknown
  skipArtifacts?: boolean
} = {}) {
  const validateCalls: Array<{ bin: string; file: string }> = []
  const readbackDirs: string[] = []
  const validate =
    overrides.validate ??
    (async (bin: string, file: string) => {
      validateCalls.push({ bin, file })
      return okValidate()
    })
  const readback = async (_bin: string, opts: { eprj3Path: string; outDir: string }) => {
    readbackDirs.push(opts.outDir)
    const artifacts = overrides.skipArtifacts
      ? { bomFiles: [], imageFiles: [] }
      : writeStubArtifacts(opts.outDir)
    const result: ReadbackResult = {
      pages: [{ name: 'P1', uuid: 'ea6d0c40a1576515', parent: 'e29c1d7709c34a2e' }],
      pcbs: [{ name: 'PCB1', uuid: '31fcc6617aca97ff' }],
      netlist: netlistFrom(design),
      netlistProtel: '',
      consistent: { ok: true },
      schDrc: [],
      pcbDrc: overrides.pcbDrc ?? { state: 'passed', totalCount: 0, violations: [] },
      bomFiles: artifacts.bomFiles,
      imageFiles: artifacts.imageFiles,
      errors: [],
    }
    return result
  }
  return { validate, readback, validateCalls, readbackDirs }
}

test('buildCase1: 用例 1 成功产出工程、报告、校验与产物', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wish-pipeline-'))
  const outDir = join(dir, 'out')
  try {
    const stubs = makeStubs()
    const report = await buildCase1({ outDir, deps: { validate: stubs.validate, readback: stubs.readback }, lcedaBin: 'fake-lceda' })

    assert.equal(report.ok, true, JSON.stringify(report.errors))
    assert.deepEqual(report.errors, [])
    assert.equal(report.checks.length, 5)
    assert.ok(report.checks.every(c => c.ok), JSON.stringify(report.checks))
    assert.equal(report.validations.schematic?.ok, true)
    assert.equal(report.validations.pcb?.ok, true)
    assert.ok(report.generated.lines > 0)
    assert.ok(report.generated.vias > 0)
    assert.equal(report.generated.components, 16)

    assert.equal(stubs.validateCalls.length, 2)
    assert.deepEqual(stubs.validateCalls.map(c => c.bin), ['fake-lceda', 'fake-lceda'])
    assert.ok(stubs.validateCalls[0].file.endsWith('P1.esch2'))
    assert.ok(stubs.validateCalls[1].file.endsWith('PCB1.epcb2'))

    const reportPath = join(outDir, 'report.json')
    assert.equal(existsSync(reportPath), true)
    const parsed = JSON.parse(readFileSync(reportPath, 'utf8'))
    assert.equal(parsed.ok, true)
    assert.equal(parsed.checks.length, 5)
    assert.equal(parsed.outputs.report, reportPath)
    assert.equal(existsSync(join(outDir, 'project', 'Proj.eprj3')), true)
    assert.equal(report.project.eprj3, join(outDir, 'project', 'Proj.eprj3'))
    assert.equal(report.readback.pages, 1)
    assert.equal(report.readback.pcbs, 1)
    assert.equal(report.readback.bomFiles.length, 2)
    assert.equal(report.readback.imageFiles.length, 2)
    assert.ok(report.readback.bomFiles.every(f => f.saved && f.exists))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('buildCase1: PCB DRC 失败时 ok=false 且报告仍写出', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wish-pipeline-'))
  const outDir = join(dir, 'out')
  try {
    const stubs = makeStubs({
      pcbDrc: {
        state: 'failed',
        totalCount: 1,
        violations: [{ ruleName: 'Common', errorType: 'No Connection', explanation: 'x' }],
      },
    })
    const report = await buildCase1({ outDir, deps: { validate: stubs.validate, readback: stubs.readback }, lcedaBin: 'fake-lceda' })
    assert.equal(report.ok, false)
    const drc = report.checks.find(c => c.ruleId === 'drc-zero')
    assert.ok(drc && drc.ok === false)
    const parsed = JSON.parse(readFileSync(join(outDir, 'report.json'), 'utf8'))
    assert.equal(parsed.ok, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('buildCase1: 缺截图与 BOM 时 ok=false 且 errors 说明缺失', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wish-pipeline-'))
  const outDir = join(dir, 'out')
  try {
    const stubs = makeStubs({ skipArtifacts: true })
    const report = await buildCase1({ outDir, deps: { validate: stubs.validate, readback: stubs.readback }, lcedaBin: 'fake-lceda' })
    assert.equal(report.ok, false)
    assert.ok(report.errors.some(e => /sch/.test(e) && /screenshot/.test(e)), JSON.stringify(report.errors))
    assert.ok(report.errors.some(e => /pcb/.test(e) && /screenshot/.test(e)), JSON.stringify(report.errors))
    assert.ok(report.errors.some(e => /BOM/.test(e)), JSON.stringify(report.errors))
    assert.equal(existsSync(join(outDir, 'report.json')), true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('buildCase1: validate 抛错与 ok:false 均不抛出并记录', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wish-pipeline-'))
  const outDir = join(dir, 'out')
  try {
    const base = makeStubs()
    const throwing: typeof base.validate = async (_bin, file) => {
      if (file.endsWith('PCB1.epcb2')) throw new Error('boom')
      return okValidate()
    }
    const report = await buildCase1({ outDir, deps: { validate: throwing, readback: base.readback }, lcedaBin: 'fake-lceda' })
    assert.equal(report.ok, false)
    assert.ok(report.errors.some(e => /validate/.test(e) && /boom/.test(e)), JSON.stringify(report.errors))
    assert.equal(report.validations.pcb, null)
    assert.equal(existsSync(join(outDir, 'report.json')), true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }

  const dir2 = mkdtempSync(join(tmpdir(), 'wish-pipeline-'))
  const outDir2 = join(dir2, 'out')
  try {
    const stubs = makeStubs()
    stubs.validate = async (bin: string, file: string) => {
      stubs.validateCalls.push({ bin, file })
      return { ok: false, errorCount: 1, problems: [{ severity: 'error', message: 'bad' }], summary: {}, docs: [] }
    }
    const report = await buildCase1({ outDir: outDir2, deps: { validate: stubs.validate, readback: stubs.readback }, lcedaBin: 'fake-lceda' })
    assert.equal(report.ok, false)
    assert.equal(report.validations.schematic?.ok, false)
  } finally {
    rmSync(dir2, { recursive: true, force: true })
  }
})

function makeExportResult(outDir: string, overrides: Partial<ExportResult> = {}): ExportResult {
  return {
    ok: true,
    outDir,
    formats: ['gerber'],
    files: [{
      format: 'gerber',
      id: 'gerber',
      file: join(outDir, 'pcb-gerber.zip'),
      name: 'Gerber',
      type: 'application/zip',
      size: 10,
      saved: true,
      exists: true,
      bytes: 10,
    }],
    errors: [],
    ...overrides,
  }
}

test('buildCase1: export 选项调用导出并写入报告', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wish-pipeline-'))
  const outDir = join(dir, 'out')
  try {
    const stubs = makeStubs()
    const exportCalls: Array<{ eprj3Path: string; outDir: string; formats?: string[]; timeoutMs?: number }> = []
    const exportStub = async (
      _bin: string,
      opts: { eprj3Path: string; outDir: string; formats?: string[]; timeoutMs?: number },
    ): Promise<ExportResult> => {
      exportCalls.push(opts)
      return makeExportResult(opts.outDir)
    }
    const report = await buildCase1({
      outDir,
      export: true,
      deps: { validate: stubs.validate, readback: stubs.readback, export: exportStub },
      lcedaBin: 'fake-lceda',
    })
    assert.equal(exportCalls.length, 1)
    assert.equal(exportCalls[0].eprj3Path, report.project.eprj3)
    assert.equal(exportCalls[0].outDir, join(outDir, 'exports'))
    assert.equal(exportCalls[0].timeoutMs, 180000)
    assert.equal(report.exports?.ok, true)
    assert.equal(report.ok, true, JSON.stringify(report.errors))
    assert.deepEqual(report.errors, [])
    assert.equal(report.outputs.exportsDir, join(outDir, 'exports'))
    const parsed = JSON.parse(readFileSync(join(outDir, 'report.json'), 'utf8'))
    assert.equal(parsed.exports.ok, true)
    assert.equal(parsed.ok, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('buildCase1: 导出失败或抛错时 ok=false 且 errors 带 export 前缀', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wish-pipeline-'))
  const outDir = join(dir, 'out')
  try {
    const stubs = makeStubs()
    const failing = async (_bin: string, opts: { outDir: string }): Promise<ExportResult> =>
      makeExportResult(opts.outDir, { ok: false, errors: ['bom.csv: 未返回'] })
    const report = await buildCase1({
      outDir,
      export: true,
      deps: { validate: stubs.validate, readback: stubs.readback, export: failing },
      lcedaBin: 'fake-lceda',
    })
    assert.equal(report.ok, false)
    assert.ok(report.errors.some(e => e.startsWith('export:') && e.includes('bom.csv: 未返回')), JSON.stringify(report.errors))
    assert.equal(report.exports?.ok, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }

  const dir2 = mkdtempSync(join(tmpdir(), 'wish-pipeline-'))
  const outDir2 = join(dir2, 'out')
  try {
    const stubs = makeStubs()
    const throwing = async (): Promise<ExportResult> => {
      throw new Error('boom')
    }
    const report = await buildCase1({
      outDir: outDir2,
      export: true,
      deps: { validate: stubs.validate, readback: stubs.readback, export: throwing },
      lcedaBin: 'fake-lceda',
    })
    assert.equal(report.ok, false)
    assert.ok(report.errors.some(e => /export:.*boom/.test(e)), JSON.stringify(report.errors))
    assert.equal(report.exports, null)
    assert.equal(existsSync(join(outDir2, 'report.json')), true)
  } finally {
    rmSync(dir2, { recursive: true, force: true })
  }
})

test('CLI: 缺少 --out 退出码 2', () => {
  const res = spawnSync(process.execPath, ['packages/eda-pipeline/src/cli.ts'], { encoding: 'utf8' })
  assert.equal(res.status, 2)
  assert.match(res.stderr, /用法/)
})

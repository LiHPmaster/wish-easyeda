import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createTools } from '../src/tools.ts'
import type { BuildReport } from '../../eda-pipeline/src/build.ts'
import type { ExportResult } from '../../eda-bridge/src/export.ts'

function makeReport(overrides: Partial<BuildReport> = {}): BuildReport {
  return {
    ok: true,
    design: 'case1',
    generatedAt: 'T',
    elapsedMs: 1,
    outDir: 'X',
    project: { dir: 'X/project', eprj3: 'X/project/Proj.eprj3', sheet: 'X/s', pcb: 'X/p' },
    generated: { schRecords: 1, pcbRecords: 2, lines: 81, vias: 48, components: 16 },
    validations: {
      schematic: { ok: true, errorCount: 0, problems: [], summary: null, docs: null },
      pcb: { ok: true, errorCount: 0, problems: [], summary: null, docs: null },
    },
    checks: [{ ruleId: 'drc-zero', ok: true, total: 0, violations: [] }],
    readback: { pages: 1, pcbs: 1, errors: [], bomFiles: [], imageFiles: [] },
    outputs: { report: 'X/report.json', artifactsDir: 'X/artifacts', projectDir: 'X/project', eprj3: 'X/project/Proj.eprj3' },
    errors: [],
    ...overrides,
  }
}

const exec = () => ({ signal: new AbortController().signal }) as any

const renderText = (def: any, args: any, value: any): string =>
  def.output.render(args, value).map((b: any) => b.text).join('\n')

test('注册 5 个工具且名称正确', () => {
  const { defs } = createTools({ build: async () => makeReport() })
  assert.deepEqual(defs.map((d: any) => d.name), ['wish_plan', 'wish_build', 'board_inspect', 'board_check', 'board_export'])
  for (const d of defs as any[]) {
    assert.equal(d.output.schema.type, 'object')
    assert.equal(typeof d.execute, 'function')
  }
  const build = (defs as any[]).find(d => d.name === 'wish_build')
  assert.equal(build.timeoutMs, 300000)
  const check = (defs as any[]).find(d => d.name === 'board_check')
  assert.equal(check.timeoutMs, 300000)
  const exp = (defs as any[]).find(d => d.name === 'board_export')
  assert.equal(exp.timeoutMs, 300000)
  assert.equal(exp.parameters.properties.formats.type, 'array')
})

test('wish_plan 返回方案卡与唯一 planId', async () => {
  const { defs } = createTools({ build: async () => makeReport(), now: () => 123 })
  const def = (defs as any[]).find(d => d.name === 'wish_plan')
  const a = await def.execute({ request: '做一个 USB-C 充电的 555 呼吸灯' }, exec())
  const b = await def.execute({ request: '做一个 USB-C 充电的 555 呼吸灯' }, exec())
  assert.match(a.planId, /^plan-/)
  assert.notEqual(a.planId, b.planId)
  assert.equal(a.design, 'case1')
  assert.equal(a.blocks.length, 5)
  const text = renderText(def, { request: 'x' }, a)
  assert.ok(text.includes(a.planId))
})

test('wish_build 未知 planId 拒绝', async () => {
  const { defs } = createTools({ build: async () => makeReport() })
  const build = (defs as any[]).find(d => d.name === 'wish_build')
  await assert.rejects(() => build.execute({ planId: 'plan-nope' }, exec()), /未知 planId/)
})

test('wish_build 调用 stub build 到 outRoot/planId，board_inspect 返回摘要', async () => {
  const outRoot = resolve(tmpdir(), 'wish-easyeda-tools-test')
  const calls: string[] = []
  const report = makeReport()
  const { defs } = createTools({
    outRoot,
    now: () => 123,
    build: async (opts) => { calls.push(opts.outDir); return report },
  })
  const byName: Record<string, any> = Object.fromEntries((defs as any[]).map(d => [d.name, d]))
  const plan = await byName.wish_plan.execute({ request: '555 呼吸灯' }, exec())
  const built = await byName.wish_build.execute({ planId: plan.planId }, exec())
  assert.deepEqual(built, report)
  assert.deepEqual(calls, [join(outRoot, plan.planId)])

  const inspected = await byName.board_inspect.execute({}, exec())
  assert.equal(inspected.built, true)
  assert.equal(inspected.planId, plan.planId)
  assert.equal(inspected.outDir, join(outRoot, plan.planId))
  assert.equal(inspected.ok, true)
  assert.deepEqual(inspected.checks, report.checks)
  assert.equal(inspected.reportPath, report.outputs.report)
  assert.equal(inspected.artifactsDir, report.outputs.artifactsDir)

  const text = renderText(byName.wish_build, { planId: plan.planId }, built)
  assert.match(text, /OK/)
  assert.ok(text.includes(report.outputs.report))
})

test('未构建时 board_inspect / board_check 返回提示', async () => {
  const { defs } = createTools({ build: async () => makeReport() })
  const byName: Record<string, any> = Object.fromEntries((defs as any[]).map(d => [d.name, d]))
  const inspected = await byName.board_inspect.execute({}, exec())
  assert.equal(inspected.built, false)
  assert.ok(typeof inspected.message === 'string' && inspected.message.length > 0)
  const checked = await byName.board_check.execute({}, exec())
  assert.equal(checked.ok, false)
  assert.deepEqual(checked.checks, [])
  assert.ok(checked.errors.some((e: string) => /构建|wish_build/.test(e)))
})

test('board_check 重新构建并反映 ok/validate', async () => {
  const outRoot = resolve(tmpdir(), 'wish-easyeda-tools-test')
  const calls: string[] = []
  let next = makeReport()
  const { defs } = createTools({
    outRoot,
    now: () => 123,
    build: async (opts) => { calls.push(opts.outDir); return next },
  })
  const byName: Record<string, any> = Object.fromEntries((defs as any[]).map(d => [d.name, d]))
  const plan = await byName.wish_plan.execute({ request: '555 呼吸灯' }, exec())
  await byName.wish_build.execute({ planId: plan.planId }, exec())
  const checked = await byName.board_check.execute({}, exec())
  assert.equal(checked.ok, true)
  assert.deepEqual(checked.validate, { schematic: true, pcb: true })
  assert.equal(calls.length, 2)
  assert.equal(calls[0], calls[1])
  assert.equal(calls[1], join(outRoot, plan.planId))

  next = makeReport({
    ok: false,
    validations: {
      schematic: { ok: false, errorCount: 1, problems: [], summary: null, docs: null },
      pcb: { ok: true, errorCount: 0, problems: [], summary: null, docs: null },
    },
    errors: ['boom'],
  })
  const failed = await byName.board_check.execute({}, exec())
  assert.equal(failed.ok, false)
  assert.deepEqual(failed.validate, { schematic: false, pcb: true })
  assert.deepEqual(failed.errors, ['boom'])
  assert.equal(calls.length, 3)
})

function makeExport(overrides: Partial<ExportResult> = {}): ExportResult {
  return {
    ok: true,
    outDir: 'X/exports',
    formats: ['gerber'],
    files: [{
      format: 'gerber',
      id: 'gerber',
      file: 'X/exports/pcb-gerber.zip',
      name: 'Gerber',
      type: 'application/zip',
      size: 100,
      saved: true,
      exists: true,
      bytes: 100,
    }],
    errors: [],
    ...overrides,
  }
}

test('未构建时 board_export 返回提示', async () => {
  const { defs } = createTools({ build: async () => makeReport(), export: async () => makeExport() })
  const byName: Record<string, any> = Object.fromEntries((defs as any[]).map(d => [d.name, d]))
  const res = await byName.board_export.execute({}, exec())
  assert.equal(res.ok, false)
  assert.deepEqual(res.files, [])
  assert.ok(res.errors.some((e: string) => e.includes('尚未构建')))
})

test('board_export 调用 stub export 写 manifest 并传递 formats', async () => {
  const outRoot = mkdtempSync(join(tmpdir(), 'wish-easyeda-export-test-'))
  try {
    const calls: Array<{ eprj3Path: string; outDir: string; formats?: string[] }> = []
    const report = makeReport()
    const { defs } = createTools({
      outRoot,
      now: () => 123,
      build: async () => report,
      export: async (opts) => {
        calls.push(opts)
        return makeExport({ outDir: opts.outDir, formats: opts.formats ?? ['gerber'] })
      },
    })
    const byName: Record<string, any> = Object.fromEntries((defs as any[]).map(d => [d.name, d]))
    const plan = await byName.wish_plan.execute({ request: '555 呼吸灯' }, exec())
    await byName.wish_build.execute({ planId: plan.planId }, exec())

    const res = await byName.board_export.execute({ formats: ['gerber'] }, exec())
    assert.equal(res.ok, true)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].eprj3Path, report.project.eprj3)
    assert.equal(calls[0].outDir, join(outRoot, plan.planId, 'exports'))
    assert.deepEqual(calls[0].formats, ['gerber'])
    assert.equal(res.outDir, join(outRoot, plan.planId, 'exports'))
    assert.equal(res.files.length, 1)
    assert.equal(res.manifestPath, join(outRoot, plan.planId, 'exports', 'manifest.json'))
    assert.equal(existsSync(res.manifestPath), true)
    const manifest = JSON.parse(readFileSync(res.manifestPath, 'utf8'))
    assert.equal(manifest.ok, true)

    const res2 = await byName.board_export.execute({ formats: [] }, exec())
    assert.equal(res2.ok, true)
    assert.equal(calls.length, 2)
    assert.equal(calls[1].formats, undefined)
  } finally {
    rmSync(outRoot, { recursive: true, force: true })
  }
})

test('board_export 失败时保留 errors 并渲染摘要', async () => {
  const outRoot = mkdtempSync(join(tmpdir(), 'wish-easyeda-export-fail-'))
  try {
    const stub = makeExport({ ok: false, errors: ['bom.csv: 未返回'] })
    const { defs } = createTools({
      outRoot,
      now: () => 123,
      build: async () => makeReport(),
      export: async () => stub,
    })
    const byName: Record<string, any> = Object.fromEntries((defs as any[]).map(d => [d.name, d]))
    const plan = await byName.wish_plan.execute({ request: '555 呼吸灯' }, exec())
    await byName.wish_build.execute({ planId: plan.planId }, exec())
    const res = await byName.board_export.execute({}, exec())
    assert.equal(res.ok, false)
    assert.deepEqual(res.errors, ['bom.csv: 未返回'])
    const failedText = renderText(byName.board_export, {}, res)
    assert.match(failedText, /FAILED/)
    assert.ok(failedText.includes('bom.csv: 未返回'))

    const okText = renderText(byName.board_export, {}, makeExport())
    assert.match(okText, /OK/)
    assert.ok(okText.includes('X/exports/pcb-gerber.zip'))
  } finally {
    rmSync(outRoot, { recursive: true, force: true })
  }
})

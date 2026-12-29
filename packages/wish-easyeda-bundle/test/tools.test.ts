import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createTools } from '../src/tools.ts'
import type { BuildReport } from '../../eda-pipeline/src/build.ts'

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

test('注册 4 个工具且名称正确', () => {
  const { defs } = createTools({ build: async () => makeReport() })
  assert.deepEqual(defs.map((d: any) => d.name), ['wish_plan', 'wish_build', 'board_inspect', 'board_check'])
  for (const d of defs as any[]) {
    assert.equal(d.output.schema.type, 'object')
    assert.equal(typeof d.execute, 'function')
  }
  const build = (defs as any[]).find(d => d.name === 'wish_build')
  assert.equal(build.timeoutMs, 300000)
  const check = (defs as any[]).find(d => d.name === 'board_check')
  assert.equal(check.timeoutMs, 300000)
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

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  EXPORT_FORMATS,
  buildExportInvokeCode,
  exportBoard,
  normalizeFormats,
} from '../src/export.ts'
import type { RunResult, Runner } from '../src/run.ts'

const ok = (value: unknown): RunResult => ({
  code: 0,
  stdout: JSON.stringify({ ok: true, value, logs: [], durationMs: 1 }),
  stderr: '',
  timedOut: false,
})

test('normalizeFormats 默认全部、去重小写、未知项报错', () => {
  assert.deepEqual(normalizeFormats(), [
    'gerber', 'bom', 'pnp', 'step', 'sch-pdf', 'sch-png', 'sch-svg', 'pcb-pdf', 'dxf',
  ])
  assert.equal(EXPORT_FORMATS.length, 9)
  assert.deepEqual(normalizeFormats([]), [...EXPORT_FORMATS])
  assert.deepEqual(normalizeFormats(['DXF', 'bom', 'dxf']), ['bom', 'dxf'])
  assert.throws(
    () => normalizeFormats(['nope']),
    (e: Error) => e.message.includes('不支持的导出格式') && e.message.includes('nope'),
  )
})

test('buildExportInvokeCode 按格式生成对应 API 调用', () => {
  const dir = 'C:/tmp/out'
  const pcbCode = buildExportInvokeCode(dir, ['gerber', 'bom'])
  for (const s of ['getGerberFile', 'getBomFile', 'saveFileToFileSystem', 'pcb-gerber.zip', 'bom.csv', 'bom.xlsx']) {
    assert.ok(pcbCode.includes(s), `missing ${s}`)
  }
  for (const s of ['getPngFile', 'getExportDocumentFile', 'getManufactureData', 'getPickAndPlaceFile']) {
    assert.ok(!pcbCode.includes(s), `unexpected ${s}`)
  }
  const schCode = buildExportInvokeCode(dir, ['sch-png'])
  assert.ok(schCode.includes('getPngFile'))
  assert.ok(!schCode.includes('getGerberFile'))
})

test('exportBoard 打开工程、invoke 导出、落盘核对并关闭会话', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wish-export-test-'))
  const outDir = join(dir, 'exports')
  const calls: string[][] = []
  let codePath = ''
  const item = (format: string, id: string, outName: string) => ({
    format, id, outName, returnedName: outName, type: 'application/octet-stream', size: 10, saved: true, error: null,
  })
  const runner: Runner = async (_bin, args) => {
    calls.push(args)
    if (args[0] === 'open') return ok({ sessionId: 'sid-exp' })
    if (args[0] === 'invoke') {
      codePath = args[args.indexOf('--code-file') + 1]
      const code = readFileSync(codePath, 'utf8')
      for (const outName of ['pcb-gerber.zip', 'bom.csv', 'bom.xlsx']) {
        assert.ok(code.includes(outName), `code missing ${outName}`)
        writeFileSync(join(outDir, outName), Buffer.alloc(16, 1))
      }
      return ok(JSON.stringify({
        items: [
          item('gerber', 'gerber', 'pcb-gerber.zip'),
          item('bom', 'bom.csv', 'bom.csv'),
          item('bom', 'bom.xlsx', 'bom.xlsx'),
        ],
        errors: [],
      }))
    }
    return ok({})
  }
  try {
    const res = await exportBoard('lceda-pro', {
      eprj3Path: 'P.eprj3', outDir, formats: ['gerber', 'bom'], waitMs: 0, runner,
    })
    assert.equal(res.ok, true, JSON.stringify(res.errors))
    assert.deepEqual(res.errors, [])
    assert.deepEqual(res.formats, ['gerber', 'bom'])
    assert.equal(res.outDir, outDir)
    assert.equal(res.files.length, 3)
    assert.deepEqual(res.files.map(f => `${f.format}/${f.id}`), ['gerber/gerber', 'bom/bom.csv', 'bom/bom.xlsx'])
    assert.deepEqual(res.files.map(f => f.name), ['pcb-gerber.zip', 'bom.csv', 'bom.xlsx'])
    assert.deepEqual(res.files.map(f => f.file), [
      join(outDir, 'pcb-gerber.zip'),
      join(outDir, 'bom.csv'),
      join(outDir, 'bom.xlsx'),
    ])
    for (const f of res.files) {
      assert.equal(f.saved, true)
      assert.equal(f.exists, true)
      assert.equal(f.bytes, 16)
      assert.equal(f.type, 'application/octet-stream')
      assert.equal(f.size, 10)
    }
    assert.deepEqual(calls.map(a => a[0]), ['open', 'invoke', 'session'])
    assert.equal(calls[2].at(-1), 'sid-exp')
    assert.equal(codePath.includes('wish-export-'), true)
    assert.equal(existsSync(codePath), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('exportBoard 汇总缺失项与 invoke 错误并仍关闭会话', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wish-export-partial-'))
  const outDir = join(dir, 'exports')
  const calls: string[][] = []
  const runner: Runner = async (_bin, args) => {
    calls.push(args)
    if (args[0] === 'open') return ok({ sessionId: 'sid-partial' })
    if (args[0] === 'invoke') {
      mkdirSync(outDir, { recursive: true })
      writeFileSync(join(outDir, 'pcb-gerber.zip'), Buffer.alloc(8, 1))
      return ok(JSON.stringify({
        items: [{
          format: 'gerber', id: 'gerber', outName: 'pcb-gerber.zip',
          returnedName: 'Gerber', type: 'application/zip', size: 8, saved: true, error: null,
        }],
        errors: ['sch: no pages'],
      }))
    }
    return ok({})
  }
  try {
    const res = await exportBoard('lceda-pro', {
      eprj3Path: 'P.eprj3', outDir, formats: ['gerber', 'bom'], waitMs: 0, runner,
    })
    assert.equal(res.ok, false)
    assert.ok(res.errors.some(e => e.includes('no pages')), JSON.stringify(res.errors))
    assert.ok(res.errors.some(e => e.includes('未返回')), JSON.stringify(res.errors))
    assert.deepEqual(calls.map(a => a[0]), ['open', 'invoke', 'session'])
    assert.equal(calls.filter(a => a[0] === 'session').length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('openProject 失败时 exportBoard reject 且不调用 closeSession', async () => {
  const calls: string[][] = []
  const runner: Runner = async (_bin, args) => {
    calls.push(args)
    return { code: 1, stdout: '', stderr: 'EACCES: denied', timedOut: false }
  }
  const dir = mkdtempSync(join(tmpdir(), 'wish-export-fail-'))
  try {
    await assert.rejects(
      () => exportBoard('lceda-pro', { eprj3Path: 'bad.eprj3', outDir: join(dir, 'exports'), waitMs: 0, runner }),
      /EACCES: denied/,
    )
    assert.deepEqual(calls.map(a => a[0]), ['open'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

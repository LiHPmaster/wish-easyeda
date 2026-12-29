import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  closeSession,
  invokeCode,
  invokeCodeFile,
  openProject,
  parseOpenSessionId,
  readbackProject,
  type ReadbackResult,
} from '../src/readback.ts'
import type { RunResult, Runner } from '../src/run.ts'

const ok = (value: unknown): RunResult => ({
  code: 0,
  stdout: JSON.stringify({ ok: true, value, logs: [], durationMs: 1 }),
  stderr: '',
  timedOut: false,
})

test('parseOpenSessionId 解析成功与失败', () => {
  assert.equal(
    parseOpenSessionId('{"ok":true,"value":{"sessionId":"abc-123","headless":true},"durationMs":5}'),
    'abc-123',
  )
  assert.throws(() => parseOpenSessionId('{"ok":false,"error":{"code":"NO_SESSION","message":"boom"}}'), /NO_SESSION: boom/)
  assert.throws(() => parseOpenSessionId('{"ok":true,"value":{}}'), /missing value.sessionId/)
  assert.throws(() => parseOpenSessionId('not json'), /invalid JSON/)
})

test('openProject 拼装 headless offline 参数并返回 sessionId', async () => {
  const calls: Array<{ bin: string; args: string[]; timeoutMs: number }> = []
  const runner: Runner = async (bin, args, timeoutMs) => {
    calls.push({ bin, args, timeoutMs })
    return ok({ sessionId: 'sid-1', path: 'P.eprj3', headless: true, mode: 'OFFLINE' })
  }
  const sid = await openProject('lceda-pro', 'C:/tmp/P.eprj3', { runner })
  assert.equal(sid, 'sid-1')
  assert.deepEqual(calls, [
    { bin: 'lceda-pro', args: ['open', '--headless', '--path', 'C:/tmp/P.eprj3', '--mode', 'offline'], timeoutMs: 60000 },
  ])
})

test('openProject 失败时带 stderr/stdout 摘要', async () => {
  const runner: Runner = async () => ({ code: 1, stdout: '', stderr: 'EACCES: denied', timedOut: false })
  await assert.rejects(() => openProject('lceda-pro', 'bad.eprj3', { runner }), /EACCES: denied/)
})

test('invokeCodeFile / invokeCode 传递参数与超时并解析 value', async () => {
  const calls: Array<{ args: string[]; timeoutMs: number }> = []
  const runner: Runner = async (_bin, args, timeoutMs) => {
    calls.push({ args, timeoutMs })
    return ok({ hello: args.includes('--code-file') ? 'file' : 'inline' })
  }
  assert.deepEqual(await invokeCodeFile('lceda-pro', 'sid-1', 'C:/tmp/code.js', { runner, timeoutMs: 5000 }), { hello: 'file' })
  assert.deepEqual(await invokeCode('lceda-pro', 'sid-1', 'return 1', { runner, timeoutMs: 7000 }), { hello: 'inline' })
  assert.deepEqual(calls, [
    { args: ['invoke', '--session', 'sid-1', '--code-file', 'C:/tmp/code.js', '--timeout', '5000'], timeoutMs: 20000 },
    { args: ['invoke', '--session', 'sid-1', '--code', 'return 1', '--timeout', '7000'], timeoutMs: 22000 },
  ])
})

test('invoke 在 ok:false 或超时时抛错并带摘要', async () => {
  const failRunner: Runner = async () => ({
    code: 0,
    stdout: JSON.stringify({ ok: false, error: { code: 'CODE_ERROR', message: 'ReferenceError: x' } }),
    stderr: 'stack here',
    timedOut: false,
  })
  await assert.rejects(() => invokeCode('lceda-pro', 'sid', 'x', { runner: failRunner }), /CODE_ERROR: ReferenceError: x.*stack here/)
  const timeoutRunner: Runner = async () => ({ code: 1, stdout: '', stderr: 'slow', timedOut: true })
  await assert.rejects(() => invokeCode('lceda-pro', 'sid', 'x', { runner: timeoutRunner }), /timed out.*slow/)
})

test('closeSession 拼装参数并检查结果', async () => {
  const calls: string[][] = []
  const runner: Runner = async (_bin, args) => {
    calls.push(args)
    return ok({ closed: true })
  }
  await closeSession('lceda-pro', 'sid-9', { runner })
  assert.deepEqual(calls, [['session', 'close', '--session', 'sid-9']])
  const bad: Runner = async () => ({ code: 0, stdout: '{"ok":false,"error":{"code":"NO_SUCH_SESSION"}}', stderr: '', timedOut: false })
  await assert.rejects(() => closeSession('lceda-pro', 'sid-9', { runner: bad }), /NO_SUCH_SESSION/)
})

test('readbackProject 写临时代码、返回结构化结果并 finally 关闭会话', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wish-readback-test-'))
  const outDir = join(dir, 'out')
  const calls: string[][] = []
  let seenCode = ''
  const result: ReadbackResult = {
    pages: [{ name: 'P1', uuid: 'ea6d0c40a1576515', parent: 'e29c1d7709c34a2e' }],
    pcbs: [{ name: 'PCB1', uuid: '31fcc6617aca97ff' }],
    netlist: { version: '2.0.0', components: {} },
    netlistProtel: 'PROTEL NETLIST 2.0\r\n',
    consistent: { ok: true, timeout: false },
    schDrc: [],
    pcbDrc: { state: 'failed', totalCount: 4 },
    bomFiles: [{ kind: 'sch', file: join(outDir, 'sch-bom.csv'), size: 362, saved: true }],
    imageFiles: [{ kind: 'sch', name: 'P1', file: join(outDir, 'sch-sheet.png'), size: 100, type: 'image/png', saved: true }],
    errors: [],
  }
  const runner: Runner = async (_bin, args) => {
    calls.push(args)
    if (args[0] === 'open') return ok({ sessionId: 'sid-rb' })
    if (args[0] === 'invoke') {
      const codePath = args[args.indexOf('--code-file') + 1]
      seenCode = readFileSync(codePath, 'utf8')
      return ok(JSON.stringify(result))
    }
    return ok({})
  }
  try {
    const got = await readbackProject('lceda-pro', { eprj3Path: 'P.eprj3', outDir, waitMs: 0, timeoutMs: 1234, runner })
    assert.deepEqual(got, result)
    assert.equal(existsSync(outDir), true)
    assert.deepEqual(calls.map(a => a[0]), ['open', 'invoke', 'session'])
    assert.equal(calls[2].at(-1), 'sid-rb')
    assert.match(calls[1].join(' '), /--code-file .*wish-readback-.*\.js --timeout 1234/)
    assert.match(seenCode, /getNetlist\("JLCEDA"\)/)
    assert.match(seenCode, /getNetlist\("Protel2"\)/)
    assert.match(seenCode, /sch_Drc\.check\(true, false, true\)/)
    assert.match(seenCode, /pcb_Drc\.checkDetailed\(\)/)
    assert.match(seenCode, /saveFileToFileSystem/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('readbackProject 在 invoke 失败时仍关闭会话并抛出', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wish-readback-fail-'))
  const calls: string[][] = []
  const runner: Runner = async (_bin, args) => {
    calls.push(args)
    if (args[0] === 'open') return ok({ sessionId: 'sid-fail' })
    if (args[0] === 'invoke') {
      return { code: 0, stdout: JSON.stringify({ ok: false, error: { code: 'CODE_ERROR', message: 'kaboom' } }), stderr: '', timedOut: false }
    }
    return ok({})
  }
  try {
    await assert.rejects(
      () => readbackProject('lceda-pro', { eprj3Path: 'P.eprj3', outDir: join(dir, 'out'), waitMs: 0, runner }),
      /CODE_ERROR: kaboom/,
    )
    assert.deepEqual(calls.map(a => a[0]), ['open', 'invoke', 'session'])
    assert.equal(calls[2].at(-1), 'sid-fail')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

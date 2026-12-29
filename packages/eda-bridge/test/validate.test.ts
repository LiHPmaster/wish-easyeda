import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validateFile } from '../src/validate.ts'
import type { RunResult, Runner } from '../src/run.ts'

const ok = (value: unknown): RunResult => ({
  code: 0,
  stdout: JSON.stringify({ ok: true, value, logs: [], durationMs: 1 }),
  stderr: '',
  timedOut: false,
})

test('validateFile 解析 problems/summary/docs 并转义 Windows 路径', async () => {
  const calls: Array<{ bin: string; args: string[]; timeoutMs: number }> = []
  const runner: Runner = async (bin, args, timeoutMs) => {
    calls.push({ bin, args, timeoutMs })
    return ok({
      ok: true,
      summary: { error: 0, warning: 1 },
      docs: [{ name: 'x' }],
      problems: [{ severity: 'warning', message: 'W' }],
    })
  }
  const res = await validateFile('lceda-pro', 'C:\\tmp\\a.epcb2', { runner, timeoutMs: 5000 })
  assert.deepEqual(res, {
    ok: true,
    errorCount: 0,
    problems: [{ severity: 'warning', message: 'W' }],
    summary: { error: 0, warning: 1 },
    docs: [{ name: 'x' }],
  })
  assert.deepEqual(calls, [
    { bin: 'lceda-pro', args: ['format', 'validate', '--file', 'C:/tmp/a.epcb2'], timeoutMs: 5000 },
  ])
})

test('validateFile error problem 与大小写不敏感', async () => {
  const runner: Runner = async () =>
    ok({ ok: true, problems: [{ severity: 'error', message: 'bad' }] })
  const res = await validateFile('lceda-pro', 'a.epcb2', { runner })
  assert.equal(res.ok, false)
  assert.equal(res.errorCount, 1)
  assert.deepEqual(res.problems, [{ severity: 'error', message: 'bad' }])

  const upper: Runner = async () =>
    ok({ ok: true, problems: [{ severity: 'ERROR', message: 'BAD' }] })
  const res2 = await validateFile('lceda-pro', 'a.epcb2', { runner: upper })
  assert.equal(res2.ok, false)
  assert.equal(res2.errorCount, 1)
})

test('validateFile inner ok 缺省与 false', async () => {
  const missing: Runner = async () => ok({ problems: [] })
  assert.equal((await validateFile('lceda-pro', 'a.epcb2', { runner: missing })).ok, true)

  const falseInner: Runner = async () => ok({ ok: false, problems: [] })
  assert.equal((await validateFile('lceda-pro', 'a.epcb2', { runner: falseInner })).ok, false)
})

test('validateFile runner 异常路径 reject', async () => {
  const timeoutRunner: Runner = async () => ({ code: 1, stdout: '', stderr: 'slow', timedOut: true })
  await assert.rejects(() => validateFile('lceda-pro', 'a.epcb2', { runner: timeoutRunner }), /timed out/)

  const badJson: Runner = async () => ({ code: 0, stdout: 'not json', stderr: '', timedOut: false })
  await assert.rejects(() => validateFile('lceda-pro', 'a.epcb2', { runner: badJson }), /invalid JSON/)

  const outerFail: Runner = async () => ({
    code: 0,
    stdout: JSON.stringify({ ok: false, error: { code: 'VALIDATE_ERROR', message: 'boom' } }),
    stderr: '',
    timedOut: false,
  })
  await assert.rejects(
    () => validateFile('lceda-pro', 'a.epcb2', { runner: outerFail }),
    /VALIDATE_ERROR: boom/,
  )
})

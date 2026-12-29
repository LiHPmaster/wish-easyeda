import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runLceda } from '../src/run.ts'

test('runLceda 传递参数与默认超时给 runner', async () => {
  const calls: any[] = []
  const res = await runLceda('lceda-pro', ['--help'], {
    runner: async (bin, args, timeoutMs) => {
      calls.push({ bin, args, timeoutMs })
      return { code: 0, stdout: 'ok', stderr: '', timedOut: false }
    },
  })
  assert.equal(res.stdout, 'ok')
  assert.deepEqual(calls, [{ bin: 'lceda-pro', args: ['--help'], timeoutMs: 120000 }])
})

test('runLceda 透传自定义超时', async () => {
  let seen = 0
  await runLceda('lceda-pro', ['doctor'], {
    timeoutMs: 5000,
    runner: async (_b, _a, timeoutMs) => {
      seen = timeoutMs
      return { code: 0, stdout: '', stderr: '', timedOut: false }
    },
  })
  assert.equal(seen, 5000)
})

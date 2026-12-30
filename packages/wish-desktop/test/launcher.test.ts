import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { browserCandidates, findBrowser, parseLauncherArgs, pickAvailablePort } from '../../../bin/wish-easyeda-app.mjs'

test('parseLauncherArgs 解析端口与模式开关', () => {
  assert.deepEqual(parseLauncherArgs([]), { port: 3210, printUrl: false, noWindow: false, help: false })
  assert.deepEqual(parseLauncherArgs(['--port', '3456', '--print-url']), { port: 3456, printUrl: true, noWindow: false, help: false })
  assert.deepEqual(parseLauncherArgs(['--port=4000', '--no-window']), { port: 4000, printUrl: false, noWindow: true, help: false })
  assert.equal(parseLauncherArgs(['--port', 'abc']).port, 3210)
  assert.equal(parseLauncherArgs(['--help']).help, true)
})

test('findBrowser 优先 Edge 并支持 Chrome 回退', () => {
  const env = { 'ProgramFiles(x86)': 'C:\\PF86', ProgramFiles: 'C:\\PF', LOCALAPPDATA: 'C:\\LOCAL' }
  const candidates = browserCandidates('win32', env)
  const edge86 = join('C:\\PF86', 'Microsoft', 'Edge', 'Application', 'msedge.exe')
  assert.equal(candidates[0], edge86)

  assert.equal(findBrowser('win32', env, (p: string) => p === edge86), edge86)

  const chrome = join('C:\\PF', 'Google', 'Chrome', 'Application', 'chrome.exe')
  assert.equal(findBrowser('win32', env, (p: string) => p === chrome), chrome)

  assert.equal(findBrowser('win32', env, () => false), null)
})

test('pickAvailablePort 跳过占用端口', async () => {
  const taken = new Set([3210, 3211])
  assert.equal(await pickAvailablePort(3210, async (p: number) => !taken.has(p)), 3212)
  assert.equal(await pickAvailablePort(3210, async () => true), 3210)
  assert.equal(await pickAvailablePort(3210, async () => false), null)
})

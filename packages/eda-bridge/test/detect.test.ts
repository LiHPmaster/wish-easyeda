import { test } from 'node:test'
import assert from 'node:assert/strict'
import { detectLceda, parseHelp } from '../src/detect.ts'

const HELP = `JLCEDA Pro 4.1.140.8cc86230

Usage:
  lceda-pro <command> [options]
`

test('解析 lceda-pro 帮助版本行', () => {
  assert.deepEqual(parseHelp(HELP), { edition: 'lceda-pro', version: '4.1.140.8cc86230' })
})

test('识别国际版', () => {
  assert.deepEqual(parseHelp('EasyEDA Pro 4.1.118\n'), { edition: 'easyeda-pro', version: '4.1.118' })
})

test('无法识别的帮助文本返回空对象', () => {
  assert.deepEqual(parseHelp('whatever'), {})
})

test('优先使用 WISH_LCEDA_BIN，失败后尝试 lceda-pro', async () => {
  const calls: string[] = []
  const info = await detectLceda({
    env: { WISH_LCEDA_BIN: 'custom-bin' } as any,
    execHelp: async (bin) => {
      calls.push(bin)
      if (bin === 'custom-bin') throw new Error('not found')
      return HELP
    },
  })
  assert.equal(info.ok, true)
  assert.equal(info.bin, 'lceda-pro')
  assert.equal(info.version, '4.1.140.8cc86230')
  assert.deepEqual(calls, ['custom-bin', 'lceda-pro'])
})

test('全部候选失败返回 ok:false 与错误信息', async () => {
  const info = await detectLceda({
    env: {} as any,
    execHelp: async (bin) => { throw new Error(`${bin} missing`) },
  })
  assert.equal(info.ok, false)
  assert.match(info.error ?? '', /lceda-pro/)
})

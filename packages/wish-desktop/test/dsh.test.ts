import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DSH_BIN,
  ensureProfile,
  normalizeNotification,
  normalizeSessionEvent,
  resolveRepoRoot,
  writeModelPatch,
} from '../src/dsh.ts'

test('resolveRepoRoot 与 DSH_BIN 可用', () => {
  const root = resolveRepoRoot()
  assert.ok(existsSync(join(root, 'packages', 'wish-easyeda-bundle')))
  assert.ok(existsSync(DSH_BIN), `DSH_BIN not found: ${DSH_BIN}`)
})

test('normalizeSessionEvent: user/message 仅提取用户来源文本', () => {
  const evt = {
    type: 'user/message',
    seq: 1,
    time: 1,
    data: {
      role: 'user',
      source: { kind: 'user' },
      content: [{ type: 'text', text: '做个 555 呼吸灯' }],
    },
  }
  assert.deepEqual(normalizeSessionEvent(evt), [{ kind: 'user', text: '做个 555 呼吸灯' }])
  const injected = {
    ...evt,
    data: { ...evt.data, source: { kind: 'parent' } },
  }
  assert.deepEqual(normalizeSessionEvent(injected), [])
})

test('normalizeSessionEvent: assistant/message 提取文本与工具调用', () => {
  const evt = {
    type: 'assistant/message',
    seq: 4,
    time: 4,
    data: {
      turn: 1,
      step: 1,
      message: {
        role: 'assistant',
        content: [
          { type: 'text', text: '先规划方案' },
          { type: 'tool-call', id: 'call_1', name: 'wish_plan', arguments: '{"request":"555"}' },
        ],
      },
      stream: [],
    },
  }
  assert.deepEqual(normalizeSessionEvent(evt), [{
    kind: 'assistant',
    text: '先规划方案',
    toolCalls: [{ callId: 'call_1', name: 'wish_plan', arguments: '{"request":"555"}' }],
  }])
})

test('normalizeSessionEvent: assistant/attempt 支持压缩记录与原始 chunk', () => {
  const compact = {
    type: 'assistant/attempt',
    seq: 2,
    time: 2,
    data: {
      turn: 1,
      step: 1,
      stream: [
        { type: 'text-chunks', time0: 1, index: 0, dt: [1, 1], texts: ['你', '好'] },
        { type: 'reasoning-chunks', time0: 1, index: 1, dt: [], texts: ['思考'] },
        { type: 'chunk', time: 2, chunk: { type: 'text-delta', index: 0, text: '！' } },
      ],
    },
  }
  assert.deepEqual(normalizeSessionEvent(compact), [
    { kind: 'delta', text: '你好' },
    { kind: 'delta', text: '！' },
  ])

  const rawChunks = {
    ...compact,
    data: {
      ...compact.data,
      stream: [
        { type: 'chunk', time: 1, chunk: { type: 'text-delta', index: 0, text: 'ab' } },
        { type: 'chunk', time: 2, chunk: { type: 'reasoning-delta', index: 1, text: '思考' } },
      ],
    },
  }
  assert.deepEqual(normalizeSessionEvent(rawChunks), [{ kind: 'delta', text: 'ab' }])

  const failed = {
    ...compact,
    data: {
      ...compact.data,
      stream: [
        { type: 'chunk', time: 1, chunk: { type: 'finish', reason: { kind: 'error', failure: { message: '请求失败', code: 'QUOTA' } } } },
      ],
    },
  }
  assert.deepEqual(normalizeSessionEvent(failed), [{ kind: 'error', message: '请求失败' }])
})

test('normalizeSessionEvent: tool/call、tool/result 与 turn/end', () => {
  assert.deepEqual(normalizeSessionEvent({
    type: 'tool/call',
    seq: 3,
    time: 3,
    data: { turn: 1, step: 1, callId: 'call_1', name: 'wish_build', arguments: '{"planId":"p1"}' },
  }), [{ kind: 'tool-call', callId: 'call_1', name: 'wish_build', arguments: '{"planId":"p1"}' }])

  const longText = 'x'.repeat(500)
  assert.deepEqual(normalizeSessionEvent({
    type: 'tool/result',
    seq: 4,
    time: 4,
    data: {
      turn: 1,
      step: 1,
      message: { role: 'tool', isError: false, toolCallId: 'call_1', content: [{ type: 'text', text: longText }] },
    },
  }), [{ kind: 'tool-result', callId: 'call_1', isError: false, summary: 'x'.repeat(400) }])

  assert.deepEqual(normalizeSessionEvent({
    type: 'turn/end',
    seq: 5,
    time: 5,
    data: { turn: 1, reason: { kind: 'completed' } },
  }), [{ kind: 'turn-end', reason: 'completed' }])

  assert.deepEqual(normalizeSessionEvent({ type: 'step/start', seq: 1, time: 1, data: {} }), [])
})

test('normalizeNotification 处理 session.event 与 session.status', () => {
  assert.deepEqual(normalizeNotification('session.status', { sessionId: 's1', status: 'running' }), [
    { kind: 'status', status: 'running', sessionId: 's1' },
  ])
  assert.deepEqual(normalizeNotification('session.event', {
    sessionId: 's1',
    event: {
      type: 'user/message',
      seq: 1,
      time: 1,
      data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] },
    },
  }), [{ kind: 'user', text: 'hi', sessionId: 's1' }])
  assert.deepEqual(normalizeNotification('other', {}), [])
})

test('writeModelPatch 生成两种协议格式且不含密钥', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wish-desktop-patch-'))
  try {
    const openaiFile = join(dir, 'openai.yml')
    writeModelPatch(openaiFile, {
      format: 'openai',
      baseURL: "https://gw.test/v1?x='quoted'",
      apiKey: 'sk-never-write',
      model: "my'model",
      onboarded: true,
    })
    const openai = readFileSync(openaiFile, 'utf8')
    assert.match(openai, /name: '@deepseek-ai\/dsh-llm-pi-ai\/provider'/)
    assert.match(openai, /provider: 'wish-model'/)
    assert.match(openai, /apiKeyEnv: 'WISH_MODEL_API_KEY'/)
    assert.match(openai, /api: 'openai-completions'/)
    assert.match(openai, /baseURL: 'https:\/\/gw\.test\/v1\?x=''quoted'''/)
    assert.match(openai, /- id: 'my''model'/)
    assert.equal(openai.includes('sk-never-write'), false)

    const anthropicFile = join(dir, 'anthropic.yml')
    writeModelPatch(anthropicFile, {
      format: 'anthropic',
      baseURL: 'https://api.anthropic.com/v1',
      apiKey: 'sk-never-write',
      model: 'claude-sonnet-4-5',
      onboarded: true,
    })
    assert.match(readFileSync(anthropicFile, 'utf8'), /api: 'anthropic-messages'/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('ensureProfile 创建 profile 并幂等添加 bundle', async () => {
  const home = mkdtempSync(join(tmpdir(), 'wish-desktop-profile-'))
  try {
    const dshHome = join(home, 'dsh-home')
    const first = await ensureProfile(dshHome)
    assert.equal(first.created, true)
    assert.equal(first.added, true)
    const pkgPath = join(dshHome, 'profiles', 'wish-app', 'package.json')
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
    assert.ok(pkg.dsh.profile.bundles.includes('wish-easyeda-bundle'))
    assert.ok(pkg.dependencies['wish-easyeda-bundle'].startsWith('link:'))

    const second = await ensureProfile(dshHome)
    assert.equal(second.created, false)
    assert.equal(second.added, false)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

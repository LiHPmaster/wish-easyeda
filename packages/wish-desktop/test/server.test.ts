import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAppServer } from '../src/server.ts'
import { loadConfig } from '../src/config.ts'

const FAKE_EASYEDA = {
  ok: true,
  detected: true,
  bin: 'lceda-pro',
  version: '4.1.70',
  edition: 'lceda-pro' as const,
}

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

async function api(url: string, path: string, init?: RequestInit) {
  const res = await fetch(`${url}${path}`, init)
  const body = await res.json().catch(() => null)
  return { status: res.status, body, headers: res.headers }
}

interface SseEvent {
  event: string
  data: any
}

function openSse(url: string): { events: SseEvent[]; waitFor: (pred: (events: SseEvent[]) => boolean, ms: number) => Promise<void>; close: () => void } {
  const events: SseEvent[] = []
  let buffer = ''
  const req = httpRequest(`${url}/api/events`, { method: 'GET' })
  req.on('response', (res) => {
    res.setEncoding('utf8')
    res.on('data', (chunk: string) => {
      buffer += chunk
      for (;;) {
        const idx = buffer.indexOf('\n\n')
        if (idx < 0) break
        const frame = buffer.slice(0, idx)
        buffer = buffer.slice(idx + 2)
        let event = 'message'
        const dataLines: string[] = []
        for (const line of frame.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim()
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
        }
        if (dataLines.length > 0) {
          try {
            events.push({ event, data: JSON.parse(dataLines.join('\n')) })
          } catch { /* ignore heartbeat or malformed */ }
        }
      }
    })
  })
  req.end()
  return {
    events,
    async waitFor(pred, ms) {
      const deadline = Date.now() + ms
      while (Date.now() < deadline) {
        if (pred(events)) return
        await new Promise(r => setTimeout(r, 20))
      }
      throw new Error(`SSE timeout; got ${JSON.stringify(events.map(e => [e.event, e.data?.kind ?? e.data]))}`)
    },
    close() {
      req.destroy()
    },
  }
}

test('无配置时 onboardingRequired=true 且状态完整', async () => {
  const home = tempDir('wish-desktop-srv-')
  const app = await createAppServer({
    port: 0,
    home,
    stub: true,
    detectEasyeda: async () => FAKE_EASYEDA as any,
  })
  try {
    const res = await api(app.url, '/api/status')
    assert.equal(res.status, 200)
    assert.equal(res.body.ok, true)
    assert.equal(res.body.onboardingRequired, true)
    assert.equal(res.body.config, null)
    assert.equal(res.body.stub, true)
    assert.equal(res.body.easyeda.detected, true)
    assert.equal(res.body.easyeda.version, '4.1.70')
    assert.equal(res.body.home, home)
    assert.ok(res.body.workspace.startsWith(home))
  } finally {
    await app.close()
    rmSync(home, { recursive: true, force: true })
  }
})

test('PUT /api/config 校验、保存、脱敏与沿用旧 Key', async () => {
  const home = tempDir('wish-desktop-srv-')
  const app = await createAppServer({ port: 0, home, stub: true, detectEasyeda: async () => FAKE_EASYEDA as any })
  try {
    const bad = await api(app.url, '/api/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ format: 'openai', baseURL: 'not-a-url', apiKey: 'sk-1', model: 'm' }),
    })
    assert.equal(bad.status, 400)
    assert.equal(bad.body.ok, false)
    assert.match(bad.body.error, /http/)

    const ok = await api(app.url, '/api/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ format: 'openai', baseURL: 'https://api.example.com/v1', apiKey: 'sk-secret', model: 'gpt-4o-mini' }),
    })
    assert.equal(ok.status, 200)
    assert.equal(ok.body.ok, true)
    assert.equal(ok.body.config.hasApiKey, true)
    assert.equal(ok.body.config.onboarded, true)
    assert.equal(JSON.stringify(ok.body).includes('sk-secret'), false)
    assert.equal(loadConfig(home)?.apiKey, 'sk-secret')

    const status = await api(app.url, '/api/status')
    assert.equal(status.body.onboardingRequired, false)
    assert.equal(status.body.config.model, 'gpt-4o-mini')

    const update = await api(app.url, '/api/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ format: 'anthropic', baseURL: 'https://api.anthropic.com/v1', apiKey: '', model: 'claude-sonnet-4-5' }),
    })
    assert.equal(update.status, 200)
    assert.equal(update.body.config.format, 'anthropic')
    assert.equal(loadConfig(home)?.apiKey, 'sk-secret')
  } finally {
    await app.close()
    rmSync(home, { recursive: true, force: true })
  }
})

test('stub 模式 chat 通过 SSE 推送完整事件序列且 board 为空', async () => {
  const home = tempDir('wish-desktop-srv-')
  const app = await createAppServer({
    port: 0,
    home,
    stub: true,
    stubDelayMs: 5,
    detectEasyeda: async () => FAKE_EASYEDA as any,
  })
  try {
    const noCfg = await api(app.url, '/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '做一个 555 呼吸灯板' }),
    })
    assert.equal(noCfg.status, 400)
    assert.equal(noCfg.body.ok, false)

    await api(app.url, '/api/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ format: 'openai', baseURL: 'https://api.example.com/v1', apiKey: 'sk-test', model: 'gpt-4o-mini' }),
    })

    const sse = openSse(app.url)
    await sse.waitFor(events => events.some(e => e.event === 'snapshot'), 2000)
    const snap = sse.events.find(e => e.event === 'snapshot')!
    assert.equal(snap.data.running, false)
    assert.deepEqual(snap.data.messages, [])

    const empty = await api(app.url, '/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '   ' }),
    })
    assert.equal(empty.status, 400)

    const chat = await api(app.url, '/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '做一个 USB-C 充电 555 呼吸灯板' }),
    })
    assert.equal(chat.status, 200)
    assert.equal(chat.body.ok, true)
    assert.equal(typeof chat.body.sessionId, 'string')
    assert.ok(chat.body.sessionId.length > 0)

    await sse.waitFor(events => events.some(e => e.event === 'message' && e.data.kind === 'turn-end'), 4000)
    const kinds = sse.events.filter(e => e.event === 'message').map(e => e.data.kind)
    for (const k of ['user', 'delta', 'tool-call', 'tool-result', 'assistant', 'turn-end']) {
      assert.ok(kinds.includes(k), `missing ${k}: ${kinds.join(',')}`)
    }
    const user = sse.events.find(e => e.data.kind === 'user')!
    assert.equal(user.data.text, '做一个 USB-C 充电 555 呼吸灯板')
    const toolCall = sse.events.find(e => e.data.kind === 'tool-call')!
    assert.equal(toolCall.data.name, 'wish_build')

    const board = await api(app.url, '/api/board')
    assert.equal(board.status, 200)
    assert.equal(board.body.ok, true)
    assert.equal(board.body.board, null)
    sse.close()
  } finally {
    await app.close()
    rmSync(home, { recursive: true, force: true })
  }
})

test('board 扫描 report.json 并只提供白名单制品', async () => {
  const home = tempDir('wish-desktop-srv-')
  const app = await createAppServer({ port: 0, home, stub: true, detectEasyeda: async () => FAKE_EASYEDA as any })
  try {
    const dir = join(home, 'workspace', 'wish-out', 'plan-demo')
    const artifacts = join(dir, 'artifacts')
    mkdirSync(artifacts, { recursive: true })
    writeFileSync(join(artifacts, 'sch-sheet.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    writeFileSync(join(artifacts, 'pcb-board.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    writeFileSync(join(artifacts, 'sch-bom.csv'), 'a,b\n1,2\n')
    writeFileSync(join(dir, 'report.json'), JSON.stringify({
      ok: true,
      generatedAt: '2026-12-30T00:00:00.000Z',
      generated: { schRecords: 10, pcbRecords: 20, lines: 5, vias: 2, components: 8 },
      project: { dir: join(dir, 'project'), eprj3: join(dir, 'project', 'Proj.eprj3') },
      checks: [
        { ruleId: 'netlist', ok: true, total: 3, violations: [] },
        { ruleId: 'sch-drc', ok: false, total: 1, violations: [{ message: '未连接' }] },
      ],
    }))
    mkdirSync(join(dir, 'exports'), { recursive: true })
    writeFileSync(join(dir, 'exports', 'manifest.json'), JSON.stringify({
      ok: true,
      formats: ['gerber', 'bom'],
      files: [{ format: 'gerber', id: 'gerber', saved: true, exists: true }, { format: 'bom', id: 'bom.csv', saved: true, exists: true }],
      errors: [],
    }))

    const res = await api(app.url, '/api/board')
    assert.equal(res.status, 200)
    const board = res.body.board
    assert.ok(board)
    assert.equal(board.planId, 'plan-demo')
    assert.equal(board.artifacts.schPng, '/api/board/artifact?name=sch-sheet.png')
    assert.equal(board.artifacts.pcbPng, '/api/board/artifact?name=pcb-board.png')
    assert.equal(board.artifacts.schBom, '/api/board/artifact?name=sch-bom.csv')
    assert.equal(board.artifacts.pcbBom, '/api/board/artifact?name=pcb-bom.csv')
    assert.equal(board.checks.length, 2)
    assert.equal(board.generated.lines, 5)
    assert.equal(board.exports.fileCount, 2)

    const img = await fetch(`${app.url}/api/board/artifact?name=sch-sheet.png`)
    assert.equal(img.status, 200)
    assert.match(img.headers.get('content-type') ?? '', /image\/png/)
    assert.deepEqual([...new Uint8Array(await img.arrayBuffer())], [0x89, 0x50, 0x4e, 0x47])

    const csv = await fetch(`${app.url}/api/board/artifact?name=sch-bom.csv`)
    assert.equal(csv.status, 200)
    assert.equal(await csv.text(), 'a,b\n1,2\n')

    const traversal = await fetch(`${app.url}/api/board/artifact?name=${encodeURIComponent('../report.json')}`)
    assert.equal(traversal.status, 404)
    const notWhitelisted = await fetch(`${app.url}/api/board/artifact?name=report.json`)
    assert.equal(notWhitelisted.status, 404)
  } finally {
    await app.close()
    rmSync(home, { recursive: true, force: true })
  }
})

test('静态资源与未知路由、路径穿越返回 404', async () => {
  const home = tempDir('wish-desktop-srv-')
  const app = await createAppServer({ port: 0, home, stub: true, detectEasyeda: async () => FAKE_EASYEDA as any })
  try {
    const unknown = await api(app.url, '/api/nope')
    assert.equal(unknown.status, 404)
    assert.equal(unknown.body.ok, false)

    const traversal = await fetch(`${app.url}/assets/..%2f..%2fpackage.json`)
    assert.equal(traversal.status, 404)
    const dotdot = await fetch(`${app.url}/..%2fpackage.json`)
    assert.equal(dotdot.status, 404)
  } finally {
    await app.close()
    rmSync(home, { recursive: true, force: true })
  }
})

test('真实模式通过注入的 DSH 客户端启动并串行化会话', async () => {
  const home = tempDir('wish-desktop-srv-')
  const calls: any = { start: null, initialize: null, queries: [], shutdown: 0, notifications: [] as any[] }
  let exitCb: any = null
  const fakeClient = {
    start(opts: any) { calls.start = opts },
    onNotification(cb: any) { calls.notifications.push(cb) },
    onExit(cb: any) { exitCb = cb },
    async initialize(opts: any) { calls.initialize = opts; return { serverInfo: { name: 'deepseek-harness-sdk-runtime', version: '0.0.1' } } },
    async query(sessionId: string, text: string) { calls.queries.push({ sessionId, text }); return { kind: 'prompt', messageId: 'm1' } },
    async shutdown() { calls.shutdown++ },
  }
  const app = await createAppServer({
    port: 0,
    home,
    stub: false,
    detectEasyeda: async () => FAKE_EASYEDA as any,
    dshClientFactory: () => fakeClient as any,
  })
  try {
    await api(app.url, '/api/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ format: 'anthropic', baseURL: 'https://api.anthropic.com/v1', apiKey: 'sk-live-test', model: 'claude-sonnet-4-5' }),
    })
    const sse = openSse(app.url)
    await sse.waitFor(events => events.some(e => e.event === 'snapshot'), 2000)

    const chat = await api(app.url, '/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '做个呼吸灯' }),
    })
    assert.equal(chat.status, 200)
    assert.equal(chat.body.ok, true)
    assert.equal(calls.start.apiKey, 'sk-live-test')
    assert.match(calls.start.patchFile, /model.*\.ya?ml$/)
    assert.equal(calls.initialize.provider, 'wish-model')
    assert.equal(calls.initialize.model, 'claude-sonnet-4-5')
    assert.ok(existsSync(calls.initialize.cwd))
    assert.equal(calls.queries.length, 1)
    assert.equal(calls.queries[0].sessionId, chat.body.sessionId)
    assert.equal(calls.queries[0].text, '做个呼吸灯')
    const patch = await import('node:fs').then(fs => fs.readFileSync(calls.start.patchFile, 'utf8'))
    assert.equal(patch.includes('sk-live-test'), false)
    assert.match(patch, /api: 'anthropic-messages'/)

    const busy = await api(app.url, '/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '再来一次' }),
    })
    assert.equal(busy.status, 409)
    assert.equal(busy.body.ok, false)

    calls.notifications[0]({ kind: 'delta', text: '正在思考', sessionId: chat.body.sessionId })
    calls.notifications[0]({ kind: 'turn-end', reason: 'completed', sessionId: chat.body.sessionId })
    await sse.waitFor(events => events.some(e => e.data.kind === 'turn-end'), 2000)

    const again = await api(app.url, '/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: chat.body.sessionId, text: '继续' }),
    })
    assert.equal(again.status, 200)
    assert.equal(calls.queries.length, 2)
    assert.equal(calls.queries[1].sessionId, chat.body.sessionId)

    calls.notifications[0]({ kind: 'turn-end', reason: 'completed', sessionId: chat.body.sessionId })
    await new Promise(r => setTimeout(r, 20))

    await api(app.url, '/api/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ format: 'openai', baseURL: 'https://api.openai.com/v1', apiKey: '', model: 'gpt-4o-mini' }),
    })
    assert.equal(calls.shutdown, 1)
    sse.close()
  } finally {
    await app.close()
    rmSync(home, { recursive: true, force: true })
  }
})

test('POST /api/export 使用注入 runner 并返回结果', async () => {
  const home = tempDir('wish-desktop-srv-')
  let runnerDir = ''
  const app = await createAppServer({
    port: 0,
    home,
    stub: true,
    detectEasyeda: async () => FAKE_EASYEDA as any,
    exportRunner: async ({ dir }: { dir: string }) => {
      runnerDir = dir
      return { code: 0, stdout: '导出完成', stderr: '' }
    },
  })
  try {
    const res = await api(app.url, '/api/export', { method: 'POST' })
    assert.equal(res.status, 200)
    assert.equal(res.body.ok, true)
    assert.equal(res.body.dir, join(home, 'workspace', 'wish-out', 'ui-case1'))
    assert.equal(runnerDir, res.body.dir)
    assert.equal(res.body.exits, 0)

    const failApp = await createAppServer({
      port: 0,
      home,
      stub: true,
      detectEasyeda: async () => FAKE_EASYEDA as any,
      exportRunner: async () => ({ code: 1, stdout: '', stderr: '导出器失败原因' }),
    })
    try {
      const failed = await api(failApp.url, '/api/export', { method: 'POST' })
      assert.equal(failed.status, 200)
      assert.equal(failed.body.ok, false)
      assert.match(failed.body.error, /导出器失败原因/)
    } finally {
      await failApp.close()
    }
  } finally {
    await app.close()
    rmSync(home, { recursive: true, force: true })
  }
})

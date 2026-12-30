import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAppServer } from '../packages/wish-desktop/src/server.ts'

const FAKE_EASYEDA = { ok: true, detected: true, bin: 'lceda-pro', version: '4.1.70', edition: 'lceda-pro' }

function collectSse(url) {
  const events = []
  let buffer = ''
  const req = httpRequest(`${url}/api/events`, { method: 'GET' })
  req.on('response', (res) => {
    res.setEncoding('utf8')
    res.on('data', (chunk) => {
      buffer += chunk
      for (;;) {
        const idx = buffer.indexOf('\n\n')
        if (idx < 0) break
        const frame = buffer.slice(0, idx)
        buffer = buffer.slice(idx + 2)
        let event = 'message'
        const dataLines = []
        for (const line of frame.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim()
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
        }
        if (dataLines.length) {
          try { events.push({ event, data: JSON.parse(dataLines.join('\n')) }) } catch { /* ignore */ }
        }
      }
    })
  })
  req.end()
  return { events, close: () => req.destroy() }
}

async function waitFor(pred, ms, label) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (pred()) return
    await new Promise(r => setTimeout(r, 25))
  }
  throw new Error(`超时等待：${label}`)
}

const home = mkdtempSync(join(tmpdir(), 'wish-verify-ui-'))
let app
let sse
try {
  app = await createAppServer({
    port: 0,
    home,
    stub: true,
    stubDelayMs: 10,
    detectEasyeda: async () => FAKE_EASYEDA,
  })

  const htmlRes = await fetch(`${app.url}/`)
  assert.equal(htmlRes.status, 200)
  const html = await htmlRes.text()
  assert.ok(html.includes('许愿式硬件开发'), '首页含品牌名')

  for (const file of ['index.html', 'style.css', 'app.js']) {
    const content = readFileSync(join('packages', 'wish-desktop', 'public', file), 'utf8')
    assert.equal(/deepseek\s*harness/i.test(content), false, `${file} 不应含前端品牌字样`)
    assert.equal(/\bDSH\b/i.test(content), false, `${file} 不应含 DSH 字样`)
    assert.equal(/deepseek/i.test(content), false, `${file} 不应含 DeepSeek 字样`)
  }

  const status1 = await (await fetch(`${app.url}/api/status`)).json()
  assert.equal(status1.onboardingRequired, true)
  assert.equal(status1.stub, true)

  const put = await fetch(`${app.url}/api/config`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ format: 'openai', baseURL: 'https://api.example.com/v1', apiKey: 'sk-verify-fake', model: 'gpt-4o-mini' }),
  })
  const putJson = await put.json()
  assert.equal(put.status, 200)
  assert.equal(putJson.ok, true)
  assert.equal(putJson.config.hasApiKey, true)
  assert.equal(JSON.stringify(putJson).includes('sk-verify-fake'), false)

  const status2 = await (await fetch(`${app.url}/api/status`)).json()
  assert.equal(status2.onboardingRequired, false)
  assert.equal(status2.config.model, 'gpt-4o-mini')

  sse = collectSse(app.url)
  await waitFor(() => sse.events.some(e => e.event === 'snapshot'), 3000, 'snapshot')

  const chat = await fetch(`${app.url}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: '做一个 USB-C 充电 555 呼吸灯板' }),
  })
  const chatJson = await chat.json()
  assert.equal(chat.status, 200)
  assert.equal(chatJson.ok, true)
  assert.equal(typeof chatJson.sessionId, 'string')

  await waitFor(() => sse.events.some(e => e.event === 'message' && e.data.kind === 'turn-end'), 5000, 'turn-end')
  const kinds = sse.events.filter(e => e.event === 'message').map(e => e.data.kind)
  for (const need of ['delta', 'tool-call', 'tool-result', 'turn-end']) {
    assert.ok(kinds.includes(need), `SSE 缺少事件 ${need}: ${kinds.join(',')}`)
  }

  const board0 = await (await fetch(`${app.url}/api/board`)).json()
  assert.equal(board0.ok, true)
  assert.equal(board0.board, null)

  const dir = join(home, 'workspace', 'wish-out', 'case1')
  const artifacts = join(dir, 'artifacts')
  mkdirSync(artifacts, { recursive: true })
  writeFileSync(join(artifacts, 'sch-sheet.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  writeFileSync(join(artifacts, 'pcb-board.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  writeFileSync(join(artifacts, 'sch-bom.csv'), 'Designator,Comment\nU1,NE555\n')
  writeFileSync(join(artifacts, 'pcb-bom.csv'), 'Designator,Comment\nU1,NE555\n')
  writeFileSync(join(dir, 'report.json'), JSON.stringify({
    ok: true,
    generatedAt: '2026-12-30T00:00:00.000Z',
    generated: { schRecords: 1, pcbRecords: 2, lines: 3, vias: 4, components: 5 },
    project: { dir: join(dir, 'project') },
    checks: [{ ruleId: 'netlist-equivalent', ok: true, total: 0, violations: [] }],
  }))

  const board1 = await (await fetch(`${app.url}/api/board`)).json()
  assert.equal(board1.board.planId, 'case1')
  assert.equal(board1.board.artifacts.schPng, '/api/board/artifact?name=sch-sheet.png')
  assert.equal(board1.board.artifacts.pcbPng, '/api/board/artifact?name=pcb-board.png')
  assert.equal(board1.board.artifacts.schBom, '/api/board/artifact?name=sch-bom.csv')
  assert.equal(board1.board.artifacts.pcbBom, '/api/board/artifact?name=pcb-bom.csv')

  const img = await fetch(`${app.url}${board1.board.artifacts.schPng}`)
  assert.equal(img.status, 200)
  assert.match(img.headers.get('content-type') ?? '', /image\/png/)
  const traversal = await fetch(`${app.url}/api/board/artifact?name=${encodeURIComponent('../../config.json')}`)
  assert.equal(traversal.status, 404)

  console.log('VERIFY_DESKTOP_UI_OK')
} finally {
  sse?.close()
  if (app) await app.close()
  rmSync(home, { recursive: true, force: true })
}

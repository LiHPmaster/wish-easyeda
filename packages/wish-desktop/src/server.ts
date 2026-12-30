#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { dirname, extname, join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { detectLceda, type LcedaInfo } from '../../eda-bridge/src/detect.ts'
import {
  appHome as resolveAppHome,
  loadConfig,
  sanitizeConfig,
  saveConfig,
  validateModelConfig,
  type ModelConfig,
  type SanitizedConfig,
} from './config.ts'
import {
  DshSdkClient,
  ensureProfile,
  normalizeNotification,
  REPO_ROOT,
  writeModelPatch,
  type SessionScopedEvent,
} from './dsh.ts'

export interface EasyedaStatus extends LcedaInfo {
  detected: boolean
  reason?: string
}

export interface ExportRunnerResult {
  code: number | null
  stdout: string
  stderr: string
}

export interface DshClientLike {
  start(opts: { homeDshDir: string; patchFile: string; apiKey: string; cwd: string }): void
  onNotification(cb: (evt: SessionScopedEvent) => void): void
  onExit(cb: (info: { code: number | null; signal: string | null; stderr: string }) => void): void
  initialize(opts: { cwd: string; provider?: string; model: string }): Promise<any>
  query(sessionId: string, text: string): Promise<any>
  shutdown(): Promise<void>
  kill?(): Promise<void>
}

export interface ServerOptions {
  port?: number
  host?: string
  home?: string
  workspace?: string
  stub?: boolean
  stubDelayMs?: number
  publicDir?: string
  detectEasyeda?: () => Promise<EasyedaStatus>
  dshClientFactory?: () => DshClientLike
  exportRunner?: (opts: { dir: string }) => Promise<ExportRunnerResult>
}

export interface AppServer {
  server: Server
  url: string
  port: number
  close: () => Promise<void>
  deps: {
    home: string
    workspace: string
    stub: boolean
  }
}

const ARTIFACT_WHITELIST = ['sch-sheet.png', 'pcb-board.png', 'sch-bom.csv', 'pcb-bom.csv'] as const

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
}

const BOARD_ARTIFACT_MIME: Record<string, string> = {
  'sch-sheet.png': 'image/png',
  'pcb-board.png': 'image/png',
  'sch-bom.csv': 'text/csv; charset=utf-8',
  'pcb-bom.csv': 'text/csv; charset=utf-8',
}

const PUBLIC_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'public')
const PIPELINE_CLI = join(REPO_ROOT, 'packages', 'eda-pipeline', 'src', 'cli.ts')

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(data)
}

function readBody(req: IncomingMessage, limit = 1024 * 1024): Promise<string> {
  return new Promise((resolveBody, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('请求体过大'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

async function readJsonBody(req: IncomingMessage): Promise<{ ok: true; body: any } | { ok: false; error: string }> {
  try {
    const raw = await readBody(req)
    if (!raw.trim()) return { ok: false, error: '请求体不能为空。' }
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, error: '请求体格式不正确。' }
    return { ok: true, body: parsed }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return { ok: false, error: msg === '请求体过大' ? msg : '请求体不是有效的 JSON。' }
  }
}

async function detectEasyedaSafe(
  fn: (() => Promise<EasyedaStatus>) | undefined,
): Promise<EasyedaStatus> {
  const run = async (): Promise<EasyedaStatus> => {
    if (fn) return fn()
    const info = await detectLceda()
    return {
      ...info,
      detected: info.ok,
      ...(info.ok ? {} : { reason: info.error ?? '未检测到嘉立创EDA专业版' }),
    }
  }
  let timer: NodeJS.Timeout | undefined
  try {
    const result = await Promise.race([
      run(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('检测超时')), 8000)
      }),
    ])
    return result
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    return { ok: false, detected: false, bin: 'lceda-pro', error: reason, reason }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function findLatestReport(workspace: string): { dir: string; planId: string; report: any } | null {
  const outRoot = join(workspace, 'wish-out')
  if (!existsSync(outRoot)) return null
  let entries: string[]
  try {
    entries = readdirSync(outRoot, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name)
  } catch {
    return null
  }
  let best: { dir: string; planId: string; report: any; mtime: number } | null = null
  for (const name of entries) {
    const dir = join(outRoot, name)
    const reportPath = join(dir, 'report.json')
    if (!existsSync(reportPath)) continue
    try {
      const mtime = statSync(reportPath).mtimeMs
      if (best && mtime <= best.mtime) continue
      const report = JSON.parse(readFileSync(reportPath, 'utf8'))
      best = { dir, planId: name, report, mtime }
    } catch {
      continue
    }
  }
  return best ? { dir: best.dir, planId: best.planId, report: best.report } : null
}

function buildBoard(workspace: string): any {
  const latest = findLatestReport(workspace)
  if (!latest) return null
  const { dir, planId, report } = latest
  const artifacts = Object.fromEntries(
    ARTIFACT_WHITELIST.map(name => [name, `/api/board/artifact?name=${encodeURIComponent(name)}`]),
  )
  let exportsSummary: any = null
  const exportDir = join(dir, 'exports')
  const manifestPath = join(exportDir, 'manifest.json')
  if (existsSync(manifestPath)) {
    try {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      const files: any[] = Array.isArray(manifest.files) ? manifest.files : []
      exportsSummary = {
        ok: manifest.ok === true,
        formats: Array.isArray(manifest.formats) ? manifest.formats : [],
        fileCount: files.length,
        savedCount: files.filter(f => f.saved && f.exists).length,
        dir: exportDir,
      }
    } catch {
      exportsSummary = null
    }
  }
  const checks = Array.isArray(report.checks)
    ? report.checks.map((c: any) => ({
        ruleId: String(c.ruleId ?? ''),
        ok: c.ok === true,
        total: Number(c.total ?? 0),
        violations: Array.isArray(c.violations)
          ? c.violations.slice(0, 5).map((v: any) => String(v?.message ?? v))
          : [],
      }))
    : []
  return {
    planId,
    dir,
    projectPath: report.project?.dir ?? join(dir, 'project'),
    artifacts: {
      schPng: artifacts['sch-sheet.png'],
      pcbPng: artifacts['pcb-board.png'],
      schBom: artifacts['sch-bom.csv'],
      pcbBom: artifacts['pcb-bom.csv'],
    },
    checks,
    generated: report.generated ?? null,
    ok: report.ok === true,
    generatedAt: report.generatedAt ?? null,
    exports: exportsSummary,
  }
}

function defaultExportRunner({ dir }: { dir: string }): Promise<ExportRunnerResult> {
  return new Promise((resolveRun) => {
    const child = spawn(process.execPath, [PIPELINE_CLI, 'case1', '--out', dir, '--export'], {
      cwd: dirname(dir),
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try { child.kill() } catch { /* ignore */ }
      resolveRun({ code: null, stdout, stderr: `${stderr}\n导出超时（300s）` })
    }, 300_000)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (d: string) => { stdout += d })
    child.stderr.on('data', (d: string) => { stderr += d })
    child.on('error', (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolveRun({ code: -1, stdout, stderr: `${stderr}\n${err.message}` })
    })
    child.on('exit', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolveRun({ code, stdout, stderr })
    })
  })
}

export async function createAppServer(opts: ServerOptions = {}): Promise<AppServer> {
  const home = resolve(opts.home ?? resolveAppHome())
  const workspace = resolve(opts.workspace ?? join(home, 'workspace'))
  const stub = opts.stub ?? process.env.WISH_DESKTOP_STUB === '1'
  const stubDelayMs = opts.stubDelayMs ?? 200
  const publicDir = resolve(opts.publicDir ?? PUBLIC_DIR)
  const host = opts.host ?? '127.0.0.1'
  mkdirSync(workspace, { recursive: true })

  let config: ModelConfig | null = loadConfig(home)
  let sessionId: string | null = null
  let running = false
  const eventLog: SessionScopedEvent[] = []
  const sseClients = new Set<ServerResponse>()
  const heartbeats = new Map<ServerResponse, NodeJS.Timeout>()
  let dshClient: DshClientLike | null = null
  let disposed = false

  const broadcast = (event: string, data: unknown): void => {
    if (sseClients.size === 0) return
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
    for (const client of sseClients) {
      try { client.write(payload) } catch { /* ignore broken client */ }
    }
  }

  const publishEvent = (evt: SessionScopedEvent): void => {
    if (evt.sessionId && sessionId && evt.sessionId !== sessionId) return
    eventLog.push(evt)
    if (eventLog.length > 1000) eventLog.splice(0, eventLog.length - 1000)
    if (evt.kind === 'turn-end' || (evt.kind === 'status' && evt.status === 'idle')) {
      running = false
    }
    broadcast('message', evt)
  }

  const resetClient = async (): Promise<void> => {
    const client = dshClient
    dshClient = null
    if (!client) return
    try {
      if (client.kill) await client.kill()
      else await client.shutdown()
    } catch { /* ignore */ }
  }

  const handleStatus = async (_req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const easyeda = await detectEasyedaSafe(opts.detectEasyeda)
    const sanitized: SanitizedConfig | null = sanitizeConfig(config)
    sendJson(res, 200, {
      ok: true,
      onboardingRequired: !(config && config.onboarded && config.baseURL && config.model && config.apiKey),
      config: sanitized,
      easyeda,
      workspace,
      home,
      stub,
    })
  }

  const handlePutConfig = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const parsed = await readJsonBody(req)
    if (!parsed.ok) return sendJson(res, 400, { ok: false, error: parsed.error })
    const validated = validateModelConfig(parsed.body, config)
    if (!validated.ok) return sendJson(res, 400, { ok: false, error: validated.error })
    saveConfig(validated.config, home)
    config = validated.config
    await resetClient()
    sendJson(res, 200, { ok: true, config: sanitizeConfig(config) })
  }

  const runStubChat = (sid: string, text: string): void => {
    const script: SessionScopedEvent[] = [
      { kind: 'user', text, sessionId: sid },
      { kind: 'status', status: 'running', sessionId: sid },
      { kind: 'delta', text: '我先把这个需求整理成电路方案：555 定时器做振荡，', sessionId: sid },
      { kind: 'delta', text: 'USB-C 供电，LED 呼吸显示。', sessionId: sid },
      { kind: 'tool-call', callId: 'call_stub_1', name: 'wish_build', arguments: JSON.stringify({ planId: 'plan-demo' }), sessionId: sid },
      { kind: 'tool-result', callId: 'call_stub_1', isError: false, summary: '构建通过：原理图与 PCB 已生成，5 项校验全部通过。', sessionId: sid },
      { kind: 'assistant', text: '方案与板子已生成完成，原理图和 PCB 预览已刷新到右侧看板，校验项全部通过。', sessionId: sid },
      { kind: 'turn-end', reason: 'completed', sessionId: sid },
      { kind: 'status', status: 'idle', sessionId: sid },
    ]
    let i = 0
    const timer = setInterval(() => {
      if (disposed) {
        clearInterval(timer)
        return
      }
      const evt = script[i++]
      if (!evt) {
        clearInterval(timer)
        return
      }
      publishEvent(evt)
      if (evt.kind === 'tool-result') broadcast('board', { refreshed: true })
      if (i >= script.length) clearInterval(timer)
    }, stubDelayMs)
  }

  const handleChat = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const parsed = await readJsonBody(req)
    if (!parsed.ok) return sendJson(res, 400, { ok: false, error: parsed.error })
    const text = typeof parsed.body.text === 'string' ? parsed.body.text.trim() : ''
    if (!text) return sendJson(res, 400, { ok: false, error: '请输入许愿内容。' })
    if (!config || !config.onboarded || !config.baseURL || !config.model || !config.apiKey) {
      return sendJson(res, 400, { ok: false, error: '请先完成模型配置。' })
    }
    if (running) return sendJson(res, 409, { ok: false, error: '当前还有任务在进行中，请等待完成后再发送。' })
    const requested = typeof parsed.body.sessionId === 'string' && parsed.body.sessionId.trim() ? parsed.body.sessionId.trim() : null
    const sid = requested ?? sessionId ?? randomUUID()
    sessionId = sid
    running = true

    if (stub) {
      sendJson(res, 200, { ok: true, sessionId: sid })
      runStubChat(sid, text)
      return
    }

    try {
      const dshHome = join(home, 'dsh-home')
      const patchFile = join(dshHome, 'model.patch.yml')
      mkdirSync(workspace, { recursive: true })
      await ensureProfile(dshHome)
      writeModelPatch(patchFile, config)
      if (!dshClient) {
        const client = opts.dshClientFactory ? opts.dshClientFactory() : new DshSdkClient()
        client.onNotification((evt) => publishEvent(evt))
        client.onExit((info) => {
          if (disposed || client !== dshClient) return
          dshClient = null
          running = false
          publishEvent({ kind: 'error', message: `模型运行时意外退出${info.code !== null ? `（退出码 ${info.code}）` : ''}，可重新发送重试。` })
          publishEvent({ kind: 'status', status: 'idle' })
        })
        client.start({ homeDshDir: dshHome, patchFile, apiKey: config.apiKey, cwd: workspace })
        dshClient = client
      }
      await dshClient.initialize({ cwd: workspace, provider: 'wish-model', model: config.model })
      await dshClient.query(sid, text)
      sendJson(res, 200, { ok: true, sessionId: sid })
    } catch (err) {
      running = false
      await resetClient()
      const message = err instanceof Error ? err.message : String(err)
      publishEvent({ kind: 'error', message: `模型运行时启动失败：${message}` })
      publishEvent({ kind: 'status', status: 'idle' })
      sendJson(res, 500, { ok: false, error: `模型运行时启动失败：${message}` })
    }
  }

  const handleEvents = (req: IncomingMessage, res: ServerResponse): void => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    })
    res.write(`event: snapshot\ndata: ${JSON.stringify({ messages: eventLog, sessionId, running })}\n\n`)
    sseClients.add(res)
    const timer = setInterval(() => {
      try { res.write(': ping\n\n') } catch { /* ignore */ }
    }, 15_000)
    heartbeats.set(res, timer)
    const cleanup = (): void => {
      sseClients.delete(res)
      const hb = heartbeats.get(res)
      if (hb) clearInterval(hb)
      heartbeats.delete(res)
    }
    req.on('close', cleanup)
    res.on('close', cleanup)
    res.on('error', cleanup)
  }

  const handleBoard = (_req: IncomingMessage, res: ServerResponse): void => {
    sendJson(res, 200, { ok: true, board: buildBoard(workspace) })
  }

  const handleBoardArtifact = (req: IncomingMessage, res: ServerResponse, url: URL): void => {
    const name = url.searchParams.get('name') ?? ''
    if (!ARTIFACT_WHITELIST.includes(name as any)) {
      return sendJson(res, 404, { ok: false, error: '制品不存在。' })
    }
    const latest = findLatestReport(workspace)
    if (!latest) return sendJson(res, 404, { ok: false, error: '尚未生成板子。' })
    const file = join(latest.dir, 'artifacts', name)
    if (!existsSync(file)) return sendJson(res, 404, { ok: false, error: '制品文件不存在。' })
    try {
      const buf = readFileSync(file)
      res.writeHead(200, {
        'Content-Type': BOARD_ARTIFACT_MIME[name] ?? 'application/octet-stream',
        'Cache-Control': 'no-store',
        'Content-Length': String(buf.length),
      })
      res.end(buf)
    } catch {
      sendJson(res, 404, { ok: false, error: '制品读取失败。' })
    }
  }

  const handleExport = async (_req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const latest = findLatestReport(workspace)
    const dir = latest ? latest.dir : join(workspace, 'wish-out', 'ui-case1')
    mkdirSync(dir, { recursive: true })
    const runner = opts.exportRunner ?? defaultExportRunner
    let result: ExportRunnerResult
    try {
      result = await runner({ dir })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return sendJson(res, 200, { ok: false, error: `制造文件导出失败：${message}`, dir })
    }
    const tail = (result.stderr || result.stdout || '').slice(-500)
    const ok = result.code === 0
    broadcast('board', { refreshed: true })
    if (!ok) {
      return sendJson(res, 200, {
        ok: false,
        error: `制造文件导出失败：${tail || `退出码 ${result.code}`}`,
        dir,
        stdout: result.stdout,
        stderr: result.stderr,
        exits: result.code,
      })
    }
    sendJson(res, 200, {
      ok: true,
      dir,
      stdout: result.stdout,
      stderr: result.stderr,
      exits: result.code,
    })
  }

  const serveStatic = (req: IncomingMessage, res: ServerResponse, url: URL): void => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 404, { ok: false, error: '未找到。' })
    let pathname: string
    try {
      pathname = decodeURIComponent(url.pathname)
    } catch {
      return sendJson(res, 404, { ok: false, error: '未找到。' })
    }
    if (pathname === '/') pathname = '/index.html'
    const rel = pathname.replace(/^\/+/, '')
    if (rel.length === 0 || rel.includes('\0')) return sendJson(res, 404, { ok: false, error: '未找到。' })
    const filePath = resolve(publicDir, rel)
    const allowedRoot = publicDir.endsWith(sep) ? publicDir : publicDir + sep
    if (filePath !== publicDir && !filePath.startsWith(allowedRoot)) {
      return sendJson(res, 404, { ok: false, error: '未找到。' })
    }
    const allowedPaths = new Set(['index.html', 'app.js', 'style.css'])
    const inAssets = rel.startsWith('assets/')
    if (!allowedPaths.has(rel) && !inAssets) {
      return sendJson(res, 404, { ok: false, error: '未找到。' })
    }
    if (!existsSync(filePath) || !statSync(filePath).isFile()) {
      return sendJson(res, 404, { ok: false, error: '未找到。' })
    }
    try {
      const buf = readFileSync(filePath)
      res.writeHead(200, {
        'Content-Type': MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream',
        'Cache-Control': 'no-cache',
        'Content-Length': String(buf.length),
      })
      res.end(req.method === 'HEAD' ? undefined : buf)
    } catch {
      sendJson(res, 404, { ok: false, error: '未找到。' })
    }
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${host}`)
    const handle = async (): Promise<void> => {
      if (url.pathname === '/api/status' && req.method === 'GET') return handleStatus(req, res)
      if (url.pathname === '/api/config' && req.method === 'PUT') return handlePutConfig(req, res)
      if (url.pathname === '/api/chat' && req.method === 'POST') return handleChat(req, res)
      if (url.pathname === '/api/events' && req.method === 'GET') return handleEvents(req, res)
      if (url.pathname === '/api/board' && req.method === 'GET') return handleBoard(req, res)
      if (url.pathname === '/api/board/artifact' && req.method === 'GET') return handleBoardArtifact(req, res, url)
      if (url.pathname === '/api/export' && req.method === 'POST') return handleExport(req, res)
      if (url.pathname.startsWith('/api/')) return sendJson(res, 404, { ok: false, error: '未找到。' })
      return serveStatic(req, res, url)
    }
    handle().catch((err) => {
      const message = err instanceof Error ? err.message : String(err)
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: `服务器内部错误：${message}` })
      else res.end()
    })
  })

  const port = opts.port ?? 3210
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(port, host, () => {
      server.off('error', rejectListen)
      resolveListen()
    })
  })
  const address = server.address()
  const actualPort = typeof address === 'object' && address ? address.port : port
  const url = `http://${host}:${actualPort}`

  const close = async (): Promise<void> => {
    if (disposed) return
    disposed = true
    for (const [, hb] of heartbeats) clearInterval(hb)
    heartbeats.clear()
    for (const client of sseClients) {
      try { client.end() } catch { /* ignore */ }
    }
    sseClients.clear()
    const client = dshClient
    dshClient = null
    if (client) {
      try { await client.shutdown() } catch { /* ignore */ }
    }
    await new Promise<void>((resolveClose) => {
      server.close(() => resolveClose())
      server.closeAllConnections?.()
    })
  }

  return {
    server,
    url,
    port: actualPort,
    close,
    deps: { home, workspace, stub },
  }
}

function parseArgs(argv: string[]): { port: number } {
  let port = 3210
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--port' && argv[i + 1]) port = Number(argv[++i])
    else if (a.startsWith('--port=')) port = Number(a.slice('--port='.length))
  }
  return { port: Number.isFinite(port) && port >= 0 ? port : 3210 }
}

async function main(): Promise<void> {
  const { port } = parseArgs(process.argv.slice(2))
  const app = await createAppServer({ port })
  console.log(`[wish-desktop] listening on ${app.url}`)
  const stop = async (): Promise<void> => {
    await app.close()
    process.exit(0)
  }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}

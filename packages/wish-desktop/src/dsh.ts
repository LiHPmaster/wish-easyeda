import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ModelConfig } from './config.ts'

export type NormalizedEvent =
  | { kind: 'user'; text: string }
  | { kind: 'assistant'; text: string; toolCalls?: Array<{ callId: string; name: string; arguments: string }> }
  | { kind: 'delta'; text: string }
  | { kind: 'tool-call'; callId: string; name: string; arguments: string }
  | { kind: 'tool-result'; callId: string; isError: boolean; summary: string }
  | { kind: 'turn-end'; reason: string }
  | { kind: 'error'; message: string }
  | { kind: 'status'; status: 'running' | 'idle' }

export type SessionScopedEvent = NormalizedEvent & { sessionId?: string }

export function resolveRepoRoot(startDir: string = dirname(fileURLToPath(import.meta.url))): string {
  let dir = resolve(startDir)
  for (;;) {
    if (existsSync(join(dir, 'packages', 'wish-easyeda-bundle'))) return dir
    const parent = dirname(dir)
    if (parent === dir) throw new Error('未找到包含 packages/wish-easyeda-bundle 的仓库根目录')
    dir = parent
  }
}

function resolveDshBin(repoRoot: string): string {
  const rel = join('node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
  let dir = repoRoot
  for (;;) {
    const candidate = join(dir, rel)
    if (existsSync(candidate)) return candidate
    const parent = dirname(dir)
    if (parent === dir) return join(repoRoot, rel)
    dir = parent
  }
}

export const REPO_ROOT = resolveRepoRoot()
export const DSH_BIN = resolveDshBin(REPO_ROOT)
export const BUNDLE_DIR = join(REPO_ROOT, 'packages', 'wish-easyeda-bundle')

export interface ProfileState {
  created: boolean
  added: boolean
}

interface RunResult {
  code: number | null
  stdout: string
  stderr: string
}

function runProcess(
  command: string,
  args: string[],
  opts: { env?: NodeJS.ProcessEnv; timeoutMs: number },
): Promise<RunResult> {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, args, {
      env: opts.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child.kill()
      reject(new Error(`命令执行超时（${opts.timeoutMs}ms）：${command} ${args.join(' ')}`))
    }, opts.timeoutMs)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (d: string) => { stdout += d })
    child.stderr.on('data', (d: string) => { stderr += d })
    child.on('error', (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(err)
    })
    child.on('exit', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolveRun({ code, stdout, stderr })
    })
  })
}

interface ProfilePackage {
  dependencies?: Record<string, string>
  dsh?: { profile?: { bundles?: string[] } }
}

export async function ensureProfile(homeDshDir: string): Promise<ProfileState> {
  const profileDir = join(homeDshDir, 'profiles', 'wish-app')
  const pkgPath = join(profileDir, 'package.json')
  const env: NodeJS.ProcessEnv = { ...process.env, DSH_HOME: homeDshDir }
  let created = false
  let added = false

  if (!existsSync(pkgPath)) {
    const res = await runProcess(
      process.execPath,
      [DSH_BIN, '--profile', 'wish-app', '--from-default-profile', 'sdk', '--help'],
      { env, timeoutMs: 120_000 },
    ).catch((err: Error) => {
      throw new Error(`初始化模型运行环境失败：${err.message}`)
    })
    if (!existsSync(pkgPath)) {
      throw new Error(`初始化模型运行环境失败，未生成 profile：${(res.stderr || res.stdout).slice(-500)}`)
    }
    created = true
  }

  let pkg: ProfilePackage = {}
  try {
    pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as ProfilePackage
  } catch {
    pkg = {}
  }
  const bundles = pkg.dsh?.profile?.bundles ?? []
  if (!bundles.includes('wish-easyeda-bundle') || !pkg.dependencies?.['wish-easyeda-bundle']) {
    const res = await runProcess(
      process.execPath,
      [DSH_BIN, 'plugin', '--profile', 'wish-app', 'add', BUNDLE_DIR],
      { env, timeoutMs: 180_000 },
    ).catch((err: Error) => {
      throw new Error(`安装设计工具包失败：${err.message}`)
    })
    if (res.code !== 0) {
      throw new Error(`安装设计工具包失败：${(res.stderr || res.stdout).slice(-500)}`)
    }
    const updated = JSON.parse(readFileSync(pkgPath, 'utf8')) as ProfilePackage
    if (!updated.dsh?.profile?.bundles?.includes('wish-easyeda-bundle')) {
      throw new Error(`安装设计工具包失败：profile 未包含 wish-easyeda-bundle（${(res.stderr || res.stdout).slice(-300)}）`)
    }
    added = true
  }

  return { created, added }
}

function yamlSingle(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

export function writeModelPatch(file: string, cfg: ModelConfig): void {
  mkdirSync(dirname(file), { recursive: true })
  const api = cfg.format === 'anthropic' ? 'anthropic-messages' : 'openai-completions'
  const lines = [
    '- insert:',
    '    - id: wish-easyeda-model',
    "      name: '@deepseek-ai/dsh-llm-pi-ai/provider'",
    '      config:',
    "        provider: 'wish-model'",
    "        displayName: '用户模型'",
    "        apiKeyEnv: 'WISH_MODEL_API_KEY'",
    `        api: ${yamlSingle(api)}`,
    `        baseURL: ${yamlSingle(cfg.baseURL)}`,
    '        models:',
    `          - id: ${yamlSingle(cfg.model)}`,
    '',
  ]
  writeFileSync(file, lines.join('\n'), 'utf8')
}

export function extractText(content: unknown): string {
  if (!Array.isArray(content)) return ''
  return content
    .filter((b): b is { type: string; text?: string } => typeof b === 'object' && b !== null)
    .filter(b => b.type === 'text' && typeof b.text === 'string')
    .map(b => b.text as string)
    .join('')
}

export function normalizeSessionEvent(evt: any): NormalizedEvent[] {
  if (!evt || typeof evt !== 'object') return []
  const data = evt.data ?? {}
  switch (evt.type) {
    case 'user/message': {
      if (data.source?.kind !== 'user') return []
      const text = extractText(data.content)
      return text.length > 0 ? [{ kind: 'user', text }] : []
    }
    case 'assistant/message': {
      const content = data.message?.content
      const text = extractText(content)
      const toolCalls = Array.isArray(content)
        ? content
            .filter((b: any) => b && b.type === 'tool-call')
            .map((b: any) => ({ callId: String(b.id ?? ''), name: String(b.name ?? ''), arguments: String(b.arguments ?? '') }))
        : []
      if (text.length === 0 && toolCalls.length === 0) return []
      return [toolCalls.length > 0 ? { kind: 'assistant', text, toolCalls } : { kind: 'assistant', text }]
    }
    case 'assistant/attempt': {
      const out: NormalizedEvent[] = []
      const stream = Array.isArray(data.stream) ? data.stream : []
      for (const record of stream) {
        if (!record || typeof record !== 'object') continue
        if (record.type === 'text-chunks') {
          const text = Array.isArray(record.texts) ? record.texts.join('') : ''
          if (text.length > 0) out.push({ kind: 'delta', text })
          continue
        }
        if (record.type === 'reasoning-chunks') continue
        const chunk = record.type === 'chunk' ? record.chunk : record.chunk ?? record
        if (!chunk || typeof chunk !== 'object') continue
        if (chunk.type === 'text-delta' && typeof chunk.text === 'string' && chunk.text.length > 0) {
          out.push({ kind: 'delta', text: chunk.text })
        } else if (chunk.type === 'finish' && chunk.reason?.kind === 'error') {
          const message = chunk.reason.failure?.message ?? chunk.reason.message ?? '模型请求失败'
          out.push({ kind: 'error', message: String(message) })
        }
      }
      return out
    }
    case 'tool/call':
      return [{
        kind: 'tool-call',
        callId: String(data.callId ?? ''),
        name: String(data.name ?? ''),
        arguments: typeof data.arguments === 'string' ? data.arguments : JSON.stringify(data.arguments ?? {}),
      }]
    case 'tool/result': {
      const summary = extractText(data.message?.content).slice(0, 400)
      return [{
        kind: 'tool-result',
        callId: String(data.message?.toolCallId ?? ''),
        isError: data.message?.isError === true,
        summary,
      }]
    }
    case 'turn/end': {
      const reason = typeof data.reason === 'string' ? data.reason : String(data.reason?.kind ?? 'completed')
      return [{ kind: 'turn-end', reason }]
    }
    default:
      return []
  }
}

export function normalizeNotification(method: string, params: any): SessionScopedEvent[] {
  if (!params || typeof params !== 'object') return []
  const sessionId = typeof params.sessionId === 'string' ? params.sessionId : undefined
  if (method === 'session.event') {
    return normalizeSessionEvent(params.event).map(evt => (sessionId ? { ...evt, sessionId } : evt))
  }
  if (method === 'session.status') {
    if (params.status !== 'running' && params.status !== 'idle') return []
    return [{ kind: 'status', status: params.status, ...(sessionId ? { sessionId } : {}) }]
  }
  return []
}

export interface DshClientOptions {
  homeDshDir: string
  patchFile: string
  apiKey: string
  cwd: string
}

export class DshSdkClient {
  private child: ChildProcessWithoutNullStreams | null = null
  private nextId = 1
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>()
  private buffer = ''
  private stderrBuf = ''
  private notifCb: ((evt: SessionScopedEvent) => void) | null = null
  private exitCb: ((info: { code: number | null; signal: string | null; stderr: string }) => void) | null = null
  private shuttingDown = false
  private exitPromise: Promise<void> | null = null
  serverInfo: { name: string; version: string } | null = null

  start(opts: DshClientOptions): void {
    if (this.child) throw new Error('模型运行时已在运行')
    this.shuttingDown = false
    const child = spawn(process.execPath, [DSH_BIN, '--profile', 'wish-app', '--patch', opts.patchFile], {
      cwd: opts.cwd,
      env: { ...process.env, DSH_HOME: opts.homeDshDir, WISH_MODEL_API_KEY: opts.apiKey },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    this.child = child
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => this.onStdout(chunk))
    child.stderr.on('data', (chunk: string) => this.onStderr(chunk))
    this.exitPromise = new Promise((resolveExit) => {
      child.on('exit', (code, signal) => {
        this.handleExit(code, signal)
        resolveExit()
      })
    })
    child.on('error', (err) => {
      this.appendStderr(`进程错误：${err.message}`)
    })
  }

  private appendStderr(text: string): void {
    this.stderrBuf = (this.stderrBuf + text).slice(-8000)
  }

  private onStderr(chunk: string): void {
    this.appendStderr(chunk)
  }

  private onStdout(chunk: string): void {
    this.buffer += chunk
    for (;;) {
      const nl = this.buffer.indexOf('\n')
      if (nl < 0) break
      const line = this.buffer.slice(0, nl).trim()
      this.buffer = this.buffer.slice(nl + 1)
      if (!line) continue
      let msg: any
      try {
        msg = JSON.parse(line)
      } catch {
        continue
      }
      if (!msg || typeof msg !== 'object') continue
      if (msg.id !== undefined && msg.method === undefined) {
        const entry = this.pending.get(msg.id)
        if (!entry) continue
        this.pending.delete(msg.id)
        clearTimeout(entry.timer)
        if (msg.error) {
          const err = new Error(String(msg.error.message ?? '模型运行时返回错误'))
          entry.reject(err)
        } else {
          entry.resolve(msg.result)
        }
      } else if (typeof msg.method === 'string' && msg.id === undefined) {
        for (const evt of normalizeNotification(msg.method, msg.params)) {
          this.notifCb?.(evt)
        }
      }
    }
  }

  private handleExit(code: number | null, signal: string | null): void {
    this.child = null
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer)
      entry.reject(new Error(`模型运行时已退出${code !== null ? `（退出码 ${code}）` : ''}`))
    }
    this.pending.clear()
    if (!this.shuttingDown) {
      this.exitCb?.({ code, signal, stderr: this.stderrTail() })
    }
  }

  stderrTail(): string {
    return this.stderrBuf.slice(-1500)
  }

  onNotification(cb: (evt: SessionScopedEvent) => void): void {
    this.notifCb = cb
  }

  onExit(cb: (info: { code: number | null; signal: string | null; stderr: string }) => void): void {
    this.exitCb = cb
  }

  request(method: string, params: unknown, timeoutMs = 30_000): Promise<any> {
    if (!this.child || !this.child.stdin.writable) {
      return Promise.reject(new Error('模型运行时未启动'))
    }
    const id = this.nextId++
    const message: Record<string, unknown> = { jsonrpc: '2.0', id, method }
    if (params !== undefined) message.params = params
    return new Promise((resolveReq, rejectReq) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        rejectReq(new Error(`模型运行时响应超时（${method}）`))
      }, timeoutMs)
      this.pending.set(id, { resolve: resolveReq, reject: rejectReq, timer })
      try {
        this.child!.stdin.write(`${JSON.stringify(message)}\n`)
      } catch (err) {
        clearTimeout(timer)
        this.pending.delete(id)
        rejectReq(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  async initialize(opts: { cwd: string; provider?: string; model: string }): Promise<{ serverInfo: { name: string; version: string } }> {
    const res = await this.request('initialize', {
      cwd: opts.cwd,
      provider: opts.provider ?? 'wish-model',
      model: opts.model,
    }, 60_000)
    this.serverInfo = res?.serverInfo ?? null
    return res
  }

  query(sessionId: string, text: string): Promise<any> {
    return this.request('session/query', {
      sessionId,
      contentBlocks: [{ type: 'text', text }],
    }, 30_000)
  }

  async shutdown(): Promise<void> {
    const child = this.child
    if (!child) return
    this.shuttingDown = true
    try {
      await this.request('shutdown', undefined, 3000)
    } catch { /* 子进程可能尚未完成初始化或已退出 */ }
    await Promise.race([
      this.exitPromise ?? Promise.resolve(),
      new Promise<void>(resolveWait => setTimeout(resolveWait, 1500)),
    ])
    if (this.child) {
      try {
        this.child.kill()
      } catch { /* ignore */ }
      await Promise.race([
        this.exitPromise ?? Promise.resolve(),
        new Promise<void>(resolveWait => setTimeout(resolveWait, 1000)),
      ])
    }
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer)
      entry.reject(new Error('模型运行时已关闭'))
    }
    this.pending.clear()
    this.child = null
  }

  /** 直接终止子进程（配置变更时用，不等优雅关闭）。 */
  async kill(): Promise<void> {
    const child = this.child
    if (!child) return
    this.shuttingDown = true
    try {
      child.kill()
    } catch { /* ignore */ }
    await Promise.race([
      this.exitPromise ?? Promise.resolve(),
      new Promise<void>(resolveWait => setTimeout(resolveWait, 1000)),
    ])
    this.child = null
  }
}

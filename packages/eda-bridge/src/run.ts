import { execFile } from 'node:child_process'

export interface RunResult {
  code: number
  stdout: string
  stderr: string
  timedOut: boolean
}

export type Runner = (bin: string, args: string[], timeoutMs: number) => Promise<RunResult>

export const execRunner: Runner = (bin, args, timeoutMs) => new Promise((resolve) => {
  execFile(bin, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
    const e = err as (NodeJS.ErrnoException & { killed?: boolean; signal?: string }) | null
    resolve({
      code: e && typeof e.code === 'number' ? e.code : e ? 1 : 0,
      stdout: String(stdout),
      stderr: String(stderr || (e ? e.message : '')),
      timedOut: Boolean(e && (e.killed || e.signal === 'SIGTERM')),
    })
  })
})

export async function runLceda(
  bin: string,
  args: string[],
  opts: { timeoutMs?: number; runner?: Runner } = {},
): Promise<RunResult> {
  return (opts.runner ?? execRunner)(bin, args, opts.timeoutMs ?? 120000)
}

export interface Envelope {
  ok?: boolean
  value?: unknown
  error?: { code?: string; message?: string }
}

export function summarize(res: RunResult): string {
  const clip = (s: string) => (s.length > 600 ? `${s.slice(0, 600)}...` : s)
  return ` [code=${res.code}${res.timedOut ? ' timedOut' : ''}] stdout=${clip(res.stdout.trim())} stderr=${clip(res.stderr.trim())}`
}

export function parseEnvelope(stdout: string): Envelope {
  const text = stdout.trim()
  if (!text) throw new Error('empty lceda-pro output')
  try {
    const parsed = JSON.parse(text)
    if (parsed && typeof parsed === 'object') return parsed as Envelope
  } catch {
    // fall through to line scan
  }
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(l => l.startsWith('{'))
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const parsed = JSON.parse(lines[i])
      if (parsed && typeof parsed === 'object') return parsed as Envelope
    } catch {
      // keep scanning
    }
  }
  throw new Error(`invalid JSON from lceda-pro: ${text.length > 600 ? `${text.slice(0, 600)}...` : text}`)
}

export function envelopeError(env: Envelope, what: string): Error {
  const err = env.error ?? {}
  const code = err.code ?? 'UNKNOWN'
  const msg = err.message ? `: ${err.message}` : ''
  return new Error(`${what} failed: ${code}${msg}`)
}

export function checkRun(res: RunResult, what: string): unknown {
  if (res.timedOut) throw new Error(`${what} timed out${summarize(res)}`)
  let env: Envelope
  try {
    env = parseEnvelope(res.stdout)
  } catch (e) {
    throw new Error(`${what}: ${(e as Error).message}${summarize(res)}`)
  }
  if (env.ok !== true) throw new Error(`${envelopeError(env, what).message}${summarize(res)}`)
  return env.value
}

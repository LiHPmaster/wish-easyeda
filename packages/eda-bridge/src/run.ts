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

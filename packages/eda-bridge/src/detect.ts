import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

export interface LcedaInfo {
  ok: boolean
  bin: string
  version?: string
  edition?: 'lceda-pro' | 'easyeda-pro'
  error?: string
}

export type ExecHelp = (bin: string) => Promise<string>

const exec = promisify(execFile)

export const defaultExecHelp: ExecHelp = async (bin) => {
  const { stdout } = await exec(bin, ['--help'], { timeout: 20000, windowsHide: true })
  return stdout
}

export function parseHelp(text: string): { version?: string; edition?: 'lceda-pro' | 'easyeda-pro' } {
  const m = text.match(/^(JLCEDA Pro|EasyEDA Pro)\s+(\S+)/m)
  if (!m) return {}
  return {
    edition: m[1].startsWith('JLCEDA') ? 'lceda-pro' : 'easyeda-pro',
    version: m[2],
  }
}

export async function detectLceda(opts: { env?: NodeJS.ProcessEnv; execHelp?: ExecHelp } = {}): Promise<LcedaInfo> {
  const env = opts.env ?? process.env
  const execHelp = opts.execHelp ?? defaultExecHelp
  const candidates = [env.WISH_LCEDA_BIN, 'lceda-pro', 'easyeda-pro'].filter((x): x is string => Boolean(x))
  const errors: string[] = []
  for (const bin of candidates) {
    try {
      const parsed = parseHelp(await execHelp(bin))
      if (parsed.version) return { ok: true, bin, ...parsed }
      errors.push(`${bin}: 未识别版本行`)
    } catch (err) {
      errors.push(`${bin}: ${(err as Error).message}`)
    }
  }
  return { ok: false, bin: candidates[0] ?? 'lceda-pro', error: errors.join('; ') }
}

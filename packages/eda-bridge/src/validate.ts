import { checkRun, runLceda, type Runner } from './run.ts'

export interface ValidateOptions {
  runner?: Runner
  timeoutMs?: number
}

export interface ValidateProblem {
  severity: string
  message: string
}

export interface ValidateResult {
  ok: boolean
  errorCount: number
  problems: ValidateProblem[]
  summary: unknown
  docs: unknown
}

export async function validateFile(
  bin: string,
  filePath: string,
  opts: ValidateOptions = {},
): Promise<ValidateResult> {
  const res = await runLceda(bin, ['format', 'validate', '--file', filePath.replace(/\\/g, '/')], {
    runner: opts.runner,
    timeoutMs: opts.timeoutMs ?? 120000,
  })
  const value = (checkRun(res, 'format validate') ?? {}) as Record<string, unknown>
  const raw = Array.isArray(value.problems) ? value.problems : []
  const problems: ValidateProblem[] = raw.map((p) => {
    const item = (p && typeof p === 'object' ? p : {}) as Record<string, unknown>
    const severity = String(item.severity ?? 'error').toLowerCase()
    const message = typeof item.message === 'string' ? item.message : JSON.stringify(p).slice(0, 500)
    return { severity, message }
  })
  const errorCount = problems.filter(p => p.severity === 'error' || p.severity === 'err').length
  return {
    ok: errorCount === 0 && value.ok !== false,
    errorCount,
    problems,
    summary: value.summary ?? null,
    docs: value.docs ?? null,
  }
}

import type { Design } from './types.ts'

export interface VerifyViolation {
  message: string
  object?: string
}

export interface CheckResult {
  ruleId: string
  ok: boolean
  total: number
  violations: VerifyViolation[]
}

export interface VerifyReport {
  ok: boolean
  checks: CheckResult[]
}

function check(ruleId: string, violations: VerifyViolation[]): CheckResult {
  return { ruleId, ok: violations.length === 0, total: violations.length, violations }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null
}

function netlistComponents(netlist: unknown): Record<string, Record<string, unknown>> {
  const map: Record<string, Record<string, unknown>> = {}
  const components = asRecord(asRecord(netlist)?.components)
  if (!components) return map
  for (const comp of Object.values(components)) {
    const rec = asRecord(comp)
    if (!rec) continue
    const designator = asRecord(rec.props)?.Designator
    if (typeof designator === 'string' && designator.length > 0) map[designator] = rec
  }
  return map
}

export function verifyNetlistEquivalent(design: Design, netlist: unknown): CheckResult {
  const byRef = netlistComponents(netlist)
  const violations: VerifyViolation[] = []
  const designRefs = new Set<string>()

  for (const part of design.parts) {
    designRefs.add(part.ref)
    const comp = byRef[part.ref]
    if (!comp) {
      violations.push({ object: part.ref, message: `${part.ref}: 网表中缺少器件` })
      continue
    }
    const props = asRecord(comp.props)
    if (props && props.Value !== undefined && String(props.Value) !== part.value) {
      violations.push({
        object: part.ref,
        message: `${part.ref}: 值不一致（期望 ${part.value}，实际 ${String(props.Value)}）`,
      })
    }
    const pinMap = asRecord(comp.pinInfoMap ?? props?.pinInfoMap ?? comp.pins)
    for (const [pin, want] of Object.entries(part.pins)) {
      const entry = pinMap?.[pin]
      const got = asRecord(entry) ? String(asRecord(entry)?.net ?? '') : typeof entry === 'string' ? entry : ''
      if (got !== want) {
        violations.push({
          object: `${part.ref}.${pin}`,
          message: `${part.ref}.${pin}: 网络不一致（期望 ${want}，实际 ${got || '空'}）`,
        })
      }
    }
  }

  for (const ref of Object.keys(byRef)) {
    if (!designRefs.has(ref)) {
      violations.push({ object: ref, message: `${ref}: 网表存在设计外器件` })
    }
  }
  return check('netlist-equivalent', violations)
}

export function verifyConnectivity(design: Design): CheckResult {
  const violations: VerifyViolation[] = []
  for (const [net, pins] of Object.entries(design.nets)) {
    if (!Array.isArray(pins) || pins.length < 2) {
      violations.push({ object: net, message: `网络 ${net}: 引脚数小于 2（悬空/单端）` })
    }
  }
  for (const part of design.parts) {
    for (const [pin, net] of Object.entries(part.pins)) {
      if (!net || !Object.hasOwn(design.nets, net)) {
        violations.push({ object: `${part.ref}.${pin}`, message: `${part.ref}.${pin}: 指向未定义网络 ${net || '(空)'}` })
      }
    }
  }
  return check('connectivity', violations)
}

export function verifyPcbDrc(pcbDrc: unknown): CheckResult {
  const obj = asRecord(pcbDrc)
  const state = typeof obj?.state === 'string' ? obj.state : ''
  const totalCount = typeof obj?.totalCount === 'number' ? obj.totalCount : null
  const raw = Array.isArray(obj?.violations) ? obj.violations : []

  if (state === 'passed' && totalCount === 0) return check('drc-zero', [])

  const violations: VerifyViolation[] = []
  for (const v of raw) {
    const item = asRecord(v) ?? {}
    const parts = [item.ruleName, item.errorType, item.explanation]
      .filter(x => x !== undefined && x !== null && String(x) !== '')
      .map(String)
    const errorType = item.errorType !== undefined && item.errorType !== null ? String(item.errorType) : ''
    violations.push({
      message: parts.length > 0 ? parts.join(': ') : JSON.stringify(v).slice(0, 200),
      ...(errorType ? { object: errorType } : {}),
    })
  }
  if (violations.length === 0) {
    violations.push({ message: `PCB DRC 状态=${state || '未知'} 总数=${totalCount === null ? '未知' : totalCount}` })
  }
  return check('drc-zero', violations)
}

export function verifySchDrc(schDrc: unknown): CheckResult {
  const items = Array.isArray(schDrc) ? schDrc : []
  const violations: VerifyViolation[] = []
  for (const item of items) {
    const rec = asRecord(item)
    if (!rec) continue
    const severity = String(rec.severity ?? rec.level ?? rec.type ?? '').toLowerCase()
    const isError = severity === 'error' || severity === 'err' || rec.isError === true || rec.success === false
    if (!isError) continue
    const message = typeof rec.message === 'string' ? rec.message : JSON.stringify(item).slice(0, 200)
    violations.push({ message })
  }
  return check('sch-drc-zero', violations)
}

export function verifyBom(design: Design): CheckResult {
  const violations: VerifyViolation[] = []
  for (const part of design.parts) {
    for (const key of ['ref', 'value', 'device', 'footprint'] as const) {
      const value = part[key]
      if (typeof value !== 'string' || value.trim() === '') {
        violations.push({ object: part.ref || key, message: `${part.ref || '(未知位号)'}: 缺少 ${key}` })
      }
    }
  }
  return check('bom', violations)
}

export function verifyAll(
  design: Design,
  readback: { netlist: unknown; pcbDrc: unknown; schDrc: unknown },
): VerifyReport {
  const checks = [
    verifyNetlistEquivalent(design, readback.netlist),
    verifyConnectivity(design),
    verifyPcbDrc(readback.pcbDrc),
    verifySchDrc(readback.schDrc),
    verifyBom(design),
  ]
  return { ok: checks.every(c => c.ok), checks }
}

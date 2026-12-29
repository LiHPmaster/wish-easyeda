import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { planCase1, type PlanCard } from '../../eda-engine/src/index.ts'
import { buildCase1, type BuildReport } from '../../eda-pipeline/src/build.ts'
import { exportBoard, type ExportFile, type ExportResult } from '../../eda-bridge/src/export.ts'

export interface ToolDeps {
  build?: (opts: { outDir: string }) => Promise<BuildReport>
  export?: (opts: { eprj3Path: string; outDir: string; formats?: string[] }) => Promise<ExportResult>
  outRoot?: string
  now?: () => number
}

export interface BoardExportResult {
  ok: boolean
  formats: string[]
  outDir: string | null
  manifestPath: string | null
  files: ExportFile[]
  errors: string[]
}

export interface LastBuild {
  planId: string
  outDir: string
  report: BuildReport
}

export interface InspectResult {
  built: boolean
  message?: string
  planId?: string
  outDir?: string
  ok?: boolean
  generated?: BuildReport['generated']
  project?: BuildReport['project']
  checks?: BuildReport['checks']
  errors?: string[]
  reportPath?: string
  artifactsDir?: string
}

export interface CheckResult {
  ok: boolean
  checks: BuildReport['checks']
  validate?: { schematic: boolean; pcb: boolean }
  errors: string[]
  reportPath?: string
}

const OUTPUT_SCHEMA = { type: 'object' as const, additionalProperties: true }

const validateText = (r: BuildReport['validations']['schematic']): string =>
  r === null ? '未运行' : r.ok ? '通过' : `失败（${r.errorCount} 个错误）`

const checksText = (checks: BuildReport['checks']): string[] =>
  checks.length === 0
    ? ['- 无校验结果']
    : checks.map(c => {
        const head = `- ${c.ruleId}=${c.ok ? '通过' : '失败'}（共 ${c.total} 条）`
        const detail = c.violations.slice(0, 3).map(v => `    ${v.message}`)
        return [head, ...detail].join('\n')
      })

function renderPlan(value: PlanCard & { planId: string }): string {
  const lines = [
    `方案已生成（用例 1，planId=${value.planId}）`,
    `标题：${value.title}`,
    '块：',
    ...value.blocks.map(b => {
      const params = Object.entries(b.params)
      const paramText = params.length > 0 ? ` [${params.map(([k, v]) => `${k}=${v}`).join(', ')}]` : ''
      return `- ${b.id} (${b.type}) ${b.title}${paramText}`
    }),
    '假设：',
    ...value.assumptions.map(a => `- ${a}`),
  ]
  if (value.warnings.length > 0) {
    lines.push('警告：', ...value.warnings.map(w => `- ${w}`))
  }
  lines.push(`请用户确认后调用 wish_build(planId=${value.planId})。`)
  lines.push(JSON.stringify(value))
  return lines.join('\n')
}

function renderBuild(value: BuildReport): string {
  const lines = [
    `用例 1 构建: ${value.ok ? 'OK' : 'FAILED'}`,
    `工程目录：${value.project.dir}`,
    `报告：${value.outputs.report}`,
    `制品目录：${value.outputs.artifactsDir}`,
    `生成：原理图记录 ${value.generated.schRecords} 条，PCB 记录 ${value.generated.pcbRecords} 条，走线 ${value.generated.lines}，过孔 ${value.generated.vias}，器件 ${value.generated.components}`,
    '校验：',
    ...checksText(value.checks),
    `format validate：原理图 ${validateText(value.validations.schematic)}；PCB ${validateText(value.validations.pcb)}`,
    `BOM/截图：BOM 文件 ${value.readback.bomFiles.filter(f => f.saved && f.exists).length} 个，图片 ${value.readback.imageFiles.filter(f => f.saved && f.exists).length} 个`,
  ]
  if (value.errors.length > 0) {
    lines.push('错误：', ...value.errors.map(e => `- ${e}`))
  }
  lines.push(JSON.stringify({
    ok: value.ok,
    report: value.outputs.report,
    checks: value.checks.map(c => ({ ruleId: c.ruleId, ok: c.ok, total: c.total })),
    errors: value.errors,
  }))
  return lines.join('\n')
}

function renderInspect(value: InspectResult): string {
  if (!value.built) {
    return [`尚未构建：${value.message}`, JSON.stringify(value)].join('\n')
  }
  const lines = [
    `当前板子（${value.planId}）：${value.ok ? '构建通过' : '构建未通过'}`,
    `工程目录：${value.project?.dir}`,
    `报告：${value.reportPath}`,
    '校验：',
    ...checksText(value.checks ?? []),
  ]
  if (value.errors && value.errors.length > 0) {
    lines.push('错误：', ...value.errors.map(e => `- ${e}`))
  }
  lines.push(JSON.stringify(value))
  return lines.join('\n')
}

function renderCheck(value: CheckResult): string {
  const lines = [
    `复验结果：${value.ok ? '通过' : '未通过'}`,
    ...checksText(value.checks),
  ]
  if (value.validate) {
    lines.push(`format validate：原理图 ${value.validate.schematic ? '通过' : '失败'}；PCB ${value.validate.pcb ? '通过' : '失败'}`)
  }
  if (value.reportPath) lines.push(`报告：${value.reportPath}`)
  if (value.errors.length > 0) {
    lines.push('错误：', ...value.errors.map(e => `- ${e}`))
  }
  lines.push(JSON.stringify(value))
  return lines.join('\n')
}

function renderExport(value: BoardExportResult): string {
  const lines = [
    `制造文件导出: ${value.ok ? 'OK' : 'FAILED'}`,
    `目录：${value.outDir ?? '未导出'}`,
  ]
  if (value.manifestPath) lines.push(`清单：${value.manifestPath}`)
  if (value.files.length > 0) {
    lines.push('文件：', ...value.files.map(f => `- ${f.format}/${f.id} -> ${f.file}（${f.bytes ?? 0} 字节）`))
  }
  if (value.errors.length > 0) {
    lines.push('错误：', ...value.errors.map(e => `- ${e}`))
  }
  lines.push(JSON.stringify(value))
  return lines.join('\n')
}

export function createTools(deps: ToolDeps = {}) {
  const build = deps.build ?? buildCase1
  const exportFn =
    deps.export ??
    ((o: { eprj3Path: string; outDir: string; formats?: string[] }) =>
      exportBoard(process.env.WISH_LCEDA_BIN ?? 'lceda-pro', o))
  const now = deps.now ?? Date.now
  const plans = new Map<string, PlanCard>()
  let counter = 0
  let last: LastBuild | null = null

  const outRoot = () => resolve(deps.outRoot ?? process.env.WISH_OUT_ROOT ?? join(process.cwd(), 'wish-out'))

  const handlers = {
    plan(args: { request: string }): PlanCard & { planId: string } {
      const plan = planCase1(args.request)
      const planId = `plan-${now()}-${++counter}`
      plans.set(planId, plan)
      return { planId, ...plan }
    },
    async build(args: { planId: string }): Promise<BuildReport> {
      if (!plans.has(args.planId)) throw new Error(`未知 planId: ${args.planId}，请先调用 wish_plan`)
      const outDir = join(outRoot(), args.planId)
      const report = await build({ outDir })
      last = { planId: args.planId, outDir, report }
      return report
    },
    inspect(): InspectResult {
      if (!last) return { built: false, message: '尚未构建任何板子，先调用 wish_plan 与 wish_build' }
      const { planId, outDir, report } = last
      return {
        built: true,
        planId,
        outDir,
        ok: report.ok,
        generated: report.generated,
        project: report.project,
        checks: report.checks,
        errors: report.errors,
        reportPath: report.outputs.report,
        artifactsDir: report.outputs.artifactsDir,
      }
    },
    async check(): Promise<CheckResult> {
      if (!last) return { ok: false, checks: [], errors: ['尚未构建，先调用 wish_build'] }
      const { planId, outDir } = last
      const report = await build({ outDir })
      last = { planId, outDir, report }
      return {
        ok: report.ok,
        checks: report.checks,
        validate: {
          schematic: report.validations.schematic?.ok ?? false,
          pcb: report.validations.pcb?.ok ?? false,
        },
        errors: report.errors,
        reportPath: report.outputs.report,
      }
    },
    async exportBoard(args: { formats?: string[] } | null | undefined): Promise<BoardExportResult> {
      if (!last) return { ok: false, formats: [], outDir: null, manifestPath: null, files: [], errors: ['尚未构建，先调用 wish_build'] }
      const outDir = join(last.outDir, 'exports')
      const formats = args?.formats && args.formats.length > 0 ? args.formats : undefined
      const res = await exportFn({ eprj3Path: last.report.project.eprj3, outDir, formats })
      mkdirSync(outDir, { recursive: true })
      const manifestPath = join(outDir, 'manifest.json')
      writeFileSync(manifestPath, JSON.stringify(res, null, 2))
      return { ok: res.ok, formats: res.formats, outDir, manifestPath, files: res.files, errors: res.errors }
    },
  }

  const defs = [
    defineTool({
      name: 'wish_plan',
      description: '把用户原话转为用例 1 方案卡（块、器件、网络、假设、警告）。返回 planId 供 wish_build 使用。',
      parameters: {
        request: { type: 'string', required: true, description: '用户原话（中文许愿内容）' },
      },
      output: {
        schema: OUTPUT_SCHEMA,
        render: (_args, value) => [{ type: 'text', text: renderPlan(value as PlanCard & { planId: string }) }],
      },
      async execute(args, exec) {
        exec.signal?.throwIfAborted?.()
        return handlers.plan(args)
      },
    }),
    defineTool({
      name: 'wish_build',
      description: '按 planId 构建用例 1：生成原理图与 PCB 工程、调用 lceda-pro 校验与回读，返回构建报告。',
      timeoutMs: 300000,
      parameters: {
        planId: { type: 'string', required: true, description: 'wish_plan 返回的 planId' },
      },
      output: {
        schema: OUTPUT_SCHEMA,
        render: (_args, value) => [{ type: 'text', text: renderBuild(value as BuildReport) }],
      },
      async execute(args, exec) {
        exec.signal?.throwIfAborted?.()
        return handlers.build(args)
      },
    }),
    defineTool({
      name: 'board_inspect',
      description: '查看当前最近一次构建的板子摘要：构建状态、生成统计、校验结果与报告路径。',
      parameters: {},
      output: {
        schema: OUTPUT_SCHEMA,
        render: (_args, value) => [{ type: 'text', text: renderInspect(value as InspectResult) }],
      },
      async execute(_args, exec) {
        exec.signal?.throwIfAborted?.()
        return handlers.inspect()
      },
    }),
    defineTool({
      name: 'board_check',
      description: '对最近一次构建重新复跑校验（format validate 与网表/DRC 规则），返回逐条结果。',
      timeoutMs: 300000,
      parameters: {},
      output: {
        schema: OUTPUT_SCHEMA,
        render: (_args, value) => [{ type: 'text', text: renderCheck(value as CheckResult) }],
      },
      async execute(_args, exec) {
        exec.signal?.throwIfAborted?.()
        return handlers.check()
      },
    }),
    defineTool({
      name: 'board_export',
      description: '对最近一次构建导出制造文件（Gerber、BOM、PickAndPlace、STEP、原理图 PDF/PNG/SVG、PCB PDF、DXF），返回导出清单。',
      timeoutMs: 300000,
      parameters: {
        formats: {
          type: 'array',
          items: { type: 'string' },
          description: '可选；要导出的格式子集，如 ["gerber","bom","pnp"]；省略=全部（gerber/bom/pnp/step/sch-pdf/sch-png/sch-svg/pcb-pdf/dxf）',
        },
      },
      output: { schema: OUTPUT_SCHEMA, render: (_args, value) => [{ type: 'text', text: renderExport(value as BoardExportResult) }] },
      async execute(args, exec) {
        exec.signal?.throwIfAborted?.()
        return handlers.exportBoard(args)
      },
    }),
  ]

  return { defs, handlers, getLastBuild: (): LastBuild | null => last }
}

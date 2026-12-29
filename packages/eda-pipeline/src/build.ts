import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
  CASE1_TEMPLATES,
  case1,
  emitPcb,
  emitSchematic,
  resolveDesign,
  serializeRecords,
  verifyAll,
  writeProject,
  type CheckResult,
} from '../../eda-engine/src/index.ts'
import { readbackProject, type ReadbackOptions, type ReadbackResult } from '../../eda-bridge/src/readback.ts'
import { exportBoard, type ExportOptions, type ExportResult } from '../../eda-bridge/src/export.ts'
import { validateFile, type ValidateResult } from '../../eda-bridge/src/validate.ts'
import type { Runner } from '../../eda-bridge/src/run.ts'

export interface BuildDeps {
  validate: (bin: string, filePath: string, opts?: { runner?: Runner; timeoutMs?: number }) => Promise<ValidateResult>
  readback: (bin: string, opts: ReadbackOptions) => Promise<ReadbackResult>
  export?: (bin: string, opts: ExportOptions) => Promise<ExportResult>
}

export interface BuildOptions {
  outDir: string
  lcedaBin?: string
  runner?: Runner
  timeoutMs?: number
  deps?: Partial<BuildDeps>
  export?: boolean
  exportFormats?: string[]
}

interface ArtifactSummary {
  kind: string
  file: string
  saved: boolean
  exists: boolean
}

export interface BuildReport {
  ok: boolean
  design: string
  generatedAt: string
  elapsedMs: number
  outDir: string
  project: { dir: string; eprj3: string; sheet: string; pcb: string }
  generated: { schRecords: number; pcbRecords: number; lines: number; vias: number; components: number }
  validations: { schematic: ValidateResult | null; pcb: ValidateResult | null }
  checks: CheckResult[]
  readback: {
    pages: number
    pcbs: number
    errors: string[]
    bomFiles: ArtifactSummary[]
    imageFiles: ArtifactSummary[]
  }
  exports?: ExportResult | null
  outputs: { report: string; artifactsDir: string; projectDir: string; eprj3: string; exportsDir?: string }
  errors: string[]
}

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export async function buildCase1(opts: BuildOptions): Promise<BuildReport> {
  const started = Date.now()
  const outDir = resolve(opts.outDir)
  mkdirSync(outDir, { recursive: true })

  const bin = opts.lcedaBin ?? process.env.WISH_LCEDA_BIN ?? 'lceda-pro'
  const deps: BuildDeps = { validate: validateFile, readback: readbackProject, export: exportBoard, ...opts.deps }
  const errors: string[] = []

  const design = resolveDesign('case1', case1(), CASE1_TEMPLATES)
  const schematicUuid = 'e29c1d7709c34a2e'
  const sheetUuid = 'ea6d0c40a1576515'
  const pcbUuid = '31fcc6617aca97ff'
  const boardUuid = 'b928e3404d112d89'
  const schRecords = emitSchematic(design, { title: 'case1', schematicUuid, sheetUuid })
  const pcbRecords = emitPcb(design, { pcbUuid, boardUuid, title: 'PCB1' })
  const projectDir = join(outDir, 'project')
  const written = writeProject(projectDir, {
    name: 'Proj',
    boardUuid,
    schematicUuid,
    sheetUuid,
    schematicName: 'Schematic1',
    sheetName: 'P1',
    sheetTitle: 'P1',
    schRecords,
    pcbUuid,
    pcbTitle: 'PCB1',
    pcbRecords: serializeRecords(pcbRecords),
  })

  const generated = {
    schRecords: schRecords.length,
    pcbRecords: pcbRecords.length,
    lines: pcbRecords.filter(r => r.type === 'LINE').length,
    vias: pcbRecords.filter(r => r.type === 'VIA').length,
    components: pcbRecords.filter(r => r.type === 'COMPONENT').length,
  }

  const validations: BuildReport['validations'] = { schematic: null, pcb: null }
  for (const [key, file] of [['schematic', written.sheetPath], ['pcb', written.pcbPath]] as const) {
    try {
      validations[key] = await deps.validate(bin, file, { runner: opts.runner, timeoutMs: opts.timeoutMs })
    } catch (e) {
      errors.push(`validate ${key}: ${msg(e)}`)
    }
  }

  const artifactsDir = join(outDir, 'artifacts')
  mkdirSync(artifactsDir, { recursive: true })
  let rb: ReadbackResult | null = null
  try {
    rb = await deps.readback(bin, {
      eprj3Path: written.eprj3Path,
      outDir: artifactsDir,
      timeoutMs: opts.timeoutMs ?? 120000,
    })
  } catch (e) {
    errors.push(`readback: ${msg(e)}`)
  }

  let checks: CheckResult[] = []
  let readbackSummary: BuildReport['readback'] = { pages: 0, pcbs: 0, errors: [], bomFiles: [], imageFiles: [] }
  if (rb) {
    for (const err of rb.errors) errors.push(`readback: ${err}`)
    checks = verifyAll(design, { netlist: rb.netlist, pcbDrc: rb.pcbDrc, schDrc: rb.schDrc }).checks
    const bomFiles: ArtifactSummary[] = rb.bomFiles.map(f => ({
      kind: f.kind,
      file: f.file,
      saved: Boolean(f.saved),
      exists: existsSync(f.file),
    }))
    const imageFiles: ArtifactSummary[] = rb.imageFiles.map(f => ({
      kind: f.kind,
      file: f.file,
      saved: Boolean(f.saved),
      exists: existsSync(f.file),
    }))
    readbackSummary = { pages: rb.pages.length, pcbs: rb.pcbs.length, errors: rb.errors, bomFiles, imageFiles }

    for (const kind of ['sch', 'pcb']) {
      const found = imageFiles.find(f => f.kind === kind && f.saved && f.exists)
      if (!found) {
        errors.push(`missing ${kind} screenshot`)
        continue
      }
      const sig = readFileSync(found.file).subarray(0, 4).toString('hex')
      if (sig !== '89504e47') errors.push(`invalid ${kind} screenshot`)
    }
    const validBom = (kind: string) =>
      bomFiles.some(f => f.kind === kind && f.saved && f.exists && statSync(f.file).size > 0)
    if (!validBom('sch') || !validBom('pcb')) errors.push('missing BOM export')
  }

  let exports: ExportResult | null = null
  let exportsDir: string | undefined
  if (opts.export) {
    exportsDir = join(outDir, 'exports')
    try {
      exports = await deps.export(bin, {
        eprj3Path: written.eprj3Path,
        outDir: exportsDir,
        formats: opts.exportFormats,
        timeoutMs: opts.timeoutMs ?? 180000,
        runner: opts.runner,
      })
      for (const err of exports.errors) errors.push(`export: ${err}`)
    } catch (e) {
      errors.push(`export: ${msg(e)}`)
    }
  }

  const ok =
    errors.length === 0 &&
    validations.schematic?.ok === true &&
    validations.pcb?.ok === true &&
    checks.length > 0 &&
    checks.every(c => c.ok) &&
    (!opts.export || (exports !== null && exports.ok && exports.errors.length === 0))

  const reportPath = join(outDir, 'report.json')
  const outputs: BuildReport['outputs'] = { report: reportPath, artifactsDir, projectDir, eprj3: written.eprj3Path }
  if (exportsDir !== undefined) outputs.exportsDir = exportsDir
  const report: BuildReport = {
    ok,
    design: 'case1',
    generatedAt: new Date().toISOString(),
    elapsedMs: Date.now() - started,
    outDir,
    project: { dir: projectDir, eprj3: written.eprj3Path, sheet: written.sheetPath, pcb: written.pcbPath },
    generated,
    validations,
    checks,
    readback: readbackSummary,
    exports,
    outputs,
    errors,
  }
  writeFileSync(reportPath, JSON.stringify(report, null, 2))
  return report
}

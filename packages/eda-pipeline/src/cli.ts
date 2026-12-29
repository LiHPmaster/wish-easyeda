#!/usr/bin/env node
import { pathToFileURL } from 'node:url'
import { buildCase1, type BuildReport } from './build.ts'

function usage(): never {
  console.error('用法: node packages/eda-pipeline/src/cli.ts [case1] --out <dir> [--bin <lceda-pro>] [--export]')
  process.exit(2)
}

export function parseCliArgs(argv: string[]): { outDir: string; bin?: string; export?: boolean } {
  let outDir = ''
  let bin: string | undefined
  let doExport = false
  let positional = 0
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--out' || a === '-o') outDir = argv[++i] ?? ''
    else if (a.startsWith('--out=')) outDir = a.slice('--out='.length)
    else if (a === '--bin') bin = argv[++i] ?? ''
    else if (a.startsWith('--bin=')) bin = a.slice('--bin='.length)
    else if (a === '--export') doExport = true
    else if (a === 'case1' && positional === 0) positional++
    else usage()
  }
  if (!outDir || bin === '') usage()
  return doExport ? { outDir, ...(bin !== undefined ? { bin } : {}), export: true } : bin !== undefined ? { outDir, bin } : { outDir }
}

function formatLabel(result: BuildReport['validations']['schematic']): string {
  if (!result) return '未执行'
  return result.ok ? '通过' : '失败'
}

function printReport(report: BuildReport): void {
  console.log(`用例 1 端到端构建: ${report.ok ? 'OK' : 'FAILED'}`)
  console.log(`  工程: ${report.project.dir}`)
  console.log(`  报告: ${report.outputs.report}`)
  console.log(`  校验: ${report.checks.map(c => `${c.ruleId}=${c.ok ? '通过' : '失败'}`).join(' ')}`)
  console.log(
    `  校验器: 原理图 format validate=${formatLabel(report.validations.schematic)}, PCB format validate=${formatLabel(report.validations.pcb)}`,
  )
  console.log(`  产物: ${report.outputs.artifactsDir}（sch-bom.csv / pcb-bom.csv / sch-sheet.png / pcb-board.png）`)
  if (report.exports) {
    const exp = report.exports
    console.log(`导出: ${exp.ok ? 'OK' : 'FAILED'}（${exp.files.length} 个文件）-> ${report.outputs.exportsDir ?? exp.outDir}`)
    for (const fmt of exp.formats) {
      const files = exp.files.filter(f => f.format === fmt)
      const bad = files.filter(f => !f.saved || !f.exists || (f.bytes ?? 0) <= 0)
      const status = files.length > 0 && bad.length === 0 ? `${files.length} 个文件` : `失败${bad.length > 0 ? `（${bad.map(f => f.id).join(', ')}）` : ''}`
      console.log(`  ${fmt}: ${status}`)
    }
    for (const err of exp.errors) console.log(`  导出错误: ${err}`)
  }
  for (const err of report.errors) console.log(`  错误: ${err}`)
}

async function main(): Promise<void> {
  const { outDir, bin, export: doExport } = parseCliArgs(process.argv.slice(2))
  try {
    const report = await buildCase1({ outDir, lcedaBin: bin, export: doExport })
    printReport(report)
    process.exitCode = report.ok ? 0 : 1
  } catch (e) {
    console.error(`构建失败: ${e instanceof Error ? e.message : String(e)}`)
    process.exitCode = 1
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const bin = process.env.WISH_LCEDA_BIN || 'lceda-pro'
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const cliPath = join(root, 'packages', 'eda-pipeline', 'src', 'cli.ts')
const workDir = mkdtempSync(join(tmpdir(), 'wish-e2e-'))
const outDir = join(workDir, 'out')

try {
  const cli = spawnSync(process.execPath, [cliPath, 'case1', '--out', outDir], {
    encoding: 'utf8',
    timeout: 300000,
  })
  if (cli.stdout.trim()) console.log(cli.stdout.trim())
  if (cli.stderr.trim()) console.error(cli.stderr.trim())
  assert.equal(cli.status, 0, `cli exited ${cli.status}${cli.error ? ` (${cli.error.message})` : ''}`)
  assert.match(cli.stdout, /OK/)

  const reportPath = join(outDir, 'report.json')
  assert.ok(existsSync(reportPath), 'report.json exists')
  const reportText = readFileSync(reportPath, 'utf8')
  const report = JSON.parse(reportText)
  if (!report.ok || report.errors.length > 0) {
    console.log(JSON.stringify(report, null, 2))
  }

  // 1. 整体通过且无错误
  assert.equal(report.ok, true, `report.ok false: ${report.errors.join(' | ')}`)
  assert.deepEqual(report.errors, [])

  // 2. format validate 门禁
  assert.equal(report.validations.schematic?.ok, true, 'schematic format validate')
  assert.equal(report.validations.pcb?.ok, true, 'pcb format validate')

  // 3. 五项校验齐且全通过
  assert.deepEqual(
    report.checks.map(c => c.ruleId),
    ['netlist-equivalent', 'connectivity', 'drc-zero', 'sch-drc-zero', 'bom'],
  )
  assert.ok(report.checks.every(c => c.ok), JSON.stringify(report.checks.filter(c => !c.ok)))
  assert.equal(report.checks.find(c => c.ruleId === 'drc-zero').ok, true)
  assert.equal(report.checks.find(c => c.ruleId === 'netlist-equivalent').ok, true)

  // 4. 报告落盘且指向自身
  const parsed = JSON.parse(reportText)
  assert.equal(parsed.ok, true)
  assert.equal(resolve(parsed.outputs.report), resolve(reportPath))

  // 与 M3b 新 PCB 布局基线一致
  assert.equal(report.generated.lines, 85, `lines ${report.generated.lines}`)
  assert.equal(report.generated.vias, 43, `vias ${report.generated.vias}`)
  assert.equal(report.generated.components, 16, `components ${report.generated.components}`)

  // 5. artifacts 四个文件存在非空且签名正确
  const artifactsDir = join(outDir, 'artifacts')
  const names = ['sch-bom.csv', 'pcb-bom.csv', 'sch-sheet.png', 'pcb-board.png']
  const sizes = {}
  for (const name of names) {
    const file = join(artifactsDir, name)
    assert.ok(existsSync(file), `${name} exists`)
    const size = statSync(file).size
    assert.ok(size > 0, `${name} non-empty`)
    sizes[name] = size
    const buf = readFileSync(file)
    if (name.endsWith('.png')) {
      assert.equal(buf.subarray(0, 4).toString('hex'), '89504e47', `${name} png signature`)
    } else {
      assert.equal(buf.subarray(0, 2).toString('hex'), 'fffe', `${name} utf-16le BOM`)
    }
  }

  // 6. 会话列表仅作摘要打印（不检查其他进程的会话，CLI 内部 finally 关闭自有会话）
  const sess = spawnSync(bin, ['session', 'list'], { encoding: 'utf8', timeout: 60000 })
  let alive = null
  try {
    const sessOut = JSON.parse(sess.stdout)
    const sessAll = Array.isArray(sessOut.value) ? sessOut.value : Array.isArray(sessOut) ? sessOut : []
    alive = sessAll.filter(s => s && s.status !== 'closed').length
  } catch {
    alive = null
  }

  console.log(JSON.stringify({
    lines: report.generated.lines,
    vias: report.generated.vias,
    comps: report.generated.components,
    drc: report.checks.find(c => c.ruleId === 'drc-zero').ok,
    checks: report.checks.map(c => ({ ruleId: c.ruleId, ok: c.ok })),
    artifacts: sizes,
    sessions: { alive },
  }, null, 2))
  console.log('VERIFY_CASE1_E2E_OK')
} finally {
  rmSync(workDir, { recursive: true, force: true })
}

import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readbackProject } from '../packages/eda-bridge/src/readback.ts'

const root = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const fixture = join(root, 'fixtures', 'project-lib', 'project-minimal')
const bin = process.env.WISH_LCEDA_BIN || 'lceda-pro'
const workDir = mkdtempSync(join(tmpdir(), 'wish-readback-'))
const outDir = join(workDir, 'out')

try {
  const projDir = join(workDir, 'project-minimal')
  cpSync(fixture, projDir, { recursive: true })

  const result = await readbackProject(bin, {
    eprj3Path: join(projDir, 'project-minimal.eprj3'),
    outDir,
    waitMs: 2500,
    timeoutMs: 90000,
  })

  assert.ok(result.pages.length >= 1, 'pages >= 1')
  assert.ok(result.pcbs.length >= 1, 'pcbs >= 1')
  assert.deepEqual(result.errors, [], `errors: ${result.errors.join('; ')}`)

  const netlist = result.netlist
  assert.ok(netlist && typeof netlist === 'object', 'netlist object')
  const designators = Object.values(netlist.components || {}).map(c => c?.props?.Designator)
  assert.ok(designators.includes('R1'), `netlist includes R1 (got ${designators.join(',')})`)
  assert.ok(designators.includes('C1'), `netlist includes C1 (got ${designators.join(',')})`)
  assert.ok(typeof result.netlistProtel === 'string' && result.netlistProtel.includes('R1') && result.netlistProtel.includes('C1'), 'Protel2 netlist includes R1/C1')

  assert.ok(Array.isArray(result.schDrc), 'schDrc is array')
  assert.ok(result.pcbDrc && typeof result.pcbDrc === 'object' && typeof result.pcbDrc.state === 'string', 'pcbDrc has state')

  assert.ok(result.bomFiles.length >= 2, 'sch+pcb bom files')
  for (const f of result.bomFiles) {
    assert.ok(existsSync(f.file), `bom exists: ${f.file}`)
    const size = statSync(f.file).size
    assert.ok(size > 0, `bom non-empty: ${f.file}`)
    assert.equal(readFileSync(f.file).subarray(0, 2).toString('hex'), 'fffe', `bom utf-16le BOM: ${f.kind}`)
  }

  assert.ok(result.imageFiles.length >= 2, 'sch+pcb png files')
  for (const f of result.imageFiles) {
    assert.ok(existsSync(f.file), `image exists: ${f.file}`)
    const size = statSync(f.file).size
    assert.ok(size > 0, `image non-empty: ${f.file}`)
    assert.equal(readFileSync(f.file).subarray(0, 4).toString('hex'), '89504e47', `png signature: ${f.kind}`)
  }

  const summary = {
    pages: result.pages,
    pcbs: result.pcbs,
    consistent: result.consistent,
    netlistDesignators: designators,
    protelLength: result.netlistProtel.length,
    schDrc: result.schDrc,
    pcbDrc: { state: result.pcbDrc.state, totalCount: result.pcbDrc.totalCount, violations: (result.pcbDrc.violations || []).map(v => v.errorType) },
    bomFiles: result.bomFiles.map(f => ({ kind: f.kind, file: f.file.split(/[\\/]/).pop(), size: statSync(f.file).size, saved: f.saved })),
    imageFiles: result.imageFiles.map(f => ({ kind: f.kind, name: f.name, file: f.file.split(/[\\/]/).pop(), size: statSync(f.file).size, saved: f.saved })),
    errors: result.errors,
  }
  console.log(JSON.stringify(summary, null, 2))
  console.log('VERIFY_READBACK_OK')
} finally {
  rmSync(workDir, { recursive: true, force: true })
}

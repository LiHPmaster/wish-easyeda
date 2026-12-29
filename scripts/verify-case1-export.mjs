import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateRawSync } from 'node:zlib'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const cliPath = join(root, 'packages', 'eda-pipeline', 'src', 'cli.ts')
const workDir = mkdtempSync(join(tmpdir(), 'wish-export-e2e-'))
const outDir = join(workDir, 'out')
const keepOut = process.env.WISH_EXPORT_KEEP === '1'

function readZip(path) {
  const buf = readFileSync(path)
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  assert.ok(eocd >= 0, `${path}: zip EOCD not found`)
  const count = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  const entries = []
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50, `${path}: bad central dir #${i}`)
    const flags = buf.readUInt16LE(p + 8)
    const method = buf.readUInt16LE(p + 10)
    const csize = buf.readUInt32LE(p + 20)
    const usize = buf.readUInt32LE(p + 24)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const localOffset = buf.readUInt32LE(p + 42)
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString(flags & 0x800 ? 'utf8' : 'latin1')
    const lNameLen = buf.readUInt16LE(localOffset + 26)
    const lExtraLen = buf.readUInt16LE(localOffset + 28)
    const start = localOffset + 30 + lNameLen + lExtraLen
    const raw = buf.subarray(start, start + csize)
    const data = method === 0 ? raw : method === 8 ? inflateRawSync(raw) : null
    entries.push({ name, size: usize, data })
    p += 46 + nameLen + extraLen + commentLen
  }
  return entries
}

function decodeUtf16(path) {
  const b = readFileSync(path)
  assert.equal(b[0], 0xff, `${path}: missing UTF-16LE BOM hi`)
  assert.equal(b[1], 0xfe, `${path}: missing UTF-16LE BOM lo`)
  return b.toString('utf16le').replace(/^\uFEFF/, '')
}

try {
  const t0 = Date.now()
  const cli = spawnSync(process.execPath, [cliPath, 'case1', '--out', outDir, '--export'], {
    encoding: 'utf8',
    timeout: 300000,
  })
  const cliMs = Date.now() - t0
  if (cli.stdout.trim()) console.log(cli.stdout.trim())
  if (cli.stderr.trim()) console.error(cli.stderr.trim())
  assert.equal(cli.status, 0, `cli exited ${cli.status}${cli.error ? ` (${cli.error.message})` : ''}`)
  assert.match(cli.stdout, /用例 1 端到端构建: OK/)

  const reportPath = join(outDir, 'report.json')
  assert.ok(existsSync(reportPath), 'report.json exists')
  const report = JSON.parse(readFileSync(reportPath, 'utf8'))
  if (!report.ok || report.errors.length > 0) console.log(JSON.stringify(report, null, 2))

  assert.equal(report.ok, true, `report.ok false: ${report.errors.join(' | ')}`)
  assert.deepEqual(report.errors, [])
  const exp = report.exports
  assert.ok(exp, 'report.exports exists')
  assert.equal(exp.ok, true, `exports.ok false: ${exp.errors.join(' | ')}`)
  assert.deepEqual(exp.errors, [])
  assert.equal(exp.formats.length, 9, `formats ${exp.formats.join(',')}`)
  assert.equal(exp.files.length, 11, `files ${exp.files.length}`)

  const by = new Map(exp.files.map(f => [f.id, f]))
  const expectedIds = ['gerber', 'bom.csv', 'bom.xlsx', 'pnp.csv', 'pnp.xlsx', 'step', 'pcb-pdf', 'dxf', 'sch-pdf', 'sch-png', 'sch-svg']
  for (const id of expectedIds) assert.ok(by.has(id), `missing export file id ${id}`)
  for (const id of expectedIds) {
    const f = by.get(id)
    assert.equal(f.saved, true, `${id}: not saved`)
    assert.equal(f.exists, true, `${id}: not exists`)
    assert.ok(existsSync(f.file), `${id}: file missing on disk`)
    assert.ok(statSync(f.file).size > 0, `${id}: file empty`)
    assert.ok(f.bytes > 0, `${id}: bytes not recorded`)
  }
  const path = (id) => by.get(id).file

  // Gerber zip
  const gerberBuf = readFileSync(path('gerber'))
  assert.equal(gerberBuf.subarray(0, 4).toString('hex'), '504b0304', 'gerber zip magic')
  const gerberNames = readZip(path('gerber')).map(e => e.name)
  for (const n of ['Gerber_TopLayer.GTL', 'Gerber_BottomLayer.GBL', 'Gerber_BoardOutlineLayer.GKO', 'Drill_PTH_Through.DRL']) {
    assert.ok(gerberNames.includes(n), `gerber missing ${n}`)
  }

  // BOM / PnP csv (UTF-16LE TSV) + xlsx zip
  const bomText = decodeUtf16(path('bom.csv'))
  const bomLines = bomText.split(/\r?\n/).filter(Boolean)
  assert.ok(bomLines.length >= 2, `bom.csv lines ${bomLines.length}`)
  assert.ok(bomText.includes('Designator') && bomText.includes('Comment'), 'bom.csv header columns')
  const pnpText = decodeUtf16(path('pnp.csv'))
  const pnpLines = pnpText.split(/\r?\n/).filter(Boolean)
  assert.ok(pnpLines.length >= 2, `pnp.csv lines ${pnpLines.length}`)
  assert.ok(pnpText.includes('Designator') && pnpText.includes('Mid X'), 'pnp.csv header columns')
  assert.equal(readFileSync(path('bom.xlsx')).subarray(0, 4).toString('hex'), '504b0304', 'bom.xlsx zip magic')
  assert.equal(readFileSync(path('pnp.xlsx')).subarray(0, 4).toString('hex'), '504b0304', 'pnp.xlsx zip magic')

  // STEP
  const stepText = readFileSync(path('step'), 'utf8')
  assert.ok(stepText.startsWith('ISO-10303-21;'), 'step header')

  // PDFs / PNG / SVG / DXF
  assert.equal(readFileSync(path('sch-pdf')).subarray(0, 4).toString('latin1'), '%PDF', 'sch-pdf header')
  assert.equal(readFileSync(path('pcb-pdf')).subarray(0, 4).toString('latin1'), '%PDF', 'pcb-pdf header')
  assert.equal(readFileSync(path('sch-png')).subarray(0, 4).toString('hex'), '89504e47', 'sch-png header')
  assert.ok(readFileSync(path('sch-svg'), 'utf8').includes('<svg'), 'sch-svg content')
  const dxf = readFileSync(path('dxf'), 'latin1')
  assert.ok(dxf.includes('$ACADVER') && dxf.includes('AC1021'), 'dxf ACADVER/AC1021')

  console.log(JSON.stringify({
    cliMs,
    ok: report.ok,
    exportsDir: exp.outDir,
    files: exp.files.map(f => ({ format: f.format, id: f.id, file: f.file, bytes: f.bytes, name: f.name, type: f.type })),
    gerberEntries: gerberNames.length,
    bomRows: bomLines.length - 1,
    pnpRows: pnpLines.length - 1,
  }, null, 2))
  if (keepOut) console.log('KEPT:', workDir)
  console.log('VERIFY_CASE1_EXPORT_OK')
} finally {
  if (!keepOut) rmSync(workDir, { recursive: true, force: true })
}

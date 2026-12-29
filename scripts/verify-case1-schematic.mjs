import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readbackProject } from '../packages/eda-bridge/src/readback.ts'
import {
  CASE1_TEMPLATES,
  case1,
  emitSchematic,
  resolveDesign,
  serializeRecords,
  writeProject,
} from '../packages/eda-engine/src/index.ts'

const root = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
void root
const bin = process.env.WISH_LCEDA_BIN || 'lceda-pro'
const workDir = mkdtempSync(join(tmpdir(), 'wish-sch-'))
const outDir = join(workDir, 'out')
const projDir = join(workDir, 'Proj')

function runLceda(args) {
  const res = spawnSync(bin, args, { encoding: 'utf8', timeout: 120000 })
  if (res.error) throw res.error
  return res
}

function minimalPcbRecords(pcbUuid) {
  return serializeRecords([
    { type: 'DOCHEAD', payload: { docType: 'PCB', uuid: pcbUuid, client: pcbUuid } },
    {
      type: 'META',
      id: 'META',
      payload: { board: pcbUuid, parent: '', title: 'PCB1', source: '', zIndex: null },
    },
    {
      type: 'CANVAS',
      id: 'CANVAS',
      payload: {
        originX: 0,
        originY: 0,
        unit: 'mm',
        gridXSize: 10,
        gridYSize: 10,
        snapXSize: 10,
        snapYSize: 10,
        altSnapXSize: 5,
        altSnapYSize: 5,
        gridType: 'GRID',
        multiGridType: 'GRID',
        multiGridRatio: 5,
        highlightValue: 0.5,
        layerBrightness: 'NORMAL',
      },
    },
  ])
}

try {
  const design = resolveDesign('case1', case1(), CASE1_TEMPLATES)
  const schRecords = emitSchematic(design, { title: 'case1', schematicUuid: 'e29c1d7709c34a2e', sheetUuid: 'ea6d0c40a1576515' })
  const pcbUuid = '31fcc6617aca97ff'
  const written = writeProject(projDir, {
    name: 'Proj',
    boardUuid: 'b928e3404d112d89',
    schematicUuid: 'e29c1d7709c34a2e',
    sheetUuid: 'ea6d0c40a1576515',
    schematicName: 'Schematic1',
    sheetName: 'P1',
    sheetTitle: 'P1',
    schRecords,
    pcbUuid,
    pcbTitle: 'PCB1',
    pcbRecords: minimalPcbRecords(pcbUuid),
  })

  // 1. format validate
  const val = runLceda(['format', 'validate', '--file', written.sheetPath.replace(/\\/g, '/')])
  if (val.status !== 0) throw new Error(`format validate exited ${val.status}: ${val.stdout}${val.stderr}`)
  const valOut = JSON.parse(val.stdout)
  assert.equal(valOut.ok, true, `format validate ok: ${val.stdout.slice(0, 1000)}`)
  const inner = valOut.value
  const errorProblems = (inner.problems || []).filter(p => String(p.severity).toLowerCase() === 'error')
  assert.equal(errorProblems.length, 0, `validate errors: ${JSON.stringify(errorProblems)}`)
  assert.ok((inner.summary?.error ?? 0) === 0, 'validate summary error 0')

  // 2. real headless readback
  const result = await readbackProject(bin, {
    eprj3Path: join(projDir, 'Proj.eprj3'),
    outDir,
    waitMs: 2500,
    timeoutMs: 120000,
  })
  assert.deepEqual(result.errors, [], `errors: ${result.errors.join('; ')}`)
  assert.ok(result.pages.length >= 1, 'pages >= 1')

  // 3. netlist equivalence
  const netlist = result.netlist
  assert.ok(netlist && typeof netlist === 'object', 'netlist object')
  const comps = netlist.components || {}
  const byDesignator = new Map()
  for (const c of Object.values(comps)) {
    const d = c?.props?.Designator
    if (d) byDesignator.set(d, c)
  }
  const designators = design.parts.map(p => p.ref)
  for (const ref of designators) {
    assert.ok(byDesignator.has(ref), `designator ${ref} in netlist (got ${[...byDesignator.keys()].join(',')})`)
  }
  assert.equal(byDesignator.size, 16, `netlist component count 16 (got ${byDesignator.size})`)

  const mismatches = []
  const pinNet = (comp, pin) => {
    const map = comp.pinInfoMap || comp.props?.pinInfoMap || comp.pins
    let entry = map?.[pin]
    if (entry && typeof entry === 'object') return entry.net ?? ''
    if (typeof entry === 'string') return entry
    return ''
  }
  for (const part of design.parts) {
    const comp = byDesignator.get(part.ref)
    const allPins = { ...part.pins }
    for (const [pin, want] of Object.entries(allPins)) {
      const got = pinNet(comp, pin)
      if (got !== want) mismatches.push(`${part.ref}.${pin}: want ${want} got "${got}"`)
    }
  }
  assert.deepEqual(mismatches, [], `pin net mismatches: ${mismatches.join('; ')}`)

  // 4. DRC: no error-level problems
  const drc = result.schDrc
  const drcItems = Array.isArray(drc) ? drc : []
  const drcErrors = drcItems.filter(it => {
    const s = String(it?.severity ?? it?.level ?? it?.type ?? '').toLowerCase()
    return s === 'error' || s === 'err' || it?.isError === true || it?.success === false
  })
  assert.deepEqual(drcErrors, [], `schDrc errors: ${JSON.stringify(drcErrors)}`)

  // 5. screenshot png
  const schImg = result.imageFiles.find(f => f.kind === 'sch')
  assert.ok(schImg, 'sch screenshot present')
  assert.ok(existsSync(schImg.file), 'sch screenshot file exists')
  const imgSize = statSync(schImg.file).size
  assert.ok(imgSize > 0, 'sch screenshot non-empty')
  assert.equal(readFileSync(schImg.file).subarray(0, 4).toString('hex'), '89504e47', 'png signature')

  // 6. no alive sessions left
  const sess = runLceda(['session', 'list'])
  const sessOut = JSON.parse(sess.stdout)
  const sessAll = Array.isArray(sessOut.value) ? sessOut.value : Array.isArray(sessOut) ? sessOut : []
  const sessList = sessAll.filter(s => s && s.status !== 'closed')
  assert.equal(sessList.length, 0, `no alive sessions: ${JSON.stringify(sessList)}`)

  const summary = {
    validate: { ok: inner.ok, summary: inner.summary, docs: inner.docs },
    pages: result.pages,
    netlistComponents: byDesignator.size,
    designators: designators.sort(),
    netlistKeys: Object.keys(comps),
    sampleComponent: comps[Object.keys(comps)[0]],
    schDrc: drc,
    schScreenshot: { file: schImg.file.split(/[\\/]/).pop(), size: imgSize },
    sessionsAfter: sessList.length,
    mismatches,
  }
  console.log(JSON.stringify(summary, null, 2))
  console.log('VERIFY_CASE1_SCHEMATIC_OK')
} finally {
  rmSync(workDir, { recursive: true, force: true })
}

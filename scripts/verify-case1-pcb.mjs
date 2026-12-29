import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeSession, invokeCodeFile, openProject } from '../packages/eda-bridge/src/readback.ts'
import {
  CASE1_TEMPLATES,
  case1,
  emitPcb,
  emitSchematic,
  resolveDesign,
  serializeRecords,
  writeProject,
} from '../packages/eda-engine/src/index.ts'

const bin = process.env.WISH_LCEDA_BIN || 'lceda-pro'
const workDir = mkdtempSync(join(tmpdir(), 'wish-pcb-'))
const outDir = join(workDir, 'out')
const projDir = join(workDir, 'Proj')
mkdirSync(outDir, { recursive: true })

function runLceda(args) {
  const res = spawnSync(bin, args, { encoding: 'utf8', timeout: 120000 })
  if (res.error) throw res.error
  return res
}

function validate(file) {
  const val = runLceda(['format', 'validate', '--file', file.replace(/\\/g, '/')])
  if (val.status !== 0) throw new Error(`format validate exited ${val.status}: ${val.stdout}${val.stderr}`)
  const out = JSON.parse(val.stdout)
  assert.equal(out.ok, true, `format validate ok: ${val.stdout.slice(0, 1000)}`)
  const inner = out.value
  const errors = (inner.problems || []).filter(p => String(p.severity).toLowerCase() === 'error')
  assert.equal(errors.length, 0, `validate errors: ${JSON.stringify(errors)}`)
  return { summary: inner.summary, docs: inner.docs }
}

const INVOKE_CODE = (outDirJson) => `const outDir = ${outDirJson};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const res = { drcState: null, drcTotal: null, violations: [], lineCount: null, viaCount: null, compCount: null, pcbNet: null, image: null, errors: [] };
try {
  let pcbs = (await eda.dmt_Pcb.getAllPcbsInfo()) || [];
  const deadline = Date.now() + 20000;
  while (pcbs.length === 0 && Date.now() < deadline) { await sleep(500); pcbs = (await eda.dmt_Pcb.getAllPcbsInfo()) || []; }
  if (pcbs.length === 0) throw new Error('no pcbs');
  const tab = await eda.dmt_EditorControl.openDocument(pcbs[0].uuid);
  await eda.dmt_EditorControl.activateDocument(tab);
  if (!(await eda.dmt_EditorControl.waitForDocumentReady(tab, 15000))) throw new Error('pcb not ready');
  await sleep(1000);
  const lines = (await eda.pcb_PrimitiveLine.getAll()) || [];
  const vias = (await eda.pcb_PrimitiveVia.getAll()) || [];
  const comps = (await eda.pcb_PrimitiveComponent.getAll()) || [];
  res.lineCount = lines.length;
  res.viaCount = vias.length;
  res.compCount = comps.length;
  const drc = await eda.pcb_Drc.checkDetailed();
  res.drcState = drc.state;
  res.drcTotal = drc.totalCount;
  res.violations = (drc.violations || []).slice(0, 20).map(v => ({ ruleName: v.ruleName, errorType: v.errorType, explanation: v.explanation, obj1Type: v.obj1Type }));
  try {
    const nlRaw = await eda.pcb_Net.getNetlist('JLCEDA');
    res.pcbNet = typeof nlRaw === 'string' ? JSON.parse(nlRaw) : nlRaw;
  } catch (e) { res.errors.push('pcbNet: ' + String(e && e.stack ? e.stack : e)); }
  try {
    const img = await eda.dmt_EditorControl.getCurrentRenderedAreaImage(tab);
    if (img) {
      const f = outDir + '/pcb-board.png';
      const saved = await eda.sys_FileSystem.saveFileToFileSystem(f, img);
      res.image = { file: f, size: img.size == null ? null : img.size, saved };
    }
  } catch (e) { res.errors.push('image: ' + String(e && e.stack ? e.stack : e)); }
} catch (e) {
  res.errors.push(String(e && e.stack ? e.stack : e));
}
return JSON.stringify(res);
`

try {
  const design = resolveDesign('case1', case1(), CASE1_TEMPLATES)
  const schematicUuid = 'e29c1d7709c34a2e'
  const sheetUuid = 'ea6d0c40a1576515'
  const pcbUuid = '31fcc6617aca97ff'
  const boardUuid = 'b928e3404d112d89'
  const schRecords = emitSchematic(design, { title: 'case1', schematicUuid, sheetUuid })
  const pcbRecords = emitPcb(design, { pcbUuid, boardUuid, title: 'PCB1' })
  const written = writeProject(projDir, {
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

  const pcbValidate = validate(written.pcbPath)
  validate(written.sheetPath)

  const expectedLines = pcbRecords.filter(r => r.type === 'LINE').length
  const expectedVias = pcbRecords.filter(r => r.type === 'VIA').length
  assert.ok(expectedLines > 0 && expectedVias > 0, 'generated tracks/vias non-empty')

  const sessionId = await openProject(bin, join(projDir, 'Proj.eprj3'), { timeoutMs: 60000 })
  let res
  const codePath = join(workDir, 'invoke.js')
  try {
    writeFileSync(codePath, INVOKE_CODE(JSON.stringify(outDir)))
    res = await invokeCodeFile(bin, sessionId, codePath, { timeoutMs: 120000 })
  } finally {
    try {
      await closeSession(bin, sessionId)
    } catch {
      // ignore close error, keep original failure
    }
  }
  if (typeof res === 'string') res = JSON.parse(res)
  assert.deepEqual(res.errors, [], `errors: ${res.errors.join(' | ')}`)

  // 1. 走线/过孔被真实加载（不被静默丢弃）
  assert.equal(res.lineCount, expectedLines, `LINE count ${res.lineCount} != ${expectedLines}`)
  assert.equal(res.viaCount, expectedVias, `VIA count ${res.viaCount} != ${expectedVias}`)
  assert.equal(res.compCount, 16, `component count ${res.compCount}`)

  // 2. DRC 归零
  assert.equal(res.drcState, 'passed', `pcb drc state ${res.drcState} total ${res.drcTotal} ${JSON.stringify(res.violations)}`)
  assert.equal(res.drcTotal, 0, `pcb drc total ${res.drcTotal} ${JSON.stringify(res.violations)}`)

  // 3. PCB 网表与 Design 一致（Designator/Value/pinInfoMap）
  const net = res.pcbNet
  assert.ok(net && typeof net === 'object', 'pcb netlist object')
  const byDesignator = new Map()
  for (const c of Object.values(net.components || {})) {
    const d = c && c.props && c.props.Designator
    if (d) byDesignator.set(d, c)
  }
  assert.equal(byDesignator.size, 16, `pcb netlist designators: ${[...byDesignator.keys()].join(',')}`)
  const pinNet = (comp, pin) => {
    const map = comp.pinInfoMap || (comp.props && comp.props.pinInfoMap) || comp.pins
    const entry = map && map[pin]
    if (entry && typeof entry === 'object') return entry.net || ''
    if (typeof entry === 'string') return entry
    return ''
  }
  const mismatches = []
  for (const part of design.parts) {
    const comp = byDesignator.get(part.ref)
    if (!comp) {
      mismatches.push(`${part.ref}: missing`)
      continue
    }
    if (comp.props && comp.props.Value !== undefined && String(comp.props.Value) !== String(part.value)) {
      mismatches.push(`${part.ref}: value want ${part.value} got ${comp.props.Value}`)
    }
    for (const [pin, want] of Object.entries(part.pins)) {
      const got = pinNet(comp, pin)
      if (got !== want) mismatches.push(`${part.ref}.${pin}: want ${want} got "${got}"`)
    }
  }
  assert.deepEqual(mismatches, [], `pcb netlist mismatches: ${mismatches.join('; ')}`)

  // 4. 截图证据
  assert.ok(res.image && res.image.saved, 'pcb screenshot saved')
  assert.ok(existsSync(res.image.file), 'pcb screenshot exists')
  const imgSize = statSync(res.image.file).size
  assert.ok(imgSize > 0, 'pcb screenshot non-empty')
  assert.equal(readFileSync(res.image.file).subarray(0, 4).toString('hex'), '89504e47', 'png signature')

  // 5. 本次会话已关闭（不检查其他进程的会话，避免误伤）
  const sess = runLceda(['session', 'list'])
  const sessOut = JSON.parse(sess.stdout)
  const sessAll = Array.isArray(sessOut.value) ? sessOut.value : Array.isArray(sessOut) ? sessOut : []
  const mine = sessAll.find(s => s && (s.sessionId === sessionId || s.id === sessionId))
  assert.ok(!mine || mine.status === 'closed', `own session still alive: ${JSON.stringify(mine)}`)

  console.log(JSON.stringify({
    validate: pcbValidate,
    lines: res.lineCount,
    vias: res.viaCount,
    comps: res.compCount,
    drc: { state: res.drcState, total: res.drcTotal },
    designators: [...byDesignator.keys()].sort(),
    image: { size: imgSize },
  }, null, 2))
  console.log('VERIFY_CASE1_PCB_OK')
} finally {
  rmSync(workDir, { recursive: true, force: true })
}

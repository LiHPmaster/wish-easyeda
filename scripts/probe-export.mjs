import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inflateRawSync } from 'node:zlib'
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
const workDir = mkdtempSync(join(tmpdir(), 'wish-export-'))
const outDir = join(workDir, 'out')
const projDir = join(workDir, 'Proj')
const keepOut = process.env.WISH_EXPORT_KEEP === '1'
mkdirSync(outDir, { recursive: true })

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

function pngSize(path) {
  const b = readFileSync(path)
  assert.equal(b.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${path}: PNG signature`)
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) }
}

function pdfPageCount(path) {
  const s = readFileSync(path).toString('latin1')
  return (s.match(/\/Type\s*\/Page\b/g) || []).length
}

function decodeUtf16(path) {
  const b = readFileSync(path)
  assert.equal(b[0], 0xff, `${path}: missing UTF-16LE BOM hi`)
  assert.equal(b[1], 0xfe, `${path}: missing UTF-16LE BOM lo`)
  return b.toString('utf16le').replace(/^\uFEFF/, '')
}

function parseTsv(text) {
  return text.split(/\r?\n/).filter(Boolean).map(line => line.split('\t').map(c => c.replace(/^"|"$/g, '')))
}

function headerHex(path) {
  return readFileSync(path).subarray(0, 16).toString('hex')
}

const INVOKE_CODE = (outDirJson) => `const outDir = ${outDirJson};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const result = { exports: [], errors: [] };
async function bytesHeader(file) {
  try {
    const buf = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    return Array.from(buf).map(b => b.toString(16).padStart(2, '0')).join('');
  } catch (e) { return null; }
}
async function attempt(name, outName, fn) {
  const t0 = Date.now();
  const rec = { name, outName, ok: false, ms: 0, meta: null, saved: false, error: null };
  try {
    const file = await fn();
    rec.ms = Date.now() - t0;
    if (!file) {
      rec.error = 'returned undefined/null';
    } else {
      rec.meta = { name: file.name ?? null, type: file.type ?? null, size: file.size ?? null, header: await bytesHeader(file) };
      if (outName) rec.saved = await eda.sys_FileSystem.saveFileToFileSystem(outDir + '/' + outName, file);
      rec.ok = true;
    }
  } catch (e) {
    rec.ms = Date.now() - t0;
    rec.error = String(e && e.stack ? e.stack : e);
  }
  result.exports.push(rec);
}
try {
  let pages = (await eda.dmt_Schematic.getAllSchematicPagesInfo()) || [];
  const pagesDeadline = Date.now() + 20000;
  while (pages.length === 0 && Date.now() < pagesDeadline) { await sleep(500); pages = (await eda.dmt_Schematic.getAllSchematicPagesInfo()) || []; }
  if (pages.length === 0) throw new Error('no schematic pages');
  const schTab = await eda.dmt_EditorControl.openDocument(pages[0].uuid);
  await eda.dmt_EditorControl.activateDocument(schTab);
  await eda.dmt_EditorControl.waitForDocumentReady(schTab, 15000);
  await sleep(800);

  await attempt('sch_bom_csv', 'sch-bom.csv', () => eda.sch_ManufactureData.getBomFile('sch-bom', 'csv'));
  await attempt('sch_png_default', 'sch.png', () => eda.sch_ManufactureData.getPngFile('sch'));
  await attempt('sch_png_1920', 'sch-1920.png', () => eda.sch_ManufactureData.getPngFile('sch-1920', { width: 1920 }));
  await attempt('sch_svg', 'sch.svg', () => eda.sch_ManufactureData.getSvgFile('sch'));
  await attempt('sch_export_pdf', 'sch-export.pdf', () => eda.sch_ManufactureData.getExportDocumentFile('sch-export', 'PDF', undefined, 'Current Schematic Page'));
  await attempt('sch_export_all_pdf', 'sch-export-all.zip', () => eda.sch_ManufactureData.getExportDocumentFile('sch-export-all', 'PDF', undefined, 'All Schematic'));
  await attempt('sch_export_png', 'sch-export.png', () => eda.sch_ManufactureData.getExportDocumentFile('sch-export', 'PNG', { theme: 'Black on White', lineWidth: 'Always 1px' }, 'Current Schematic Page'));
  await attempt('sch_export_svg', 'sch-export.svg', () => eda.sch_ManufactureData.getExportDocumentFile('sch-export', 'SVG', undefined, 'Current Schematic Page'));

  let pcbs = (await eda.dmt_Pcb.getAllPcbsInfo()) || [];
  const pcbsDeadline = Date.now() + 20000;
  while (pcbs.length === 0 && Date.now() < pcbsDeadline) { await sleep(500); pcbs = (await eda.dmt_Pcb.getAllPcbsInfo()) || []; }
  if (pcbs.length === 0) throw new Error('no pcbs');
  const pcbTab = await eda.dmt_EditorControl.openDocument(pcbs[0].uuid);
  await eda.dmt_EditorControl.activateDocument(pcbTab);
  await eda.dmt_EditorControl.waitForDocumentReady(pcbTab, 15000);
  await sleep(1000);

  await attempt('pcb_gerber_default', 'pcb-gerber-default.zip', () => eda.pcb_ManufactureData.getGerberFile('Gerber'));
  await attempt('pcb_gerber_custom', 'pcb-gerber-custom.zip', () => eda.pcb_ManufactureData.getGerberFile(
    'Custom_Gerber', false, 'mm', { integerNumber: 4, decimalNumber: 6 },
    { metallicDrillingInformation: true, nonMetallicDrillingInformation: true, drillTable: false, flyingProbeTestingFile: false },
    [{ layerId: 1, isMirror: false }, { layerId: 2, isMirror: false }, { layerId: 11, isMirror: false }],
    ['Pad', 'Via', 'Track', 'BoardOutline'],
  ));
  await attempt('pcb_manufacture_data', null, () => eda.pcb_ManufactureData.getManufactureData());
  await attempt('pcb_pnp_csv_mm', 'pcb-pnp.tsv', () => eda.pcb_ManufactureData.getPickAndPlaceFile('PickAndPlace.tsv', 'csv', 'mm'));
  await attempt('pcb_pnp_csv_mil', 'pcb-pnp-mil.tsv', () => eda.pcb_ManufactureData.getPickAndPlaceFile('PickAndPlace_mil.tsv', 'csv', 'mil'));
  await attempt('pcb_pnp_xlsx', 'pcb-pnp.xlsx', () => eda.pcb_ManufactureData.getPickAndPlaceFile('PickAndPlace.xlsx', 'xlsx', 'mm'));
  await attempt('pcb_bom_csv', 'pcb-bom.csv', () => eda.pcb_ManufactureData.getBomFile('pcb-bom', 'csv'));
  await attempt('pcb_bom_xlsx', 'pcb-bom.xlsx', () => eda.pcb_ManufactureData.getBomFile('pcb-bom', 'xlsx'));
  await attempt('pcb_pdf_default', 'pcb.pdf', () => eda.pcb_ManufactureData.getPdfFile('PCB_Documentation'));
  await attempt('pcb_pdf_paged', 'pcb-paged.pdf', () => eda.pcb_ManufactureData.getPdfFile('PCB_Documentation_paged', 'paged'));
  await attempt('pcb_pdf_separated', 'pcb-separated.zip', () => eda.pcb_ManufactureData.getPdfFile('PCB_Documentation_sep', 'separated'));
  await attempt('pcb_pdf_merged', 'pcb-merged.zip', () => eda.pcb_ManufactureData.getPdfFile('PCB_Documentation', 'merged'));
  await attempt('pcb_dxf', 'pcb.dxf', () => eda.pcb_ManufactureData.getDxfFile('Board_DXF', [{ layerId: 1, mirror: false }, { layerId: 2, mirror: false }, { layerId: 11, mirror: false }]));
  await attempt('pcb_3d_step', 'pcb-3d.step', () => eda.pcb_ManufactureData.get3DFile('Board_3D', 'step', ['Component Model'], 'Outfit', true));
  await attempt('pcb_3d_obj', 'pcb-3d-obj.zip', () => eda.pcb_ManufactureData.get3DFile('Board_3D_obj', 'obj', ['Component Model'], 'Parts', false));
  await attempt('pcb_screenshot', 'pcb-shot.png', () => eda.dmt_EditorControl.getCurrentRenderedAreaImage(pcbTab));
} catch (e) {
  result.errors.push(String(e && e.stack ? e.stack : e));
}
return JSON.stringify(result);
`

const tScript = Date.now()
let sessionId = null
let res
let invokeMs = 0
try {
  const design = resolveDesign('case1', case1(), CASE1_TEMPLATES)
  const schRecords = emitSchematic(design, { title: 'case1', schematicUuid: 'e29c1d7709c34a2e', sheetUuid: 'ea6d0c40a1576515' })
  const pcbRecords = emitPcb(design, { pcbUuid: '31fcc6617aca97ff', boardUuid: 'b928e3404d112d89', title: 'PCB1' })
  const written = writeProject(projDir, {
    name: 'Proj', boardUuid: 'b928e3404d112d89', schematicUuid: 'e29c1d7709c34a2e', sheetUuid: 'ea6d0c40a1576515',
    schematicName: 'Schematic1', sheetName: 'P1', sheetTitle: 'P1', schRecords,
    pcbUuid: '31fcc6617aca97ff', pcbTitle: 'PCB1', pcbRecords: serializeRecords(pcbRecords),
  })
  sessionId = await openProject(bin, written.eprj3Path, { timeoutMs: 60000 })
  const codePath = join(workDir, 'invoke.js')
  await new Promise(r => setTimeout(r, 2500))
  writeFileSync(codePath, INVOKE_CODE(JSON.stringify(outDir)))
  const tInvoke = Date.now()
  try {
    res = await invokeCodeFile(bin, sessionId, codePath, { timeoutMs: 180000 })
  } finally {
    invokeMs = Date.now() - tInvoke
  }
  try { await closeSession(bin, sessionId) } catch { /* keep original outcome */ }
  sessionId = null
  if (typeof res === 'string') res = JSON.parse(res)
  assert.deepEqual(res.errors, [], `invoke errors: ${res.errors.join(' | ')}`)

  const by = new Map(res.exports.map(e => [e.name, e]))
  const out = (name) => join(outDir, by.get(name).outName)
  const okSaved = (name) => {
    const e = by.get(name)
    assert.ok(e && e.ok && e.saved, `${name}: export failed: ${e && e.error}`)
    assert.ok(existsSync(out(name)), `${name}: output missing`)
  }
  for (const e of res.exports) {
    if (e.name === 'pcb_manufacture_data') continue
    okSaved(e.name)
  }
  const expectedFail = by.get('pcb_manufacture_data')
  assert.equal(expectedFail.ok, false)
  assert.match(expectedFail.error, /私有化/)
  const refs = design.parts.map(p => p.ref).sort()
  const details = {}

  // BOM (Schematic & PCB, UTF-16LE TSV despite .csv)
  const bomText = decodeUtf16(out('pcb_bom_csv'))
  const bomRows = parseTsv(bomText)
  assert.equal(bomRows[0].slice(0, 4).join('|'), 'No.|Quantity|Comment|Designator')
  assert.equal(bomRows.length - 1, 13)
  const bomRefs = bomRows.slice(1).flatMap(r => r[3].split(',')).sort()
  assert.deepEqual(bomRefs, refs)
  assert.equal(readFileSync(out('sch_bom_csv')).equals(readFileSync(out('pcb_bom_csv'))), true)
  const bomXlsx = readZip(out('pcb_bom_xlsx')).map(e => e.name)
  assert.ok(bomXlsx.includes('xl/workbook.xml') && bomXlsx.includes('xl/worksheets/sheet1.xml'))
  details.bom = { rows: 13, designators: refs.length, xlsxEntries: bomXlsx.length }

  // PickAndPlace (UTF-16LE TSV for csv; xlsx zip)
  const pnpRows = parseTsv(decodeUtf16(out('pcb_pnp_csv_mm')))
  const pnpHeader = pnpRows[0]
  assert.ok(pnpHeader.includes('Designator') && pnpHeader.includes('Mid X') && pnpHeader.includes('Layer') && pnpHeader.includes('Rotation'))
  const pnpRefs = pnpRows.slice(1).map(r => r[0]).sort()
  assert.deepEqual(pnpRefs, refs)
  assert.equal(by.get('pcb_pnp_csv_mm').meta.name, 'PickAndPlace.tsv')
  const j1mm = pnpRows.find(r => r[0] === 'J1')
  assert.ok(j1mm && j1mm[3] === '15.24mm' && j1mm[4] === '12.7mm' && j1mm[10] === 'T' && j1mm[11] === '0')
  const j1mil = parseTsv(decodeUtf16(out('pcb_pnp_csv_mil'))).find(r => r[0] === 'J1')
  assert.ok(j1mil && j1mil[3] === '600mil' && j1mil[4] === '500mil')
  const pnpXlsx = readZip(out('pcb_pnp_xlsx')).map(e => e.name)
  assert.ok(pnpXlsx.includes('xl/worksheets/sheet1.xml'))
  details.pnp = { rows: 16, columns: pnpHeader.length, j1mm: [j1mm[3], j1mm[4]], j1mil: [j1mil[3], j1mil[4]], xlsxEntries: pnpXlsx.length }

  // Gerber default + custom
  const gerberDefault = readZip(out('pcb_gerber_default'))
  const gdNames = gerberDefault.map(e => e.name)
  for (const n of ['Gerber_TopLayer.GTL', 'Gerber_BottomLayer.GBL', 'Gerber_BoardOutlineLayer.GKO', 'Drill_PTH_Through.DRL', 'Drill_NPTH_Through.DRL', 'Drill_PTH_Through_Via.DRL', 'FlyingProbeTesting.json', 'PCB下单必读.txt']) {
    assert.ok(gdNames.includes(n), `gerber default missing ${n}`)
  }
  assert.equal(by.get('pcb_gerber_default').meta.name, 'Gerber')
  assert.equal(by.get('pcb_gerber_default').meta.type, 'application/zip')
  const gtl = gerberDefault.find(e => e.name === 'Gerber_TopLayer.GTL').data.toString('utf8')
  assert.ok(gtl.startsWith('G04 Layer: TopLayer*') && gtl.includes('%FSLAX45Y45*%'))
  assert.ok(gerberDefault.find(e => e.name === 'Drill_PTH_Through.DRL').data.toString('utf8').includes(';TYPE=PLATED'))
  assert.ok(gerberDefault.find(e => e.name === 'Drill_NPTH_Through.DRL').data.toString('utf8').includes(';TYPE=NON_PLATED'))
  const gerberCustom = readZip(out('pcb_gerber_custom'))
  const gcNames = gerberCustom.map(e => e.name)
  for (const n of ['Gerber_TopLayer.GTL', 'Gerber_BottomLayer.GBL', 'Gerber_BoardOutlineLayer.GKO', 'Drill_PTH_Through.DRL']) assert.ok(gcNames.includes(n), `gerber custom missing ${n}`)
  assert.ok(!gcNames.some(n => /\.GTO$|\.GBO$/.test(n)))
  assert.ok(gerberCustom.find(e => e.name === 'Gerber_TopLayer.GTL').data.toString('utf8').includes('%FSLAX46Y46*%'))
  details.gerber = { defaultEntries: gdNames, customEntries: gcNames }

  // Schematic PNG / SVG / PDF
  const pngDefault = pngSize(out('sch_png_default'))
  const png1920 = pngSize(out('sch_png_1920'))
  const pngExport = pngSize(out('sch_export_png'))
  assert.equal(png1920.width, 1920)
  assert.ok(pngDefault.width > 0 && pngExport.width > 0)
  const svgA = readFileSync(out('sch_svg'))
  const svgB = readFileSync(out('sch_export_svg'))
  assert.ok(svgA.subarray(0, 4).toString() === '<svg')
  assert.equal(svgA.equals(svgB), true)
  const schPdf = readFileSync(out('sch_export_pdf'))
  assert.equal(schPdf.subarray(0, 8).toString(), '%PDF-1.4')
  const schAllZip = readZip(out('sch_export_all_pdf'))
  assert.equal(schAllZip.length, 1)
  assert.match(schAllZip[0].name, /\.pdf$/)
  assert.equal(schAllZip[0].data.subarray(0, 8).toString(), '%PDF-1.4')
  details.schematic = {
    pngDefault, png1920, pngExport,
    svgBytes: svgA.length,
    pdfBytes: schPdf.length,
    allZipEntries: schAllZip.map(e => e.name),
  }

  // PCB PDF modes
  const pcbPdf = readFileSync(out('pcb_pdf_default'))
  assert.equal(pcbPdf.subarray(0, 8).toString(), '%PDF-1.4')
  const pcbPages = pdfPageCount(out('pcb_pdf_default'))
  assert.equal(pcbPages, 6)
  assert.equal(pdfPageCount(out('pcb_pdf_paged')), 6)
  const sepNames = readZip(out('pcb_pdf_separated')).map(e => e.name)
  assert.ok(sepNames.includes('顶面自动位号图.pdf') && sepNames.includes('BOM.pdf') && sepNames.includes('钻孔图/Drill Drawing Layer.pdf.pdf'))
  const merged = readZip(out('pcb_pdf_merged'))
  assert.equal(merged.length, 6)
  assert.ok(merged.some(e => e.name.includes('BOM')))
  for (const e of merged) assert.equal(e.data.subarray(0, 8).toString(), '%PDF-1.4')
  details.pcbPdf = { pages: pcbPages, separatedEntries: sepNames.length, mergedEntries: merged.map(e => e.name) }

  // DXF / 3D / PCB screenshot
  const dxf = readFileSync(out('pcb_dxf')).toString('latin1')
  assert.ok(dxf.startsWith('  0\r\nSECTION') && dxf.includes('$ACADVER') && dxf.includes('AC1021'))
  const step = readFileSync(out('pcb_3d_step')).toString('utf8')
  assert.ok(step.startsWith('ISO-10303-21;') && step.includes('MANIFOLD_SOLID_BREP'))
  const objZip = readZip(out('pcb_3d_obj'))
  const objNames = objZip.map(e => e.name)
  assert.ok(objNames.some(n => n.endsWith('.obj')) && objNames.some(n => n.endsWith('.mtl')))
  const shot = pngSize(out('pcb_screenshot'))
  details.pcbOther = { dxfBytes: dxf.length, stepBytes: step.length, objEntries: objNames, shot }

  const files = res.exports.filter(e => e.saved).map(e => ({
    name: e.name, file: e.outName, ms: e.ms, bytes: statSync(out(e.name)).size, header: headerHex(out(e.name)), type: e.meta.type, returnedName: e.meta.name,
  }))
  console.log(JSON.stringify({
    ok: true,
    invokeMs,
    totalMs: Date.now() - tScript,
    expectedFailure: { name: 'pcb_manufacture_data', error: expectedFail.error.split('\n')[0] },
    details,
    exports: files,
  }, null, 2))
  if (keepOut) console.log('KEPT:', workDir)
  console.log('PROBE_EXPORT_OK')
} finally {
  if (sessionId) { try { await closeSession(bin, sessionId) } catch { /* ignore */ } }
  if (!keepOut) rmSync(workDir, { recursive: true, force: true })
}

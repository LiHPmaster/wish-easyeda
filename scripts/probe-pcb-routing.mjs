#!/usr/bin/env node
// Probe lceda-pro PCB record formats (track/via), coordinate model and DRC rules.
// Runs on throwaway copies in %TEMP%; never opens fixtures/ directly.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CASE1_TEMPLATES, case1, createIdGen, emitSchematic, resolveDesign, serializeRecords, writeProject } from '../packages/eda-engine/src/index.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BIN = process.env.WISH_LCEDA_BIN || 'lceda-pro'
const STAGE = process.argv[2] || 'coord'

const LIB_DOCS = JSON.parse(fs.readFileSync(path.join(ROOT, 'packages', 'eda-engine', 'src', 'lib', 'lib-docs.json'), 'utf8'))

function patchLibCanvas(rec) {
  if (rec.type !== 'CANVAS' || !rec.payload || typeof rec.payload !== 'object') return rec
  const p = rec.payload
  if ('snapXSize' in p && 'snapYSize' in p) return rec
  return { ...rec, payload: { ...p, snapXSize: p.snapXSize ?? p.gridXSize, snapYSize: p.snapYSize ?? p.gridYSize } }
}

function footprintPads(deviceKey) {
  const fp = LIB_DOCS.devices[deviceKey].docs.footprint.records
  return fp.filter(r => r.type === 'PAD').map(r => ({
    padNumber: String(r.payload.num),
    padId: r.id,
    centerX: r.payload.centerX,
    centerY: r.payload.centerY,
    width: r.payload.defaultPad?.width ?? 0,
    height: r.payload.defaultPad?.height ?? 0,
    layerId: r.payload.layerId,
    hole: r.payload.hole ?? null,
  }))
}

function footprintBBox(deviceKey) {
  const pads = footprintPads(deviceKey)
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const p of pads) {
    // relativeAngle 90 swaps pad width/height in footprint data
    const fpRec = LIB_DOCS.devices[deviceKey].docs.footprint.records.find(r => r.type === 'PAD' && r.id === p.padId)
    const rel = fpRec?.payload?.relativeAngle ?? 0
    const w = rel === 90 ? p.height : p.width
    const h = rel === 90 ? p.width : p.height
    minX = Math.min(minX, p.centerX - w / 2)
    maxX = Math.max(maxX, p.centerX + w / 2)
    minY = Math.min(minY, p.centerY - h / 2)
    maxY = Math.max(maxY, p.centerY + h / 2)
  }
  return { minX, minY, maxX, maxY }
}

/**
 * Hand-written PCB document (prototype emitter): embeds lib docs + BOARD + COMPONENT/ATTR/PAD_NET.
 * placement: ref -> { x, y, angle } | auto grid.
 */
function emitCase1Pcb(design, opts = {}) {
  const idGen = createIdGen(opts.seed ?? 'pcb:case1')
  const pcbUuid = opts.pcbUuid ?? '31fcc6617aca97ff'
  const boardW = opts.boardW ?? 6000
  const boardH = opts.boardH ?? 4000
  const records = []

  const usedDevices = []
  for (const part of design.parts) {
    if (!usedDevices.includes(part.device)) usedDevices.push(part.device)
  }
  for (const key of usedDevices) {
    const dev = LIB_DOCS.devices[key]
    records.push(
      ...dev.docs.symbol.records.map(patchLibCanvas),
      ...dev.docs.device.records.map(patchLibCanvas),
      ...dev.docs.footprint.records.map(patchLibCanvas),
    )
  }

  records.push({ type: 'DOCHEAD', payload: { docType: 'PCB', uuid: pcbUuid, client: pcbUuid } })
  records.push({ type: 'META', id: 'META', payload: { title: 'PCB1', parent: '', source: '', board: opts.boardUuid ?? 'b928e3404d112d89', zIndex: null } })
  records.push({
    type: 'CANVAS', id: 'CANVAS',
    payload: {
      originX: 0, originY: 0, unit: 'mil', gridXSize: 5, gridYSize: 5, snapXSize: 5, snapYSize: 5,
      altSnapXSize: 1, altSnapYSize: 1, gridType: 'GRID', multiGridType: 'NONE', multiGridRatio: 5,
      highlightValue: 0.5, layerBrightness: 'NORMAL',
    },
  })
  if (!opts.noBoard) records.push({ type: 'BOARD', id: 'BOARD', payload: { path: [['R', 0, 0, boardW, boardH, 0, 0]] } })

  let nextZ = 1
  const placements = []
  const cols = opts.cols ?? 4
  const pitchX = opts.pitchX ?? 1400
  const pitchY = opts.pitchY ?? 1000
  design.parts.forEach((part, i) => {
    let pos = opts.placement?.[part.ref]
    if (!pos) {
      const col = i % cols
      const row = Math.floor(i / cols)
      pos = { x: 800 + col * pitchX, y: 800 + row * pitchY, angle: 0 }
    }
    placements.push({ part, x: pos.x, y: pos.y, angle: pos.angle ?? 0 })
  })

  for (const [idx, { part, x, y, angle }] of placements.entries()) {
    const dev = LIB_DOCS.devices[part.device]
    const compId = idGen()
    const pads = footprintPads(part.device)
    const pinSwapInfo = {}
    for (const pad of pads) pinSwapInfo[`${compId}${pad.padId}`] = { pinClass: '', differentialPairClass: '' }
    const attrs = {
      'Reuse Block': '',
      'Group ID': '',
      'Channel ID': `$1I${idx + 1}`,
      'Unique ID': `gge${idx + 1}`,
      DeviceName: JSON.stringify({ name: dev.deviceName, source: '', uuid: dev.deviceUuid }),
    }
    if (opts.attrsOverride?.[part.ref]) Object.assign(attrs, opts.attrsOverride[part.ref])
    records.push({
      type: 'COMPONENT',
      id: compId,
      payload: {
        partitionId: '',
        groupId: 0,
        layerId: 1,
        x, y, angle,
        attrs,
        locked: false,
        zIndex: -1,
        specialColor: null,
        pinSwap: false,
        pinSwapInfo,
        footprintPrimitives: true,
      },
    })
    const attrBase = {
      partitionId: '', groupID: 0, parentId: compId, layerId: 3, x: null, y: null,
      keyVisible: false, valueVisible: false, fontFamily: 'default', fontSize: 45, strokeWidth: 6,
      bold: 0, italic: 0, origin: 'LEFT_BOTTOM', angle: 0, reverse: false, expansion: 0, mirror: false,
      locked: false, specialColor: null,
    }
    records.push({ type: 'ATTR', id: idGen(), payload: { ...attrBase, key: 'Footprint', value: dev.footprintUuid, zIndex: nextZ++, x: null, y: null } })
    records.push({ type: 'ATTR', id: idGen(), payload: { ...attrBase, key: 'Device', value: dev.deviceUuid, zIndex: nextZ++, x: null, y: null } })
    records.push({ type: 'ATTR', id: idGen(), payload: { ...attrBase, key: 'Designator', value: part.ref, valueVisible: true, zIndex: nextZ++, x: x - 60, y: y + 40 } })
    records.push({ type: 'ATTR', id: idGen(), payload: { ...attrBase, key: 'Value', value: part.value, valueVisible: true, zIndex: nextZ++, x: x + 60, y: y + 40 } })
    for (const pad of pads) {
      const net = part.pins[pad.padNumber] ?? ''
      records.push({
        type: 'PAD_NET',
        id: JSON.stringify(['PAD_NET', compId, pad.padNumber, pad.padId]),
        payload: { partitionId: '', padNet: net, padLen: null, propagationDelay: null, attrsMap: {} },
      })
    }
  }
  if (opts.tracks) {
    for (const t of opts.tracks) {
      records.push({
        type: 'LINE',
        id: idGen(),
        payload: {
          partitionId: '', groupId: 0, netName: t.net, layerId: t.layerId ?? 1,
          startX: t.x1, startY: t.y1, endX: t.x2, endY: t.y2, width: t.width ?? 10,
          locked: false, zIndex: -1,
        },
      })
    }
  }
  if (opts.vias) {
    for (const v of opts.vias) {
      records.push({
        type: 'VIA',
        id: idGen(),
        payload: {
          partitionId: '', groupId: 0, netName: v.net, ruleName: '',
          centerX: v.x, centerY: v.y, holeDiameter: v.hole ?? 20, viaDiameter: v.dia ?? 40,
          viaType: 'NORMAL', topSolderExpansion: null, bottomSolderExpansion: null,
          locked: false, unusedInnerLayers: [], propagationDelay: 0,
        },
      })
    }
  }
  return { records, placements, boardW, boardH }
}

function cli(args, timeout = 180000) {
  const r = spawnSync(BIN, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout })
  if (r.error) throw r.error
  return r
}

function cliJson(args, timeout) {
  const r = cli(args, timeout)
  let json
  try {
    json = JSON.parse(r.stdout)
  } catch {
    throw new Error(`lceda-pro ${args[0]} non-JSON (exit ${r.status}): ${r.stdout.slice(0, 600)} ${r.stderr.slice(0, 600)}`)
  }
  if (!json.ok) throw new Error(`lceda-pro ${args[0]} failed: ${JSON.stringify(json.error ?? json)}`)
  return json.value
}

async function withProject(projectInput, invokeCode, opts = {}) {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wish-pcb-routing-'))
  let sessionId = null
  try {
    const projDir = path.join(tmpRoot, 'Proj')
    const written = writeProject(projDir, projectInput)
    const opened = cliJson(['open', '--headless', '--path', written.eprj3Path.replace(/\\/g, '/'), '--mode', 'offline'])
    sessionId = opened.sessionId
    if (!sessionId) throw new Error('open returned no sessionId')
    const codeFile = path.join(tmpRoot, 'invoke.js')
    fs.writeFileSync(codeFile, invokeCode)
    const value = cliJson(['invoke', '--session', sessionId, '--code-file', codeFile, '--timeout', String(opts.timeout ?? 180000)])
    const after = opts.afterInvoke ? await opts.afterInvoke(projDir, written) : undefined
    if (opts.saveDir) fs.cpSync(projDir, opts.saveDir, { recursive: true })
    return { value, written, projDir, after }
  } finally {
    if (sessionId) {
      try { cliJson(['session', 'close', '--session', sessionId]) } catch { try { cli(['session', 'abort', '--session', sessionId]) } catch {} }
    }
    if (!opts.keepTmp) fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
}

function parseDocStream(text) {
  const docs = []
  let cur = null
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const sep = line.indexOf('||')
    if (sep < 0) continue
    let head, payload
    try {
      head = JSON.parse(line.slice(0, sep))
      let p = line.slice(sep + 2)
      if (p.endsWith('|')) p = p.slice(0, -1)
      payload = p === '""' || p === '' ? '' : JSON.parse(p)
    } catch (e) {
      throw new Error(`bad record line (${line.length} chars): ${line.slice(0, 160)} ... ${line.slice(-80)}`)
    }
    if (head.type === 'DOCHEAD') {
      cur = { docType: payload.docType, uuid: payload.uuid, records: [] }
      docs.push(cur)
    }
    if (!cur) continue
    cur.records.push({ type: head.type, id: head.id, ticket: head.ticket, payload })
  }
  return docs
}

function finalRecords(records) {
  const map = new Map()
  for (const rec of records) {
    const key = `${rec.type}:${rec.id ?? ''}`
    const prev = map.get(key)
    if (!prev || (rec.ticket ?? 0) >= (prev.ticket ?? 0)) map.set(key, rec)
  }
  return [...map.values()].filter(r => r.payload !== '').map(({ type, id, payload }) => ({ type, id, payload }))
}

function readPcbDoc(projDir) {
  const pcbDir = path.join(projDir, 'pcb')
  const file = path.join(pcbDir, fs.readdirSync(pcbDir).find(f => f.endsWith('.epcb2')))
  const docs = parseDocStream(fs.readFileSync(file, 'utf8'))
  const pcb = docs.find(d => d.docType === 'PCB')
  return { file, docs, pcb }
}

function minimalSheetText() {
  return fs.readFileSync(path.join(ROOT, 'fixtures', 'dochead', 'valid', 'minimal-sheet.esch2'), 'utf8')
}

function minimalPcbText(pcbUuid, board = null) {
  const recs = [
    { type: 'DOCHEAD', payload: { docType: 'PCB', uuid: pcbUuid, client: pcbUuid } },
    { type: 'META', id: 'META', payload: { board: pcbUuid, parent: '', title: 'PCB1', source: '', zIndex: null } },
    {
      type: 'CANVAS',
      id: 'CANVAS',
      payload: {
        originX: 0, originY: 0, unit: 'mm',
        gridXSize: 10, gridYSize: 10, snapXSize: 10, snapYSize: 10,
        altSnapXSize: 5, altSnapYSize: 5,
        gridType: 'GRID', multiGridType: 'GRID', multiGridRatio: 5,
        highlightValue: 0.5, layerBrightness: 'NORMAL',
      },
    },
  ]
  if (board) {
    recs.push({ type: 'BOARD', id: 'BOARD', payload: { path: [['R', 0, 0, board[0], board[1], 0, 0]] } })
  }
  return recs.map((r, i) => `${JSON.stringify({ type: r.type, ticket: i + 1, ...(r.id !== undefined ? { id: r.id } : {}) })}||${JSON.stringify(r.payload)}|\n`).join('')
}

function baseProject(pcbText, extra = {}) {
  return {
    name: 'Proj',
    boardUuid: 'b928e3404d112d89',
    schematicUuid: 'e29c1d7709c34a2e',
    sheetUuid: 'ea6d0c40a1576515',
    schematicName: 'Schematic1',
    sheetName: 'P1',
    sheetTitle: 'P1',
    schRecords: minimalSheetText(),
    pcbUuid: '31fcc6617aca97ff',
    pcbTitle: 'PCB1',
    pcbRecords: pcbText,
    ...extra,
  }
}

const COMMON_PRELUDE = `
const sleep = ms => new Promise(r => setTimeout(r, ms));
let ready = '';
for (let i = 0; i < 80; i++) {
  ready = await eda.lib_LibrariesList.getLibrariesReadyState();
  if (ready === 'ready') break;
  await sleep(250);
}
const sysLib = await eda.lib_LibrariesList.getSystemLibraryUuid();
let pcbs = [];
for (let i = 0; i < 80; i++) {
  pcbs = (await eda.dmt_Pcb.getAllPcbsInfo()) || [];
  if (pcbs.length > 0) break;
  await sleep(250);
}
if (pcbs.length === 0) throw new Error('no pcbs');
const pcbTab = await eda.dmt_EditorControl.openDocument(pcbs[0].uuid);
await eda.dmt_EditorControl.activateDocument(pcbTab);
if (!(await eda.dmt_EditorControl.waitForDocumentReady(pcbTab, 15000))) throw new Error('pcb not ready');
await sleep(800);
`

async function stageCoord() {
  const code = `
${COMMON_PRELUDE}
const dev = await eda.lib_Device.getByLcscIds('C25804', sysLib); // RES-0603 R0603
const out = { libReady: ready, sysLib, dev: { uuid: dev.uuid, name: dev.name, footprintUuid: dev.footprintUuid }, placed: [] };
const cases = [
  { x: 2000, y: 2000, rot: 0, layer: 1 },
  { x: 4000, y: 2000, rot: 90, layer: 1 },
  { x: 6000, y: 2000, rot: 180, layer: 1 },
  { x: 8000, y: 2000, rot: 270, layer: 1 },
  { x: 2000, y: 4000, rot: 0, layer: 2 },
  { x: 4000, y: 4000, rot: 90, layer: 2 },
];
for (const c of cases) {
  const comp = await eda.pcb_PrimitiveComponent.create({ libraryUuid: sysLib, uuid: dev.uuid }, c.layer, c.x, c.y, c.rot, false);
  if (!comp) { out.placed.push({ ...c, error: 'create failed' }); continue; }
  await sleep(200);
  const pins = await comp.getAllPins();
  const pinData = (pins || []).map(p => {
    const row = {};
    for (const k of Object.keys(p)) if (typeof p[k] === 'function') row[k] = '[fn]';
    for (const g of ['getState_PadNumber', 'getState_X', 'getState_Y', 'getState_Net', 'getState_Layer', 'getState_PrimitiveId', 'getState_ParentComponentPrimitiveId']) {
      if (typeof p[g] === 'function') { try { row[g] = p[g](); } catch (e) { row[g] = 'ERR:' + String(e); } }
    }
    return row;
  });
  const compState = {};
  for (const g of ['getState_PrimitiveId', 'getState_Layer', 'getState_X', 'getState_Y', 'getState_Rotation', 'getState_Designator', 'getState_Pads', 'getState_Name', 'getState_Footprint']) {
    if (typeof comp[g] === 'function') { try { compState[g] = comp[g](); } catch (e) { compState[g] = 'ERR:' + String(e); } }
  }
  out.placed.push({ ...c, compState, pins: pinData });
}
return out;
`
  const r = await withProject(baseProject(minimalPcbText('31fcc6617aca97ff', [20000, 12000])), code)
  console.log(JSON.stringify(r.value, null, 2))
}

async function stageTrack() {
  const code = `
${COMMON_PRELUDE}
const dev = await eda.lib_Device.getByLcscIds('C25804', sysLib);
const comp = await eda.pcb_PrimitiveComponent.create({ libraryUuid: sysLib, uuid: dev.uuid }, 1, 2000, 2000, 0, false);
await sleep(200);
const pins = await comp.getAllPins();
const p1 = pins.find(p => p.getState_PadNumber() === '1');
const p2 = pins.find(p => p.getState_PadNumber() === '2');
const out = { pins: pins.map(p => ({ n: p.getState_PadNumber(), x: p.getState_X(), y: p.getState_Y() })) };
const line1 = await eda.pcb_PrimitiveLine.create('N1', 1, p1.getState_X(), p1.getState_Y(), p2.getState_X(), p2.getState_Y(), 10, false);
const via1 = await eda.pcb_PrimitiveVia.create('N1', 3000, 2000, 20, 40);
const line2 = await eda.pcb_PrimitiveLine.create('N1', 2, 3000, 2000, 4000, 2000, 12, false);
const line3 = await eda.pcb_PrimitiveLine.create('', 1, 2000, 2500, 2500, 2500);
await sleep(300);
const lineState = (l) => {
  if (!l) return null;
  const r = {};
  for (const g of ['getState_PrimitiveId','getState_Net','getState_Layer','getState_StartX','getState_StartY','getState_EndX','getState_EndY','getState_LineWidth','getState_PrimitiveType']) {
    if (typeof l[g] === 'function') { try { r[g] = l[g](); } catch (e) { r[g] = 'ERR'; } }
  }
  return r;
};
const viaState = (v) => {
  if (!v) return null;
  const r = {};
  for (const g of ['getState_PrimitiveId','getState_Net','getState_X','getState_Y','getState_HoleDiameter','getState_Diameter','getState_ViaType','getState_DesignRuleBlindViaName','getState_SolderMaskExpansion','getState_PrimitiveType']) {
    if (typeof v[g] === 'function') { try { r[g] = v[g](); } catch (e) { r[g] = 'ERR'; } }
  }
  return r;
};
out.lines = [line1, line2, line3].map(lineState);
out.via = viaState(via1);
out.getAll = {
  lines: (await eda.pcb_PrimitiveLine.getAll() || []).map(lineState),
  vias: (await eda.pcb_PrimitiveVia.getAll() || []).map(viaState),
};
out.saved = await eda.pcb_Document.save();
await sleep(500);
return out;
`
  const r = await withProject(baseProject(minimalPcbText('31fcc6617aca97ff', [20000, 12000])), code, {
    afterInvoke(projDir) {
      const { docs, pcb } = readPcbDoc(projDir)
      const recs = pcb.records.filter(rec => ['LINE', 'VIA', 'COMPONENT', 'ATTR', 'PAD_NET'].includes(rec.type))
      return { docTypes: docs.map(d => d.docType), records: recs.map(rec => ({ type: rec.type, id: rec.id, payload: rec.payload })) }
    },
  })
  console.log(JSON.stringify(r.value, null, 2))
  console.log('--- SAVED FILE RECORDS ---')
  console.log(JSON.stringify(r.after, null, 2))
}

function case1Project(opts = {}) {
  const design = opts.design ?? resolveDesign('case1', case1(), CASE1_TEMPLATES)
  const schRecords = emitSchematic(design, { title: opts.name ?? 'case1', schematicUuid: 'e29c1d7709c34a2e', sheetUuid: 'ea6d0c40a1576515' })
  const pcb = emitCase1Pcb(design, opts)
  return {
    design,
    pcb,
    project: {
      name: 'Proj',
      boardUuid: 'b928e3404d112d89',
      schematicUuid: 'e29c1d7709c34a2e',
      sheetUuid: 'ea6d0c40a1576515',
      schematicName: 'Schematic1',
      sheetName: 'P1',
      sheetTitle: 'P1',
      schRecords,
      pcbUuid: '31fcc6617aca97ff',
      pcbTitle: 'PCB1',
      pcbRecords: serializeRecords(pcb.records),
    },
  }
}

const DRC_STAGE_CODE = `
${COMMON_PRELUDE}
const out = {};
const comps = (await eda.pcb_PrimitiveComponent.getAll()) || [];
out.comps = comps.map(c => {
  const r = {};
  for (const g of ['getState_PrimitiveId','getState_Designator','getState_X','getState_Y','getState_Rotation','getState_Layer']) {
    try { r[g] = c[g](); } catch (e) { r[g] = 'ERR'; }
  }
  return r;
});
const lines = (await eda.pcb_PrimitiveLine.getAll()) || [];
const vias = (await eda.pcb_PrimitiveVia.getAll()) || [];
out.lineCount = lines.length;
out.viaCount = vias.length;
try { out.ruleConfig = await eda.pcb_Drc.getCurrentRuleConfiguration(); } catch (e) { out.ruleConfigError = String(e); }
try { out.drc = await eda.pcb_Drc.checkDetailed(); } catch (e) { out.drcError = String(e && e.stack ? e.stack : e); }
try { out.ratlines = await eda.pcb_Document.getRatlines(); } catch (e) { out.ratlinesError = String(e); }
return out;
`

async function stageDrc() {
  const { project, pcb } = case1Project({
    placement: {
      J1: { x: 600, y: 500 }, R1: { x: 1500, y: 400 }, R2: { x: 1500, y: 700 },
      U1: { x: 2700, y: 500 }, R3: { x: 3700, y: 400 }, C1: { x: 3700, y: 700 }, C2: { x: 4300, y: 450 },
      J2: { x: 600, y: 2600 }, U2: { x: 2400, y: 2600 }, R4: { x: 1500, y: 2400 }, R5: { x: 1500, y: 2900 },
      C3: { x: 3400, y: 2200 }, C4: { x: 3400, y: 2700 }, C5: { x: 4000, y: 2450 }, R6: { x: 4700, y: 2450 },
      D1: { x: 5000, y: 1400 },
    },
  })
  const r = await withProject(project, DRC_STAGE_CODE)
  console.log(JSON.stringify(r.value, null, 2))
}

const NETDIFF_CODE = `
const sleep = ms => new Promise(r => setTimeout(r, ms));
const out = {};
let pages = [];
for (let i = 0; i < 80; i++) { pages = (await eda.dmt_Schematic.getAllSchematicPagesInfo()) || []; if (pages.length) break; await sleep(250); }
const schTab = await eda.dmt_EditorControl.openDocument(pages[0].uuid);
await eda.dmt_EditorControl.activateDocument(schTab);
await eda.dmt_EditorControl.waitForDocumentReady(schTab, 15000);
await sleep(500);
out.consistent = await eda.sch_Document.waitForAllDocsConsistent(5000);
const schNlRaw = await eda.sch_Netlist.getNetlist('JLCEDA');
out.schNetlist = typeof schNlRaw === 'string' ? JSON.parse(schNlRaw) : schNlRaw;
let pcbs = [];
for (let i = 0; i < 80; i++) { pcbs = (await eda.dmt_Pcb.getAllPcbsInfo()) || []; if (pcbs.length) break; await sleep(250); }
const pcbTab = await eda.dmt_EditorControl.openDocument(pcbs[0].uuid);
await eda.dmt_EditorControl.activateDocument(pcbTab);
await eda.dmt_EditorControl.waitForDocumentReady(pcbTab, 15000);
await sleep(800);
const pcbNlRaw = await eda.pcb_Net.getNetlist('JLCEDA');
out.pcbNetlist = typeof pcbNlRaw === 'string' ? JSON.parse(pcbNlRaw) : pcbNlRaw;
try { out.comp = await eda.sys_Tool.netlistComparison(pages[0].uuid, pcbs[0].uuid); } catch (e) { out.compError = String(e && e.stack ? e.stack : e); }
try { out.comp2 = await eda.sys_Tool.netlistComparison(pcbs[0].uuid, pages[0].uuid); } catch (e) { out.comp2Error = String(e && e.stack ? e.stack : e); }
out.pcbDrc = await eda.pcb_Drc.checkDetailed();
return out;
`

async function stageNetdiff() {
  const { project } = case1Project({
    placement: {
      J1: { x: 600, y: 500 }, R1: { x: 1500, y: 400 }, R2: { x: 1500, y: 700 },
      U1: { x: 2700, y: 500 }, R3: { x: 3700, y: 400 }, C1: { x: 3700, y: 700 }, C2: { x: 4300, y: 450 },
      J2: { x: 600, y: 2600 }, U2: { x: 2400, y: 2600 }, R4: { x: 1500, y: 2400 }, R5: { x: 1500, y: 2900 },
      C3: { x: 3400, y: 2200 }, C4: { x: 3400, y: 2700 }, C5: { x: 4000, y: 2450 }, R6: { x: 4700, y: 2450 },
      D1: { x: 5000, y: 1400 },
    },
  })
  const r = await withProject(project, NETDIFF_CODE)
  const v = r.value
  console.log('consistent', JSON.stringify(v.consistent))
  console.log('comp', JSON.stringify(v.comp))
  console.log('comp2', JSON.stringify(v.comp2))
  console.log('compError', v.compError)
  const sch = v.schNetlist || {}
  const pcb = v.pcbNetlist || {}
  const byDes = (o) => {
    const m = new Map()
    for (const [k, c] of Object.entries(o.components || {})) m.set(c?.props?.Designator ?? k, c)
    return m
  }
  const sm = byDes(sch)
  const pm = byDes(pcb)
  const ders = [...new Set([...sm.keys(), ...pm.keys()])].sort()
  const diffs = []
  for (const d of ders) {
    const s = sm.get(d)
    const p = pm.get(d)
    if (!s || !p) { diffs.push({ d, missing: !s ? 'sch' : 'pcb' }); continue }
    const sp = s.props || {}
    const pp = p.props || {}
    for (const k of ['Device', 'Footprint', 'Value', 'Name']) {
      if (String(sp[k] ?? '') !== String(pp[k] ?? '')) diffs.push({ d, prop: k, sch: sp[k], pcb: pp[k] })
    }
    const sn = s.pinInfoMap || {}
    const pn = p.pinInfoMap || {}
    for (const pin of new Set([...Object.keys(sn), ...Object.keys(pn)])) {
      const a = sn[pin]?.net ?? '<missing>'
      const b = pn[pin]?.net ?? '<missing>'
      if (a !== b) diffs.push({ d, pin, sch: a, pcb: b })
    }
  }
  console.log('DIFFS', JSON.stringify(diffs, null, 1))
  console.log('sch keys', Object.keys(sch), 'components', Object.keys(sch.components || {}).length)
  console.log('pcb keys', Object.keys(pcb), 'components', Object.keys(pcb.components || {}).length)
  console.log('drc types', JSON.stringify((v.pcbDrc?.violations || []).reduce((a, x) => { const k = x.ruleName + '/' + x.errorType; a[k] = (a[k] || 0) + 1; return a }, {})))
}

const IMPORT_CODE = `
${COMMON_PRELUDE}
const out = {};
out.before = (await eda.pcb_Drc.checkDetailed()).totalCount;
let pages = [];
for (let i = 0; i < 80; i++) { pages = (await eda.dmt_Schematic.getAllSchematicPagesInfo()) || []; if (pages.length) break; await sleep(250); }
const schTab = await eda.dmt_EditorControl.openDocument(pages[0].uuid);
await eda.dmt_EditorControl.activateDocument(schTab);
await eda.dmt_EditorControl.waitForDocumentReady(schTab, 15000);
await eda.sch_Document.waitForAllDocsConsistent(5000);
await eda.dmt_EditorControl.openDocument(pcbTab);
await eda.dmt_EditorControl.activateDocument(pcbTab);
await eda.dmt_EditorControl.waitForDocumentReady(pcbTab, 5000);
await sleep(500);
try {
  out.imported = await eda.pcb_Document.importChanges(undefined, true);
} catch (e) { out.importError = String(e && e.stack ? e.stack : e); }
await sleep(1500);
out.after = await eda.pcb_Drc.checkDetailed();
out.saved = await eda.pcb_Document.save();
await sleep(500);
return out;
`

async function stageImport() {
  const { project, pcb } = case1Project({
    placement: {
      J1: { x: 600, y: 500 }, R1: { x: 1500, y: 400 }, R2: { x: 1500, y: 700 },
      U1: { x: 2700, y: 500 }, R3: { x: 3700, y: 400 }, C1: { x: 3700, y: 700 }, C2: { x: 4300, y: 450 },
      J2: { x: 600, y: 2600 }, U2: { x: 2400, y: 2600 }, R4: { x: 1500, y: 2400 }, R5: { x: 1500, y: 2900 },
      C3: { x: 3400, y: 2200 }, C4: { x: 3400, y: 2700 }, C5: { x: 4000, y: 2450 }, R6: { x: 4700, y: 2450 },
      D1: { x: 5000, y: 1400 },
    },
  })
  const r = await withProject(project, IMPORT_CODE, {
    async afterInvoke(projDir) {
      await new Promise(resolve => setTimeout(resolve, 500))
      const { pcb: savedPcb } = readPcbDoc(projDir)
      const final = finalRecords(savedPcb.records)
      const types = {}
      for (const rec of final) types[rec.type] = (types[rec.type] || 0) + 1
      const comps = final.filter(rec => rec.type === 'COMPONENT').slice(0, 2)
      const j1 = comps[0]
      const attrs = final.filter(rec => rec.type === 'ATTR' && rec.payload?.parentId === j1?.id)
      const padNets = final.filter(rec => rec.type === 'PAD_NET' && String(rec.id).includes(j1?.id)).slice(0, 6)
      const nets = final.filter(rec => rec.type === 'NET')
      const prims = final.filter(rec => rec.type === 'PRIMITIVE').slice(0, 2)
      return { types, comps, attrs, padNets, nets, prims }
    },
  })
  const v = r.value
  console.log('before', v.before, 'imported', v.imported, 'importError', v.importError)
  const by = {}
  for (const x of v.after?.violations || []) { const k = x.ruleName + '/' + x.errorType; by[k] = (by[k] || 0) + 1 }
  console.log('after drc', v.after?.state, v.after?.totalCount, JSON.stringify(by))
  console.log('saved', v.saved)
  console.log(JSON.stringify(r.after, null, 1).slice(0, 4500))
}

const MINI_DRC_CODE = `
${COMMON_PRELUDE}
const lines = (await eda.pcb_PrimitiveLine.getAll()) || [];
const vias = (await eda.pcb_PrimitiveVia.getAll()) || [];
const drc = await eda.pcb_Drc.checkDetailed();
return {
  lineCount: lines.length,
  viaCount: vias.length,
  lines: lines.map(l => ({ net: l.getState_Net(), layer: l.getState_Layer(), x1: l.getState_StartX(), y1: l.getState_StartY(), x2: l.getState_EndX(), y2: l.getState_EndY(), w: l.getState_LineWidth() })),
  vias: vias.map(v => ({ net: v.getState_Net(), x: v.getState_X(), y: v.getState_Y(), hole: v.getState_HoleDiameter(), dia: v.getState_Diameter() })),
  drcState: drc.state,
  drcTotal: drc.totalCount,
  drc: (drc.violations || []).map(x => ({ ruleName: x.ruleName, errorType: x.errorType, layerIds: x.layerIds, position: x.position, obj1Type: x.obj1Type, explanation: x.explanation, obj1: x.obj1, obj2: x.obj2 })),
};
`

function summarizeDrc(v) {
  const by = {}
  for (const x of v.drc || []) { const k = `${x.ruleName}/${x.errorType}`; by[k] = (by[k] || 0) + 1 }
  return { lineCount: v.lineCount, viaCount: v.viaCount, drcState: v.drcState, drcTotal: v.drcTotal, by }
}

async function stageMini() {
  const design = resolveDesign('mini', [{ id: 'chg1', type: 'tp4056-charger' }], CASE1_TEMPLATES)
  const placement = { U1: { x: 2000, y: 2000 }, R1: { x: 3500, y: 1500 }, C1: { x: 3500, y: 2500 }, C2: { x: 5000, y: 2000 } }
  const variants = {
    base: {},
    'prog-center': { tracks: [{ net: 'chg1_PROG', x1: 1975, y1: 1885.5, x2: 3470.34, y2: 1500 }] },
    'prog-offpad': { tracks: [{ net: 'chg1_PROG', x1: 1975, y1: 1885.5, x2: 3440, y2: 1500 }] },
    'prog-touch': { tracks: [{ net: 'chg1_PROG', x1: 1975, y1: 1885.5, x2: 3455, y2: 1500 }] },
    'prog-via-bottom': {
      tracks: [
        { net: 'chg1_PROG', layerId: 1, x1: 1975, y1: 1885.5, x2: 1975, y2: 1600 },
        { net: 'chg1_PROG', layerId: 2, x1: 1975, y1: 1600, x2: 3470.34, y2: 1600 },
        { net: 'chg1_PROG', layerId: 1, x1: 3470.34, y1: 1600, x2: 3470.34, y2: 1500 },
      ],
      vias: [{ net: 'chg1_PROG', x: 1975, y: 1600 }, { net: 'chg1_PROG', x: 3470.34, y: 1600 }],
    },
    limits: {
      tracks: [
        { net: '', x1: 1500, y1: 3000, x2: 2000, y2: 3000, width: 5 },
        { net: '', x1: 1500, y1: 3060, x2: 2000, y2: 3060, width: 4.9 },
        { net: 'VBUS', x1: 2000, y1: 3200, x2: 2600, y2: 3200, width: 10 },
        { net: 'GND', x1: 2000, y1: 3216, x2: 2600, y2: 3216, width: 10 },
        { net: 'VBUS', x1: 2000, y1: 3300, x2: 2600, y2: 3300, width: 10 },
        { net: 'GND', x1: 2000, y1: 3315.8, x2: 2600, y2: 3315.8, width: 10 },
        { net: 'VBUS', layerId: 1, x1: 3000, y1: 3500, x2: 3600, y2: 3500, width: 10 },
        { net: 'GND', layerId: 1, x1: 3300, y1: 3400, x2: 3300, y2: 3600, width: 10 },
        { net: 'VBUS', layerId: 1, x1: 3800, y1: 3700, x2: 4400, y2: 3700, width: 10 },
        { net: 'GND', layerId: 2, x1: 4100, y1: 3640, x2: 4100, y2: 3780, width: 10 },
      ],
      vias: [
        { net: '', x: 2200, y: 3000, hole: 12, dia: 24 },
        { net: '', x: 2300, y: 3000, hole: 11.8, dia: 24 },
        { net: '', x: 2400, y: 3000, hole: 12, dia: 19.6 },
        { net: '', x: 2500, y: 3000, hole: 12, dia: 19.7 },
        { net: '', x: 2600, y: 3000, hole: 11.9, dia: 24 },
      ],
    },
    limits2: {
      vias: [
        { net: '', x: 2200, y: 3000, hole: 11.0, dia: 24 },
        { net: '', x: 2300, y: 3000, hole: 11.5, dia: 24 },
        { net: '', x: 2400, y: 3000, hole: 11.7, dia: 24 },
        { net: '', x: 2500, y: 3000, hole: 11.75, dia: 24 },
        { net: '', x: 2600, y: 3000, hole: 12, dia: 19.0 },
      ],
    },
    rules: {
      tracks: [
        { net: '', x1: 2000, y1: 3000, x2: 2600, y2: 3000, width: 2 },
        { net: '', x1: 2000, y1: 3100, x2: 2600, y2: 3100, width: 4 },
        { net: 'VBUS', x1: 3000, y1: 3200, x2: 3600, y2: 3200, width: 10 },
        { net: 'GND', x1: 3000, y1: 3213, x2: 3600, y2: 3213, width: 10 },
        { net: 'VBAT', x1: 3000, y1: 3340, x2: 3600, y2: 3340, width: 10 },
        { net: 'VBAT', x1: 3000, y1: 3353, x2: 3600, y2: 3353, width: 10 },
      ],
      vias: [{ net: '', x: 2800, y: 3000, hole: 5, dia: 10 }],
    },
  }
  const only = process.argv[3]
  const out = {}
  for (const [name, opt] of Object.entries(variants)) {
    if (only && only !== name) continue
    const { project } = case1Project({ name: 'mini', design, placement, ...opt })
    const r = await withProject(project, MINI_DRC_CODE)
    out[name] = { summary: summarizeDrc(r.value), lines: r.value.lines, vias: r.value.vias, drc: r.value.drc }
  }
  console.log(JSON.stringify(out, null, 1))
}

const CASE1_PLACEMENT = {
  J1: { x: 600, y: 500 }, R1: { x: 1500, y: 400 }, R2: { x: 1500, y: 700 },
  U1: { x: 2700, y: 500 }, R3: { x: 3700, y: 400 }, C1: { x: 3700, y: 700 }, C2: { x: 4300, y: 450 },
  J2: { x: 600, y: 2600 }, U2: { x: 2400, y: 2600 }, R4: { x: 1500, y: 2400 }, R5: { x: 1500, y: 2900 },
  C3: { x: 3400, y: 2200 }, C4: { x: 3400, y: 2700 }, C5: { x: 4000, y: 2450 }, R6: { x: 4700, y: 2450 },
  D1: { x: 5000, y: 1400 },
}

function routePcbGrid(design, placement, boardW, boardH, G = 10) {
  const cols = Math.floor(boardW / G) + 1
  const rows = Math.floor(boardH / G) + 1
  const n = cols * rows
  const netNames = Object.keys(design.nets)
  const netId = new Map(netNames.map((name, i) => [name, i]))
  const UNCONNECTED = 30
  const cellB1 = new Uint32Array(n)
  const cellB2 = new Uint32Array(n)
  const viaB = new Uint32Array(n)
  const viaNoPad = new Uint8Array(n)
  const padList = []

  for (const part of design.parts) {
    const pos = placement[part.ref]
    if (!pos) throw new Error(`no placement for ${part.ref}`)
    const fp = LIB_DOCS.devices[part.device].docs.footprint.records
    for (const rec of fp) {
      if (rec.type !== 'PAD') continue
      const pad = rec.payload
      const num = String(pad.num)
      const net = part.pins[num] ?? ''
      const cx = pos.x + pad.centerX
      const cy = pos.y + pad.centerY
      const hw = pad.defaultPad.width / 2
      const hh = pad.defaultPad.height / 2
      const bit = net ? 1 << netId.get(net) : 1 << UNCONNECTED
      const layers = pad.layerId === 12 ? [1, 2] : [pad.layerId]
      padList.push({ ref: part.ref, num, net, cx, cy, hw, hh, bit, layers })
    }
  }

  const clampCell = (x, y) => {
    const gx = Math.min(cols - 1, Math.max(0, Math.round(x / G)))
    const gy = Math.min(rows - 1, Math.max(0, Math.round(y / G)))
    return gy * cols + gx
  }

  const markRect = (cx, cy, hw, hh, margin, fn) => {
    const x0 = Math.max(0, Math.floor((cx - hw - margin) / G))
    const x1 = Math.min(cols - 1, Math.ceil((cx + hw + margin) / G))
    const y0 = Math.max(0, Math.floor((cy - hh - margin) / G))
    const y1 = Math.min(rows - 1, Math.ceil((cy + hh + margin) / G))
    for (let gy = y0; gy <= y1; gy++) {
      const y = gy * G
      for (let gx = x0; gx <= x1; gx++) {
        const x = gx * G
        const dx = Math.max(0, Math.abs(x - cx) - hw)
        const dy = Math.max(0, Math.abs(y - cy) - hh)
        if (dx * dx + dy * dy < margin * margin) fn(gy * cols + gx)
      }
    }
  }

  const VIA_RADIUS = 12 // 24 mil dia via (default rule 24/12)
  const TRACK_MARGIN = 12.5 // 5 half-width + 6 clearance + 1.5 safety
  const VIA_PAD_MARGIN = VIA_RADIUS + 6 + 0.5
  // copper fills/polys inside footprints (e.g. USB-C locating circles) block other nets too
  for (const part of design.parts) {
    const pos = placement[part.ref]
    const fp = LIB_DOCS.devices[part.device].docs.footprint.records
    for (const rec of fp) {
      if ((rec.type !== 'FILL' && rec.type !== 'POLY') || ![1, 2, 12].includes(rec.payload.layerId)) continue
      const layers = rec.payload.layerId === 12 ? [1, 2] : [rec.payload.layerId]
      for (const seg of rec.payload.path || []) {
        if (seg[0] !== 'CIRCLE') throw new Error(`unsupported copper ${rec.type} shape: ${seg[0]}`)
        const cx = pos.x + seg[1], cy = pos.y + seg[2], r = seg[3]
        const markCircle = (arr, margin) => {
          const lim = r + margin
          const x0 = Math.max(0, Math.floor((cx - lim) / G)), x1 = Math.min(cols - 1, Math.ceil((cx + lim) / G))
          const y0 = Math.max(0, Math.floor((cy - lim) / G)), y1 = Math.min(rows - 1, Math.ceil((cy + lim) / G))
          for (let gy = y0; gy <= y1; gy++) for (let gx = x0; gx <= x1; gx++) {
            const dx = gx * G - cx, dy = gy * G - cy
            if (dx * dx + dy * dy < lim * lim) arr[gy * cols + gx] |= 1 << UNCONNECTED
          }
        }
        for (const l of layers) markCircle(l === 1 ? cellB1 : cellB2, TRACK_MARGIN)
        markCircle(viaB, VIA_PAD_MARGIN)
      }
    }
  }
  for (const p of padList) {
    for (const l of p.layers) {
      const arr = l === 1 ? cellB1 : cellB2
      markRect(p.cx, p.cy, p.hw, p.hh, TRACK_MARGIN, c => { arr[c] |= p.bit })
    }
    markRect(p.cx, p.cy, p.hw, p.hh, VIA_PAD_MARGIN, c => { viaB[c] |= p.bit })
    markRect(p.cx, p.cy, p.hw, p.hh, 2, c => { viaNoPad[c] = 1 })
  }

  const HALO_TRACK = [] // offsets with 10*hypot < 16.5
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) HALO_TRACK.push([dx, dy])
  const mkHalo = r => {
    const out = []
    const lim = Math.floor(r / G)
    for (let dy = -lim; dy <= lim; dy++) for (let dx = -lim; dx <= lim; dx++) {
      if ((dx * G) ** 2 + (dy * G) ** 2 < r * r) out.push([dx, dy])
    }
    return out
  }
  const HALO_VIA_TRACK = mkHalo(VIA_RADIUS + 5 + 6 + 0.5)
  const HALO_VIA_VIA = mkHalo(VIA_RADIUS * 2 + 6 + 0.5)

  const markTrack = (layer, cell, bit) => {
    const arr = layer === 1 ? cellB1 : cellB2
    const gx0 = cell % cols, gy0 = Math.floor(cell / cols)
    for (const [dx, dy] of HALO_TRACK) {
      const x = gx0 + dx, y = gy0 + dy
      if (x < 0 || y < 0 || x >= cols || y >= rows) continue
      arr[y * cols + x] |= bit
    }
    for (const [dx, dy] of HALO_VIA_TRACK) {
      const x = gx0 + dx, y = gy0 + dy
      if (x < 0 || y < 0 || x >= cols || y >= rows) continue
      viaB[y * cols + x] |= bit
    }
  }
  const markVia = (cell, bit) => {
    const gx0 = cell % cols, gy0 = Math.floor(cell / cols)
    for (const arr of [cellB1, cellB2]) {
      for (const [dx, dy] of HALO_VIA_TRACK) {
        const x = gx0 + dx, y = gy0 + dy
        if (x < 0 || y < 0 || x >= cols || y >= rows) continue
        arr[y * cols + x] |= bit
      }
    }
    for (const [dx, dy] of HALO_VIA_VIA) {
      const x = gx0 + dx, y = gy0 + dy
      if (x < 0 || y < 0 || x >= cols || y >= rows) continue
      viaB[y * cols + x] |= bit
    }
  }

  const tracks = []
  const vias = []
  const failures = []
  const parent = new Int32Array(2 * n)
  const dist = new Int32Array(2 * n)
  const INF = 0x3fffffff
  const VIA_COST = 8

  const routeNet = (net) => {
    const bit = 1 << netId.get(net)
    const pads = padList.filter(p => p.net === net).map(p => ({ ...p, cell: clampCell(p.cx, p.cy) }))
    if (pads.length < 2) return
    const tree = new Set()
    tree.add(pads[0].cell) // layer 1 state = 0*n + cell
    const edges = new Set()
    for (let pi = 1; pi < pads.length; pi++) {
      const targetCell = pads[pi].cell
      if (tree.has(targetCell)) continue
      parent.fill(-1)
      dist.fill(INF)
      const heapS = []
      const heapC = []
      const push = (cost, state) => {
        let i = heapS.length
        heapS.push(state); heapC.push(cost)
        while (i > 0) {
          const p = (i - 1) >> 1
          if (heapC[p] <= heapC[i]) break
          const ts = heapS[p], tc = heapC[p]
          heapS[p] = heapS[i]; heapC[p] = heapC[i]
          heapS[i] = ts; heapC[i] = tc
          i = p
        }
      }
      const pop = () => {
        const s = heapS[0], c = heapC[0]
        const last = heapS.length - 1
        if (last > 0) { heapS[0] = heapS[last]; heapC[0] = heapC[last] }
        heapS.pop(); heapC.pop()
        const len = heapS.length
        if (len > 1) {
          let i = 0
          for (;;) {
            let l = i * 2 + 1, r = l + 1, m = i
            if (l < len && heapC[l] < heapC[m]) m = l
            if (r < len && heapC[r] < heapC[m]) m = r
            if (m === i) break
            const ts = heapS[m], tc = heapC[m]
            heapS[m] = heapS[i]; heapC[m] = heapC[i]
            heapS[i] = ts; heapC[i] = tc
            i = m
          }
        }
        return [s, c]
      }
      const start = targetCell
      dist[start] = 0
      push(0, start)
      let found = -1
      while (heapS.length > 0) {
        const [s, c] = pop()
        if (c !== dist[s]) continue
        const layer = s >= n ? 2 : 1
        const cell = s % n
        if (tree.has(s)) { found = s; break }
        // 4-neighbour moves
        const gx = cell % cols, gy = Math.floor(cell / cols)
        const nb = []
        if (gx > 0) nb.push([cell - 1, 1])
        if (gx < cols - 1) nb.push([cell + 1, 1])
        if (gy > 0) nb.push([cell - cols, 0])
        if (gy < rows - 1) nb.push([cell + cols, 0])
        const block = layer === 1 ? cellB1 : cellB2
        for (const [nc, horizontal] of nb) {
          if ((block[nc] & ~bit) !== 0) continue
          const ns = (layer === 2 ? n : 0) + nc
          // prefer vertical on top, horizontal on bottom -> fewer top-layer crossings
          const step = layer === 1 ? (horizontal ? 3 : 1) : (horizontal ? 1 : 3)
          if (c + step < dist[ns]) {
            dist[ns] = c + step
            parent[ns] = s
            push(c + step, ns)
          }
        }
        if ((viaB[cell] & ~bit) === 0 && !viaNoPad[cell]) {
          const ns = (layer === 1 ? n : 0) + cell
          if (c + VIA_COST < dist[ns]) {
            dist[ns] = c + VIA_COST
            parent[ns] = s
            push(c + VIA_COST, ns)
          }
        }
      }
      if (found < 0) {
        const gx = targetCell % cols, gy = Math.floor(targetCell / cols)
        const decode = m => {
          const names = []
          for (let b = 0; b < 31; b++) if (m & (1 << b)) names.push(b === UNCONNECTED ? 'UNCONNECTED' : netNames[b])
          return names.join('+')
        }
        const probes = []
        for (let k = 1; k <= 30; k++) {
          const c = (gy + k) * cols + gx
          if (gy + k >= rows) break
          const m = cellB1[c] & ~bit
          if (m) { probes.push(`up${k * G} L1[${decode(m)}]`); break }
        }
        for (let k = 1; k <= 30; k++) {
          const c = (gy + k) * cols + (gx + 1)
          if (gy + k >= rows || gx + 1 >= cols) break
          const m = cellB1[c] & ~bit
          if (m) { probes.push(`upRight${k * G} L1[${decode(m)}]`); break }
        }
        failures.push(`${net}: cannot reach ${pads[pi].ref}.${pads[pi].num} @${gx * G},${gy * G}: ${probes.join(' | ')}`)
        continue
      }
      // reconstruct with early-exit tree connection
      let cur = found
      while (cur >= 0) {
        const prev = parent[cur]
        if (prev === -1) { tree.add(cur); break }
        const curLayer = cur >= n ? 2 : 1
        const prevLayer = prev >= n ? 2 : 1
        const curCell = cur % n, prevCell = prev % n
        if (curLayer === prevLayer) {
          edges.add(`${curLayer}:${Math.min(curCell, prevCell)}-${Math.max(curCell, prevCell)}`)
          tree.add(cur)
        } else {
          vias.push({ net, cell: curCell })
          markVia(curCell, bit)
          tree.add(cur); tree.add(prev)
        }
        tree.add(cur)
        cur = prev
      }
      for (const s of tree) {
        const l = s >= n ? 2 : 1
        markTrack(l, s % n, bit)
      }
    }
    // merge collinear unit edges into LINE segments
    const byNet = []
    for (const e of edges) {
      byNet.push(e)
    }
    groupSegments(net, byNet, tracks)
  }

  const groupSegments = (net, edges, outTracks) => {
    const horiz = new Map() // y -> sorted x pairs
    const vert = new Map() // x -> sorted y pairs
    for (const e of edges) {
      const [layer, cells] = e.split(':')
      const [a, b] = cells.split('-').map(Number)
      const ax = a % cols, ay = Math.floor(a / cols)
      const bx = b % cols, by = Math.floor(b / cols)
      const key = `${layer}`
      if (ay === by) {
        const m = horiz.get(key + ':' + ay) ?? []
        m.push([Math.min(ax, bx), Math.max(ax, bx)])
        horiz.set(key + ':' + ay, m)
      } else {
        const m = vert.get(key + ':' + ax) ?? []
        m.push([Math.min(ay, by), Math.max(ay, by)])
        vert.set(key + ':' + ax, m)
      }
    }
    const emitRuns = (map, horizontal) => {
      for (const [key, segs] of map) {
        const [layerStr, coordStr] = key.split(':')
        const layer = Number(layerStr)
        const coord = Number(coordStr)
        segs.sort((p, q) => p[0] - q[0])
        let runStart = null, runEnd = null
        const flush = () => {
          if (runStart === null) return
          if (horizontal) {
            outTracks.push({ net, layerId: layer, x1: runStart * G, y1: coord * G, x2: runEnd * G, y2: coord * G, width: 10 })
          } else {
            outTracks.push({ net, layerId: layer, x1: coord * G, y1: runStart * G, x2: coord * G, y2: runEnd * G, width: 10 })
          }
          runStart = null; runEnd = null
        }
        for (const [s, t] of segs) {
          if (runStart === null) { runStart = s; runEnd = t }
          else if (s <= runEnd) runEnd = Math.max(runEnd, t)
          else { flush(); runStart = s; runEnd = t }
        }
        flush()
      }
    }
    emitRuns(horiz, true)
    emitRuns(vert, false)
  }

  const netOrder = [...netNames].sort((a, b) => design.nets[a].length - design.nets[b].length)
  for (const net of netOrder) routeNet(net)
  // dedupe vias by cell+net
  const viaSeen = new Set()
  const finalVias = []
  for (const v of vias) {
    const k = `${v.net}:${v.cell}`
    if (viaSeen.has(k)) continue
    viaSeen.add(k)
    const gx = v.cell % cols, gy = Math.floor(v.cell / cols)
    finalVias.push({ net: v.net, x: gx * G, y: gy * G, hole: 12, dia: 24 })
  }
  return { tracks, vias: finalVias, failures }
}

async function stageRoute() {
  const design = resolveDesign('case1', case1(), CASE1_TEMPLATES)
  const routed = routePcbGrid(design, CASE1_PLACEMENT, 6000, 4000)
  console.log('router:', JSON.stringify({ tracks: routed.tracks.length, vias: routed.vias.length, failures: routed.failures }))
  const { project } = case1Project({ placement: CASE1_PLACEMENT, tracks: routed.tracks, vias: routed.vias })
  const r = await withProject(project, MINI_DRC_CODE, {/* */
  })
  const v = r.value
  const by = {}
  for (const x of v.drc || []) { const k = `${x.ruleName}/${x.errorType}`; by[k] = (by[k] || 0) + 1 }
  console.log('drc:', JSON.stringify({ state: v.drcState, total: v.drcTotal, by, lineCount: v.lineCount, viaCount: v.viaCount }))
  if (v.drcTotal) {
    console.log('violations sample:', JSON.stringify((v.drc || []).slice(0, 15), null, 1))
  }
  if (process.env.WISH_ROUTE_OUT) fs.writeFileSync(process.env.WISH_ROUTE_OUT, JSON.stringify(routed, null, 1))
}

async function main() {
  if (STAGE === 'coord') await stageCoord()
  else if (STAGE === 'track') await stageTrack()
  else if (STAGE === 'drc') await stageDrc()
  else if (STAGE === 'netdiff') await stageNetdiff()
  else if (STAGE === 'import') await stageImport()
  else if (STAGE === 'mini') await stageMini()
  else if (STAGE === 'route') await stageRoute()
  else throw new Error(`unknown stage: ${STAGE}`)
}

main().catch(err => { console.error(err); process.exitCode = 1 })

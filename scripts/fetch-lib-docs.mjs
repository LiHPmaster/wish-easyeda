#!/usr/bin/env node
// Fetch SYMBOL / DEVICE / FOOTPRINT docs for case-1 devices from the local lceda-pro system library.
// Uses lceda-pro headless offline mode in a throwaway copy of fixtures/project-lib/project-minimal.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const FIXTURE = path.join(ROOT, 'fixtures', 'project-lib', 'project-minimal')
const OUT_FILE = path.join(ROOT, 'packages', 'eda-engine', 'src', 'lib', 'lib-docs.json')

const DEVICES = [
  { logicalKey: 'USB-C-16P', lcsc: 'C165948' },
  { logicalKey: 'RES-0603', lcsc: 'C25804' },
  { logicalKey: 'CAP-0805', lcsc: 'C15850' },
  { logicalKey: 'CAP-0603', lcsc: 'C14663' },
  { logicalKey: 'TP4056', lcsc: 'C16581' },
  { logicalKey: 'JST-PH-2P', lcsc: 'C295747' },
  { logicalKey: 'TLC555', lcsc: 'C6987' },
  { logicalKey: 'LED-0805', lcsc: 'C2297' },
]

const DOC_TYPES = ['SYMBOL', 'DEVICE', 'FOOTPRINT']
const HEX16 = /^[0-9a-f]{16}$/

function cli(args) {
  const r = spawnSync('lceda-pro', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (r.error) throw r.error
  return r
}

function cliJson(args) {
  const r = cli(args)
  let json
  try {
    json = JSON.parse(r.stdout)
  } catch {
    throw new Error(`lceda-pro ${args[0]} returned non-JSON (exit ${r.status}): ${r.stdout.slice(0, 500)} ${r.stderr.slice(0, 500)}`)
  }
  if (!json.ok) throw new Error(`lceda-pro ${args[0]} failed: ${JSON.stringify(json.error ?? json)}`)
  return json.value
}

function lcedaVersion() {
  const r = spawnSync('lceda-pro', ['--help'], { encoding: 'utf8' })
  const m = `${r.stdout}\n${r.stderr}`.match(/JLCEDA Pro\s+([0-9A-Za-z._-]+)/)
  if (!m) throw new Error('cannot parse lceda-pro version from --help')
  return m[1]
}

function findFiles(dir, ext) {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...findFiles(full, ext))
    else if (entry.name.endsWith(ext)) out.push(full)
  }
  return out
}

function parseDocStream(text) {
  const docs = []
  let cur = null
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const sep = line.indexOf('||')
    if (sep < 0) throw new Error(`malformed record line: ${line.slice(0, 80)}`)
    const head = JSON.parse(line.slice(0, sep))
    let payloadText = line.slice(sep + 2)
    if (payloadText.endsWith('|')) payloadText = payloadText.slice(0, -1)
    const payload = payloadText === '""' ? '' : JSON.parse(payloadText)
    if (head.type === 'DOCHEAD') {
      if (!payload || typeof payload !== 'object' || !payload.uuid || !payload.docType) {
        throw new Error(`malformed DOCHEAD: ${line.slice(0, 120)}`)
      }
      cur = { docType: payload.docType, uuid: payload.uuid, records: [] }
      docs.push(cur)
    }
    if (!cur) throw new Error(`record before DOCHEAD: ${line.slice(0, 80)}`)
    const rec = { type: head.type }
    if (head.id !== undefined) rec.id = head.id
    rec.payload = payload
    cur.records.push(rec)
  }
  return docs
}

function docUuid(logicalKey, docType) {
  return createHash('sha256').update(`wish-easyeda:lib-docs:${logicalKey}:${docType}`).digest('hex').slice(0, 16)
}

function metaOf(doc) {
  const rec = doc.records.find(r => r.type === 'META')
  if (!rec || typeof rec.payload !== 'object') throw new Error(`${doc.docType} doc ${doc.uuid} missing META`)
  return rec.payload
}

function docHeadOf(doc) {
  const rec = doc.records.find(r => r.type === 'DOCHEAD')
  if (!rec || typeof rec.payload !== 'object') throw new Error(`${doc.docType} doc ${doc.uuid} missing DOCHEAD`)
  return rec.payload
}

function extractPins(symbolDoc) {
  const pins = {}
  for (const pin of symbolDoc.records) {
    if (pin.type !== 'PIN') continue
    const attrs = symbolDoc.records.filter(r => r.type === 'ATTR' && r.payload && r.payload.parentId === pin.id)
    const num = attrs.find(a => a.payload.key === 'Pin Number')
    const name = attrs.find(a => a.payload.key === 'Pin Name')
    if (!num) throw new Error(`PIN ${pin.id} in ${symbolDoc.uuid} has no Pin Number attr`)
    pins[String(num.payload.value)] = name ? String(name.payload.value) : ''
  }
  return pins
}

function rewriteUuids(key, docs) {
  const ids = {
    SYMBOL: docUuid(key, 'SYMBOL'),
    DEVICE: docUuid(key, 'DEVICE'),
    FOOTPRINT: docUuid(key, 'FOOTPRINT'),
  }
  docHeadOf(docs.SYMBOL).uuid = ids.SYMBOL
  docs.SYMBOL.uuid = ids.SYMBOL
  docHeadOf(docs.FOOTPRINT).uuid = ids.FOOTPRINT
  docs.FOOTPRINT.uuid = ids.FOOTPRINT
  docHeadOf(docs.DEVICE).uuid = ids.DEVICE
  docs.DEVICE.uuid = ids.DEVICE

  const attrs = metaOf(docs.DEVICE).attributes
  if (!attrs || typeof attrs !== 'object') throw new Error(`DEVICE ${key} META missing attributes`)
  attrs.Symbol = ids.SYMBOL
  attrs.Footprint = ids.FOOTPRINT
  for (const [attrKey, target] of [['SymbolName', ids.SYMBOL], ['FootprintName', ids.FOOTPRINT]]) {
    if (typeof attrs[attrKey] !== 'string') continue
    const parsed = JSON.parse(attrs[attrKey])
    parsed.uuid = target
    attrs[attrKey] = JSON.stringify(parsed)
  }
  return ids
}

const INVOKE_CODE = `
const devices = ${JSON.stringify(DEVICES)};
const out = { devices: {} };
const sleep = ms => new Promise(r => setTimeout(r, ms));
let ready = '';
for (let i = 0; i < 80; i++) {
  ready = await eda.lib_LibrariesList.getLibrariesReadyState();
  if (ready === 'ready') break;
  await sleep(250);
}
if (ready !== 'ready') throw new Error('library not ready: ' + ready);
const sys = await eda.lib_LibrariesList.getSystemLibraryUuid();
out.systemLibraryUuid = sys;
let pages = [];
for (let i = 0; i < 80; i++) {
  pages = (await eda.dmt_Schematic.getAllSchematicPagesInfo()) || [];
  if (pages.length > 0) break;
  await sleep(250);
}
if (pages.length === 0) throw new Error('no schematic pages');
const st = await eda.dmt_EditorControl.openDocument(pages[0].uuid);
await eda.dmt_EditorControl.activateDocument(st);
if (!(await eda.dmt_EditorControl.waitForDocumentReady(st, 15000))) throw new Error('schematic not ready');
await sleep(500);
const loaded = [];
for (const [i, item] of devices.entries()) {
  const dev = await eda.lib_Device.getByLcscIds(item.lcsc, sys);
  if (!dev || !dev.uuid) throw new Error('device not found: ' + item.logicalKey + ' ' + item.lcsc);
  const comp = await eda.sch_PrimitiveComponent.create(dev, 800 + (i % 4) * 500, 1200 - Math.floor(i / 4) * 400, undefined, 0, false, true, false);
  if (!comp) throw new Error('schematic create failed: ' + item.logicalKey);
  out.devices[item.logicalKey] = {
    lcsc: item.lcsc,
    name: dev.name,
    deviceUuid: dev.uuid,
    symbolUuid: dev.symbolUuid,
    footprintUuid: dev.footprintUuid,
    footprintName: dev.footprintName,
    schPrimitiveId: comp.getState_PrimitiveId(),
  };
  loaded.push({ item, dev });
}
if (!(await eda.sch_Document.save())) throw new Error('schematic save failed');
await sleep(800);
let pcbs = [];
for (let i = 0; i < 80; i++) {
  pcbs = (await eda.dmt_Pcb.getAllPcbsInfo()) || [];
  if (pcbs.length > 0) break;
  await sleep(250);
}
if (pcbs.length === 0) throw new Error('no pcb documents');
const pt = await eda.dmt_EditorControl.openDocument(pcbs[0].uuid);
await eda.dmt_EditorControl.activateDocument(pt);
if (!(await eda.dmt_EditorControl.waitForDocumentReady(pt, 15000))) throw new Error('pcb not ready');
await sleep(500);
for (const [i, { item, dev }] of loaded.entries()) {
  const comp = await eda.pcb_PrimitiveComponent.create({ libraryUuid: sys, uuid: dev.uuid }, 1, 1000 + i * 400, 1000, 0, false);
  if (!comp) throw new Error('pcb create failed: ' + item.logicalKey);
  out.devices[item.logicalKey].pcbPrimitiveId = comp.getState_PrimitiveId();
}
if (!(await eda.pcb_Document.save())) throw new Error('pcb save failed');
await sleep(800);
return out;
`

async function main() {
  if (!fs.existsSync(FIXTURE)) throw new Error(`fixture missing: ${FIXTURE}`)
  const version = lcedaVersion()
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wish-lib-fetch-'))
  let sessionId = null
  try {
    const projectDir = path.join(tmpRoot, 'project-minimal')
    fs.cpSync(FIXTURE, projectDir, { recursive: true })
    const eprj = path.join(projectDir, 'project-minimal.eprj3')

    const opened = cliJson(['open', '--headless', '--path', eprj, '--mode', 'offline'])
    sessionId = opened.sessionId
    if (!sessionId) throw new Error('open returned no sessionId')

    const codeFile = path.join(tmpRoot, 'place.js')
    fs.writeFileSync(codeFile, INVOKE_CODE)
    const placed = cliJson(['invoke', '--session', sessionId, '--code-file', codeFile, '--timeout', '180000'])
    if (!placed || !placed.devices) throw new Error('invoke returned no device info')

    const schFiles = findFiles(path.join(projectDir, 'sch'), '.esch2')
    const pcbFiles = findFiles(path.join(projectDir, 'pcb'), '.epcb2')
    if (schFiles.length !== 1) throw new Error(`expected 1 .esch2, got ${schFiles.length}`)
    if (pcbFiles.length !== 1) throw new Error(`expected 1 .epcb2, got ${pcbFiles.length}`)

    const docByUuid = new Map()
    for (const file of [...schFiles, ...pcbFiles]) {
      for (const doc of parseDocStream(fs.readFileSync(file, 'utf8'))) {
        if (!docByUuid.has(doc.uuid)) docByUuid.set(doc.uuid, doc)
      }
    }
    const allDocs = [...docByUuid.values()]

    const out = {
      lcedaVersion: version,
      systemLibraryUuid: placed.systemLibraryUuid,
      devices: {},
    }
    const seenUuids = new Set()
    for (const { logicalKey } of DEVICES) {
      const info = placed.devices[logicalKey]
      if (!info) throw new Error(`missing placement result for ${logicalKey}`)
      const findBySource = (entryUuid, docType) => {
        const prefix = `${entryUuid}|`
        const found = allDocs.filter(d => d.docType === docType && String(metaOf(d).source ?? '').startsWith(prefix))
        if (found.length !== 1) throw new Error(`${logicalKey}: expected 1 ${docType} doc for ${entryUuid}, got ${found.length}`)
        return found[0]
      }
      const docs = {
        SYMBOL: findBySource(info.symbolUuid, 'SYMBOL'),
        DEVICE: findBySource(info.deviceUuid, 'DEVICE'),
        FOOTPRINT: findBySource(info.footprintUuid, 'FOOTPRINT'),
      }
      const pins = extractPins(docs.SYMBOL)
      if (Object.keys(pins).length === 0) throw new Error(`${logicalKey}: symbol has no pins`)
      const ids = rewriteUuids(logicalKey, docs)
      for (const id of Object.values(ids)) {
        if (!HEX16.test(id)) throw new Error(`${logicalKey}: bad doc uuid ${id}`)
        if (seenUuids.has(id)) throw new Error(`duplicate doc uuid ${id}`)
        seenUuids.add(id)
      }
      out.devices[logicalKey] = {
        logicalKey,
        lcsc: info.lcsc,
        deviceName: info.name,
        package: info.footprintName,
        symbolUuid: ids.SYMBOL,
        deviceUuid: ids.DEVICE,
        footprintUuid: ids.FOOTPRINT,
        pins,
        docs: {
          symbol: { docType: 'SYMBOL', uuid: ids.SYMBOL, records: docs.SYMBOL.records },
          device: { docType: 'DEVICE', uuid: ids.DEVICE, records: docs.DEVICE.records },
          footprint: { docType: 'FOOTPRINT', uuid: ids.FOOTPRINT, records: docs.FOOTPRINT.records },
        },
      }
      console.log(`ok ${logicalKey}: ${info.lcsc} ${info.name} [${info.footprintName}] pins=${Object.keys(pins).length}`)
    }
    if (Object.keys(out.devices).length !== DEVICES.length) throw new Error('device count mismatch')

    fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true })
    fs.writeFileSync(OUT_FILE, `${JSON.stringify(out, null, 2)}\n`)
    console.log(`wrote ${path.relative(ROOT, OUT_FILE)} (lceda-pro ${version})`)
  } finally {
    if (sessionId) {
      try {
        cliJson(['session', 'close', '--session', sessionId])
      } catch {
        try { cli(['session', 'abort', '--session', sessionId]) } catch {}
      }
      const sessions = cliJson(['session', 'list'])
      const alive = sessions.filter(s => s.sessionId === sessionId && s.status !== 'closed')
      if (alive.length > 0) console.error(`warning: session ${sessionId} still alive`)
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
}

main().catch(err => {
  console.error(err)
  process.exitCode = 1
})

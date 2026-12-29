import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runLceda, type Runner, type RunResult } from './run.ts'

export interface BridgeCallOptions {
  runner?: Runner
  timeoutMs?: number
}

export interface ReadbackOptions extends BridgeCallOptions {
  eprj3Path: string
  outDir: string
  waitMs?: number
}

export interface BomFileResult {
  kind: string
  file: string
  size: number | null
  saved: boolean
}

export interface ImageFileResult {
  kind: string
  name: string | null
  file: string
  size: number | null
  type: string | null
  saved: boolean
}

export interface ReadbackResult {
  pages: Array<{ name?: string; uuid: string; parent?: string }>
  pcbs: Array<{ name?: string; uuid: string }>
  netlist: unknown
  netlistProtel: string | null
  consistent: unknown
  schDrc: unknown
  pcbDrc: unknown
  bomFiles: BomFileResult[]
  imageFiles: ImageFileResult[]
  errors: string[]
}

interface Envelope {
  ok?: boolean
  value?: unknown
  error?: { code?: string; message?: string }
}

function summarize(res: RunResult): string {
  const clip = (s: string) => (s.length > 600 ? `${s.slice(0, 600)}...` : s)
  return ` [code=${res.code}${res.timedOut ? ' timedOut' : ''}] stdout=${clip(res.stdout.trim())} stderr=${clip(res.stderr.trim())}`
}

function parseEnvelope(stdout: string): Envelope {
  const text = stdout.trim()
  if (!text) throw new Error('empty lceda-pro output')
  try {
    const parsed = JSON.parse(text)
    if (parsed && typeof parsed === 'object') return parsed as Envelope
  } catch {
    // fall through to line scan
  }
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(l => l.startsWith('{'))
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const parsed = JSON.parse(lines[i])
      if (parsed && typeof parsed === 'object') return parsed as Envelope
    } catch {
      // keep scanning
    }
  }
  throw new Error(`invalid JSON from lceda-pro: ${text.length > 600 ? `${text.slice(0, 600)}...` : text}`)
}

function envelopeError(env: Envelope, what: string): Error {
  const err = env.error ?? {}
  const code = err.code ?? 'UNKNOWN'
  const msg = err.message ? `: ${err.message}` : ''
  return new Error(`${what} failed: ${code}${msg}`)
}

function checkRun(res: RunResult, what: string): unknown {
  if (res.timedOut) throw new Error(`${what} timed out${summarize(res)}`)
  let env: Envelope
  try {
    env = parseEnvelope(res.stdout)
  } catch (e) {
    throw new Error(`${what}: ${(e as Error).message}${summarize(res)}`)
  }
  if (env.ok !== true) throw new Error(`${envelopeError(env, what).message}${summarize(res)}`)
  return env.value
}

export function parseOpenSessionId(stdout: string): string {
  let env: Envelope
  try {
    env = parseEnvelope(stdout)
  } catch (e) {
    throw new Error(`open: ${(e as Error).message}`)
  }
  if (env.ok !== true) throw envelopeError(env, 'open')
  const value = env.value as { sessionId?: unknown } | undefined
  const id = value && typeof value === 'object' ? value.sessionId : undefined
  if (typeof id !== 'string' || id.length === 0) {
    throw new Error(`open output missing value.sessionId: ${stdout.trim().slice(0, 600)}`)
  }
  return id
}

export async function openProject(
  bin: string,
  eprj3Path: string,
  opts: BridgeCallOptions & { mode?: string } = {},
): Promise<string> {
  // lceda-pro opens the session but fails to load the project when --path uses Windows backslashes
  const pathArg = eprj3Path.replace(/\\/g, '/')
  const args = ['open', '--headless', '--path', pathArg, '--mode', opts.mode ?? 'offline']
  const res = await runLceda(bin, args, { runner: opts.runner, timeoutMs: opts.timeoutMs ?? 60000 })
  if (res.timedOut) throw new Error(`open timed out${summarize(res)}`)
  if (res.code !== 0 && !res.stdout.trim()) {
    throw new Error(`open exited with code ${res.code}${summarize(res)}`)
  }
  try {
    return parseOpenSessionId(res.stdout)
  } catch (e) {
    throw new Error(`${(e as Error).message}${summarize(res)}`)
  }
}

export async function invokeCodeFile(
  bin: string,
  sessionId: string,
  codeFilePath: string,
  opts: BridgeCallOptions = {},
): Promise<unknown> {
  const timeoutMs = opts.timeoutMs ?? 90000
  const args = ['invoke', '--session', sessionId, '--code-file', codeFilePath, '--timeout', String(timeoutMs)]
  const res = await runLceda(bin, args, { runner: opts.runner, timeoutMs: timeoutMs + 15000 })
  return checkRun(res, 'invoke')
}

export async function invokeCode(
  bin: string,
  sessionId: string,
  code: string,
  opts: BridgeCallOptions = {},
): Promise<unknown> {
  const timeoutMs = opts.timeoutMs ?? 90000
  const args = ['invoke', '--session', sessionId, '--code', code, '--timeout', String(timeoutMs)]
  const res = await runLceda(bin, args, { runner: opts.runner, timeoutMs: timeoutMs + 15000 })
  return checkRun(res, 'invoke')
}

export async function closeSession(
  bin: string,
  sessionId: string,
  opts: BridgeCallOptions = {},
): Promise<void> {
  const args = ['session', 'close', '--session', sessionId]
  const res = await runLceda(bin, args, { runner: opts.runner, timeoutMs: opts.timeoutMs ?? 30000 })
  checkRun(res, 'session close')
}

export function buildInvokeCode(outDir: string): string {
  return `const outDir = ${JSON.stringify(outDir)};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const res = { pages: [], pcbs: [], netlist: null, netlistProtel: null, consistent: null, schDrc: null, pcbDrc: null, bomFiles: [], imageFiles: [], errors: [] };
try {
  let pages = (await eda.dmt_Schematic.getAllSchematicPagesInfo()) || [];
  const pagesDeadline = Date.now() + 20000;
  while (pages.length === 0 && Date.now() < pagesDeadline) { await sleep(500); pages = (await eda.dmt_Schematic.getAllSchematicPagesInfo()) || []; }
  res.pages = pages.map(p => ({ name: p.name, uuid: p.uuid, parent: p.parentSchematicUuid }));
  if (pages.length === 0) {
    res.errors.push("no schematic pages");
  } else {
    const schTab = await eda.dmt_EditorControl.openDocument(pages[0].uuid);
    await eda.dmt_EditorControl.activateDocument(schTab);
    await eda.dmt_EditorControl.waitForDocumentReady(schTab, 15000);
    await new Promise(r => setTimeout(r, 800));
    res.consistent = await eda.sch_Document.waitForAllDocsConsistent(5000);
    const nlRaw = await eda.sch_Netlist.getNetlist("JLCEDA");
    res.netlist = typeof nlRaw === "string" ? JSON.parse(nlRaw) : nlRaw;
    res.netlistProtel = await eda.sch_Netlist.getNetlist("Protel2");
    res.schDrc = await eda.sch_Drc.check(true, false, true);
    const sbom = await eda.sch_ManufactureData.getBomFile("bom", "csv");
    if (sbom) {
      const f = outDir + "/sch-bom.csv";
      const saved = await eda.sys_FileSystem.saveFileToFileSystem(f, sbom);
      res.bomFiles.push({ kind: "sch", file: f, size: sbom.size == null ? null : sbom.size, saved: saved });
    }
    const simg = await eda.dmt_EditorControl.getCurrentRenderedAreaImage(schTab);
    if (simg) {
      const f = outDir + "/sch-sheet.png";
      const saved = await eda.sys_FileSystem.saveFileToFileSystem(f, simg);
      res.imageFiles.push({ kind: "sch", name: pages[0].name || null, file: f, size: simg.size == null ? null : simg.size, type: simg.type || null, saved: saved });
    }
  }
} catch (e) {
  res.errors.push("schematic: " + String(e && e.stack ? e.stack : e));
}
try {
  let pcbs = (await eda.dmt_Pcb.getAllPcbsInfo()) || [];
  const pcbsDeadline = Date.now() + 20000;
  while (pcbs.length === 0 && Date.now() < pcbsDeadline) { await sleep(500); pcbs = (await eda.dmt_Pcb.getAllPcbsInfo()) || []; }
  res.pcbs = pcbs.map(p => ({ name: p.name, uuid: p.uuid }));
  if (pcbs.length === 0) {
    res.errors.push("no pcbs");
  } else {
    const pcbTab = await eda.dmt_EditorControl.openDocument(pcbs[0].uuid);
    await eda.dmt_EditorControl.activateDocument(pcbTab);
    await eda.dmt_EditorControl.waitForDocumentReady(pcbTab, 15000);
    await new Promise(r => setTimeout(r, 1000));
    res.pcbDrc = await eda.pcb_Drc.checkDetailed();
    const pbom = await eda.pcb_ManufactureData.getBomFile("bom", "csv");
    if (pbom) {
      const f = outDir + "/pcb-bom.csv";
      const saved = await eda.sys_FileSystem.saveFileToFileSystem(f, pbom);
      res.bomFiles.push({ kind: "pcb", file: f, size: pbom.size == null ? null : pbom.size, saved: saved });
    }
    const pimg = await eda.dmt_EditorControl.getCurrentRenderedAreaImage(pcbTab);
    if (pimg) {
      const f = outDir + "/pcb-board.png";
      const saved = await eda.sys_FileSystem.saveFileToFileSystem(f, pimg);
      res.imageFiles.push({ kind: "pcb", name: pcbs[0].name || null, file: f, size: pimg.size == null ? null : pimg.size, type: pimg.type || null, saved: saved });
    }
  }
} catch (e) {
  res.errors.push("pcb: " + String(e && e.stack ? e.stack : e));
}
return JSON.stringify(res);
`
}

function normalizeResult(raw: unknown): ReadbackResult {
  let parsed: unknown = raw
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw)
    } catch {
      parsed = null
    }
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error(`readback invoke returned unexpected value: ${typeof raw === 'string' ? raw.slice(0, 300) : String(raw)}`)
  }
  const r = parsed as Partial<ReadbackResult>
  if (!Array.isArray(r.pages)) throw new Error('readback invoke value missing pages array')
  return {
    pages: r.pages,
    pcbs: Array.isArray(r.pcbs) ? r.pcbs : [],
    netlist: r.netlist ?? null,
    netlistProtel: typeof r.netlistProtel === 'string' ? r.netlistProtel : null,
    consistent: r.consistent ?? null,
    schDrc: r.schDrc ?? null,
    pcbDrc: r.pcbDrc ?? null,
    bomFiles: Array.isArray(r.bomFiles) ? r.bomFiles : [],
    imageFiles: Array.isArray(r.imageFiles) ? r.imageFiles : [],
    errors: Array.isArray(r.errors) ? r.errors.map(String) : [],
  }
}

export async function readbackProject(bin: string, opts: ReadbackOptions): Promise<ReadbackResult> {
  const { eprj3Path, outDir, waitMs = 2500, timeoutMs = 90000, runner } = opts
  mkdirSync(outDir, { recursive: true })
  const sessionId = await openProject(bin, eprj3Path, { runner, timeoutMs: 60000 })
  const codeFile = join(
    tmpdir(),
    `wish-readback-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 10)}.js`,
  )
  try {
    if (waitMs > 0) await new Promise(resolve => setTimeout(resolve, waitMs))
    writeFileSync(codeFile, buildInvokeCode(outDir))
    const raw = await invokeCodeFile(bin, sessionId, codeFile, { runner, timeoutMs })
    return normalizeResult(raw)
  } finally {
    try {
      await closeSession(bin, sessionId, { runner })
    } catch {
      // closing is best-effort; keep the original outcome
    }
    rmSync(codeFile, { force: true })
  }
}

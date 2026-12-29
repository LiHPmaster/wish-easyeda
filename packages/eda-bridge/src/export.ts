import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeSession, invokeCodeFile, openProject } from './readback.ts'
import type { Runner } from './run.ts'

export const EXPORT_FORMATS = ['gerber', 'bom', 'pnp', 'step', 'sch-pdf', 'sch-png', 'sch-svg', 'pcb-pdf', 'dxf'] as const
export type ExportFormat = (typeof EXPORT_FORMATS)[number]

export interface ExportFile {
  format: string
  id: string
  file: string
  name: string | null
  type: string | null
  size: number | null
  saved: boolean
  exists: boolean
  bytes: number | null
}

export interface ExportResult {
  ok: boolean
  outDir: string
  formats: string[]
  files: ExportFile[]
  errors: string[]
}

export interface ExportOptions {
  eprj3Path: string
  outDir: string
  formats?: string[]
  timeoutMs?: number
  waitMs?: number
  runner?: Runner
}

interface ExportItemSpec {
  id: string
  outName: string
  call: string
}

const FORMAT_ITEMS: Record<ExportFormat, ExportItemSpec[]> = {
  gerber: [
    { id: 'gerber', outName: 'pcb-gerber.zip', call: "eda.pcb_ManufactureData.getGerberFile('Gerber')" },
  ],
  bom: [
    { id: 'bom.csv', outName: 'bom.csv', call: "eda.pcb_ManufactureData.getBomFile('bom', 'csv')" },
    { id: 'bom.xlsx', outName: 'bom.xlsx', call: "eda.pcb_ManufactureData.getBomFile('bom', 'xlsx')" },
  ],
  pnp: [
    { id: 'pnp.csv', outName: 'pnp.csv', call: "eda.pcb_ManufactureData.getPickAndPlaceFile('PickAndPlace.csv', 'csv', 'mm')" },
    { id: 'pnp.xlsx', outName: 'pnp.xlsx', call: "eda.pcb_ManufactureData.getPickAndPlaceFile('PickAndPlace.xlsx', 'xlsx', 'mm')" },
  ],
  step: [
    { id: 'step', outName: 'board.step', call: "eda.pcb_ManufactureData.get3DFile('Board_3D', 'step', ['Component Model'], 'Outfit', true)" },
  ],
  'pcb-pdf': [
    { id: 'pcb-pdf', outName: 'pcb-doc.pdf', call: "eda.pcb_ManufactureData.getPdfFile('PCB_Documentation')" },
  ],
  dxf: [
    {
      id: 'dxf',
      outName: 'pcb.dxf',
      call: "eda.pcb_ManufactureData.getDxfFile('Board_DXF', [{ layerId: 1, mirror: false }, { layerId: 2, mirror: false }, { layerId: 11, mirror: false }])",
    },
  ],
  'sch-pdf': [
    {
      id: 'sch-pdf',
      outName: 'schematic.pdf',
      call: "eda.sch_ManufactureData.getExportDocumentFile('schematic', 'PDF', undefined, 'Current Schematic Page')",
    },
  ],
  'sch-png': [
    { id: 'sch-png', outName: 'schematic.png', call: "eda.sch_ManufactureData.getPngFile('schematic')" },
  ],
  'sch-svg': [
    { id: 'sch-svg', outName: 'schematic.svg', call: "eda.sch_ManufactureData.getSvgFile('schematic')" },
  ],
}

const FORMAT_SIDES: Record<ExportFormat, 'pcb' | 'sch'> = {
  gerber: 'pcb',
  bom: 'pcb',
  pnp: 'pcb',
  step: 'pcb',
  'pcb-pdf': 'pcb',
  dxf: 'pcb',
  'sch-pdf': 'sch',
  'sch-png': 'sch',
  'sch-svg': 'sch',
}

export function normalizeFormats(formats?: string[]): ExportFormat[] {
  if (!formats || formats.length === 0) return [...EXPORT_FORMATS]
  const wanted = new Set<string>()
  for (const raw of formats) {
    const f = raw.toLowerCase()
    if (!(EXPORT_FORMATS as readonly string[]).includes(f)) {
      throw new Error(`不支持的导出格式: ${raw}；可选: ${EXPORT_FORMATS.join(', ')}`)
    }
    wanted.add(f)
  }
  return EXPORT_FORMATS.filter(f => wanted.has(f))
}

export function buildExportInvokeCode(outDir: string, formats: ExportFormat[]): string {
  const specs = formats.flatMap(format => FORMAT_ITEMS[format].map(item => ({ ...item, format })))
  const sch = specs.filter(s => FORMAT_SIDES[s.format] === 'sch')
  const pcb = specs.filter(s => FORMAT_SIDES[s.format] === 'pcb')
  const attemptLines = (list: typeof specs) =>
    list.map(
      s =>
        `  await attempt(${JSON.stringify(s.format)}, ${JSON.stringify(s.id)}, ${JSON.stringify(s.outName)}, () => ${s.call});`,
    )
  const lines: string[] = [
    `const outDir = ${JSON.stringify(outDir)};`,
    'const sleep = ms => new Promise(r => setTimeout(r, ms));',
    'const res = { items: [], errors: [] };',
    `async function attempt(format, id, outName, fn) {
  const rec = { format: format, id: id, outName: outName, returnedName: null, type: null, size: null, saved: false, error: null };
  try {
    const file = await fn();
    if (!file) {
      rec.error = "返回空值";
    } else {
      rec.returnedName = file.name == null ? null : file.name;
      rec.type = file.type == null ? null : file.type;
      rec.size = file.size == null ? null : file.size;
      rec.saved = (await eda.sys_FileSystem.saveFileToFileSystem(outDir + "/" + outName, file)) === true;
    }
  } catch (e) {
    rec.error = String(e && e.stack ? e.stack : e);
  }
  res.items.push(rec);
}`,
  ]
  if (sch.length > 0) {
    lines.push(
      `try {
  let pages = (await eda.dmt_Schematic.getAllSchematicPagesInfo()) || [];
  const pagesDeadline = Date.now() + 20000;
  while (pages.length === 0 && Date.now() < pagesDeadline) { await sleep(500); pages = (await eda.dmt_Schematic.getAllSchematicPagesInfo()) || []; }
  if (pages.length === 0) throw new Error("no schematic pages");
  const schTab = await eda.dmt_EditorControl.openDocument(pages[0].uuid);
  await eda.dmt_EditorControl.activateDocument(schTab);
  await eda.dmt_EditorControl.waitForDocumentReady(schTab, 15000);
  await sleep(800);
${attemptLines(sch).join('\n')}
} catch (e) {
  res.errors.push("sch: " + String(e && e.stack ? e.stack : e));
}`,
    )
  }
  if (pcb.length > 0) {
    lines.push(
      `try {
  let pcbs = (await eda.dmt_Pcb.getAllPcbsInfo()) || [];
  const pcbsDeadline = Date.now() + 20000;
  while (pcbs.length === 0 && Date.now() < pcbsDeadline) { await sleep(500); pcbs = (await eda.dmt_Pcb.getAllPcbsInfo()) || []; }
  if (pcbs.length === 0) throw new Error("no pcbs");
  const pcbTab = await eda.dmt_EditorControl.openDocument(pcbs[0].uuid);
  await eda.dmt_EditorControl.activateDocument(pcbTab);
  await eda.dmt_EditorControl.waitForDocumentReady(pcbTab, 15000);
  await sleep(1000);
${attemptLines(pcb).join('\n')}
} catch (e) {
  res.errors.push("pcb: " + String(e && e.stack ? e.stack : e));
}`,
    )
  }
  lines.push('return JSON.stringify(res);')
  return `${lines.join('\n')}\n`
}

interface RawExportItem {
  format?: unknown
  id?: unknown
  outName?: unknown
  returnedName?: unknown
  type?: unknown
  size?: unknown
  saved?: unknown
  error?: unknown
}

function parseInvokeResult(raw: unknown): { items: RawExportItem[]; errors: string[] } {
  let parsed: unknown = raw
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new Error(`export invoke returned invalid JSON: ${raw.slice(0, 300)}`)
    }
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error(`export invoke returned unexpected value: ${String(raw).slice(0, 300)}`)
  }
  const r = parsed as { items?: unknown; errors?: unknown }
  return {
    items: Array.isArray(r.items) ? (r.items as RawExportItem[]) : [],
    errors: Array.isArray(r.errors) ? r.errors.map(String) : [],
  }
}

export async function exportBoard(bin: string, opts: ExportOptions): Promise<ExportResult> {
  const { eprj3Path, outDir, waitMs = 2500, timeoutMs = 180000, runner } = opts
  const formats = normalizeFormats(opts.formats)
  mkdirSync(outDir, { recursive: true })
  const sessionId = await openProject(bin, eprj3Path, { runner, timeoutMs: 60000 })
  const codeFile = join(
    tmpdir(),
    `wish-export-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 10)}.js`,
  )
  try {
    if (waitMs > 0) await new Promise(resolve => setTimeout(resolve, waitMs))
    writeFileSync(codeFile, buildExportInvokeCode(outDir, formats))
    const raw = await invokeCodeFile(bin, sessionId, codeFile, { runner, timeoutMs })
    const inv = parseInvokeResult(raw)
    const errors = [...inv.errors]
    const byId = new Map<string, RawExportItem>()
    for (const item of inv.items) {
      if (typeof item.id === 'string') byId.set(item.id, item)
    }
    const files: ExportFile[] = []
    const expected = formats.flatMap(format => FORMAT_ITEMS[format].map(item => ({ format, ...item })))
    for (const exp of expected) {
      const item = byId.get(exp.id)
      if (!item) {
        errors.push(`${exp.id}: 未返回`)
        continue
      }
      if (item.error != null && String(item.error).length > 0) errors.push(`${exp.id}: ${String(item.error)}`)
      const saved = item.saved === true
      if (!saved) errors.push(`${exp.id}: 保存失败`)
      const file = join(outDir, exp.outName)
      const exists = existsSync(file)
      const bytes = exists ? statSync(file).size : null
      if (!exists || !bytes) errors.push(`${exp.id}: 文件缺失或为空`)
      files.push({
        format: exp.format,
        id: exp.id,
        file,
        name: typeof item.returnedName === 'string' ? item.returnedName : null,
        type: typeof item.type === 'string' ? item.type : null,
        size: typeof item.size === 'number' ? item.size : null,
        saved,
        exists,
        bytes,
      })
    }
    const ok =
      errors.length === 0 &&
      files.length === expected.length &&
      files.every(f => f.saved && f.exists && (f.bytes ?? 0) > 0)
    return { ok, outDir, formats, files, errors }
  } finally {
    try {
      await closeSession(bin, sessionId, { runner })
    } catch {
      // closing is best-effort; keep the original outcome
    }
    rmSync(codeFile, { force: true })
  }
}

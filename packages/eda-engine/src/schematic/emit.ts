import { readFileSync } from 'node:fs'
import { createIdGen } from '../ids.ts'
import { docHead, type DocRecord } from '../records.ts'
import type { Design, DesignPart } from '../types.ts'
import { CASE1_TEMPLATES } from '../blocks/index.ts'

interface LibPin {
  x: number
  y: number
  rotation: number
}

interface LibDoc {
  docType: string
  uuid: string
  records: DocRecord[]
}

interface LibDevice {
  deviceName: string
  package: string
  symbolUuid: string
  deviceUuid: string
  footprintUuid: string
  pins: Record<string, string>
  docs: { symbol: LibDoc; device: LibDoc; footprint: LibDoc }
}

interface LibDocs {
  devices: Record<string, LibDevice>
}

const LIB_DOCS: LibDocs = JSON.parse(
  readFileSync(new URL('../lib/lib-docs.json', import.meta.url), 'utf8'),
) as LibDocs

export interface EmitSchematicOptions {
  /** SCH_PAGE 文档 uuid（16 位小写 hex）。默认按 design.name 确定性派生。 */
  sheetUuid?: string
  /** 所属原理图 uuid（写入 META.schematic）。默认按 design.name 确定性派生。 */
  schematicUuid?: string
  title?: string
}

const GRID = 10
const CELL_W = 220
const CELL_H = 220
const PAD = 40
const TITLE_H = 40
const STUB = 20

function snap(v: number): number {
  return Math.round(v / GRID) * GRID
}

function metaTitle(records: DocRecord[]): string {
  const meta = records.find(r => r.type === 'META')?.payload
  return meta && typeof meta === 'object' && typeof (meta as Record<string, unknown>).title === 'string'
    ? (meta as Record<string, unknown>).title as string
    : ''
}

function symbolPartId(records: DocRecord[]): string {
  const part = records.find(r => r.type === 'PART')
  if (!part || part.id === undefined) throw new Error('SYMBOL 文档缺少 PART')
  return part.id
}

function symbolPins(records: DocRecord[]): Record<string, LibPin> {
  const out: Record<string, LibPin> = {}
  for (const pin of records) {
    if (pin.type !== 'PIN' || pin.id === undefined) continue
    const attrs = records.filter(r => r.type === 'ATTR' && (r.payload as Record<string, unknown>).parentId === pin.id)
    const num = attrs.find(a => (a.payload as Record<string, unknown>).key === 'Pin Number')?.payload
    if (!num || typeof num !== 'object' || !('value' in num)) continue
    const payload = pin.payload as Record<string, unknown>
    out[String((num as Record<string, unknown>).value)] = {
      x: Number(payload.x),
      y: Number(payload.y),
      rotation: Number(payload.rotation ?? 0),
    }
  }
  return out
}

function outward(dir: number): [number, number] {
  const n = ((dir % 360) + 360) % 360
  if (n === 0) return [-1, 0]
  if (n === 90) return [0, -1]
  if (n === 180) return [1, 0]
  if (n === 270) return [0, 1]
  throw new Error(`unsupported pin rotation: ${dir}`)
}

interface Segment {
  x1: number
  y1: number
  x2: number
  y2: number
}

function addSegment(list: Segment[], x1: number, y1: number, x2: number, y2: number): void {
  if (x1 === x2 && y1 === y2) return
  if (x1 !== x2 && y1 !== y2) throw new Error(`non-orthogonal segment (${x1},${y1})-(${x2},${y2})`)
  list.push({ x1, y1, x2, y2 })
}

function connectOrthogonal(list: Segment[], ax: number, ay: number, bx: number, by: number): void {
  if (ax === bx || ay === by) {
    addSegment(list, ax, ay, bx, by)
    return
  }
  addSegment(list, ax, ay, bx, ay)
  addSegment(list, bx, ay, bx, by)
}

export function emitSchematic(design: Design, opts: EmitSchematicOptions = {}): DocRecord[] {
  const idGen = createIdGen(`schematic:${design.name}`)
  const deriveUuid = (tag: string) => createIdGen(`schematic-uuid:${design.name}:${tag}`)()
  const sheetUuid = opts.sheetUuid ?? deriveUuid('sheet')
  const schematicUuid = opts.schematicUuid ?? deriveUuid('schematic')
  const title = opts.title ?? design.name

  const usedDevices: string[] = []
  const libByDevice = new Map<string, LibDevice>()
  for (const part of design.parts) {
    const dev = LIB_DOCS.devices[part.device]
    if (!dev) throw new Error(`device ${part.device} (${part.ref}) not in lib-docs`)
    if (!libByDevice.has(part.device)) {
      libByDevice.set(part.device, dev)
      usedDevices.push(part.device)
    }
  }

  // 布局：按块自左向右，块内器件按网格排布
  const blocksById = new Map(design.blocks.map((b, i) => [b.id, { ...b, index: i }]))
  const partsByBlock = new Map<string, DesignPart[]>()
  for (const b of design.blocks) partsByBlock.set(b.id, [])
  for (const part of design.parts) {
    const list = partsByBlock.get(part.blockId)
    if (!list) throw new Error(`part ${part.ref} references unknown block ${part.blockId}`)
    list.push(part)
  }

  interface Placed {
    part: DesignPart
    blockId: string
    x: number
    y: number
  }
  const placed: Placed[] = []
  const regions: Array<{ id: string; title: string; x1: number; y1: number; x2: number; y2: number }> = []

  let cursorX = 0
  for (const block of design.blocks) {
    const parts = partsByBlock.get(block.id) ?? []
    const cols = parts.length <= 3 ? 1 : 2
    const rows = Math.max(1, Math.ceil(parts.length / cols))
    const width = cols * CELL_W + 2 * PAD
    const height = rows * CELL_H + 2 * PAD + TITLE_H
    const x1 = snap(cursorX)
    const y1 = 0
    const x2 = snap(cursorX + width)
    const y2 = snap(height)
    const tpl = CASE1_TEMPLATES[block.type]
    regions.push({ id: block.id, title: tpl?.title ?? block.type, x1, y1, x2, y2 })
    parts.forEach((part, i) => {
      const col = i % cols
      const row = Math.floor(i / cols)
      placed.push({
        part,
        blockId: block.id,
        x: snap(x1 + PAD + col * CELL_W + CELL_W / 2),
        y: snap(y2 - TITLE_H - PAD - row * CELL_H - CELL_H / 2),
      })
    })
    cursorX = x2 + 60
  }

  const records: DocRecord[] = []
  for (const key of usedDevices) {
    const dev = libByDevice.get(key)!
    const patchCanvas = (r: DocRecord): DocRecord => {
      if (r.type !== 'CANVAS' || !r.payload || typeof r.payload !== 'object') return r
      const p = r.payload as Record<string, unknown>
      if ('snapXSize' in p && 'snapYSize' in p) return r
      // lib-docs 副本缺 TCanvas 必填的 snapXSize/snapYSize（编辑器回写时省略），生成侧补齐
      return {
        ...r,
        payload: {
          ...p,
          snapXSize: p.snapXSize ?? p.gridXSize,
          snapYSize: p.snapYSize ?? p.gridYSize,
        },
      }
    }
    records.push(
      ...dev.docs.symbol.records.map(patchCanvas),
      ...dev.docs.device.records.map(patchCanvas),
      ...dev.docs.footprint.records.map(patchCanvas),
    )
  }

  records.push(docHead({ docType: 'SCH_PAGE', uuid: sheetUuid }))
  records.push({
    type: 'META',
    id: 'META',
    payload: { title, schematic: schematicUuid, source: '', zIndex: 1 },
  })
  records.push({ type: 'CANVAS', id: 'CANVAS', payload: { originX: 0, originY: 0, yAxisDirection: 'up' } })

  let nextZ = 1
  for (const region of regions) {
    records.push({
      type: 'RECT',
      id: idGen(),
      payload: {
        locked: false,
        zIndex: nextZ++,
        yAxisDirection: 'up',
        dotX1: region.x1,
        dotY1: region.y1,
        dotX2: region.x2,
        dotY2: region.y2,
        radiusX: 0,
        radiusY: 0,
        rotation: 0,
        strokeColor: null,
        strokeStyle: null,
        fillColor: null,
        strokeWidth: null,
        fillStyle: null,
      },
    })
    records.push({
      type: 'TEXT',
      id: idGen(),
      payload: {
        zIndex: nextZ++,
        x: region.x1 + 10,
        y: region.y2 - 25,
        rotation: 0,
        value: region.title,
        color: null,
        fillColor: null,
        fontFamily: null,
        fontSize: 12,
        strikeout: null,
        underline: null,
        italic: null,
        fontWeight: null,
        align: 'LEFT_BOTTOM',
      },
    })
  }

  const placedByRef = new Map<string, Placed>()
  for (const p of placed) placedByRef.set(p.part.ref, p)

  for (const p of placed) {
    const dev = libByDevice.get(p.part.device)!
    const partId = symbolPartId(dev.docs.symbol.records)
    const compId = idGen()
    const deviceName = metaTitle(dev.docs.device.records) || dev.deviceName
    const symbolName = metaTitle(dev.docs.symbol.records)
    const footprintName = metaTitle(dev.docs.footprint.records) || dev.package
    const attrs = {
      DeviceName: JSON.stringify({ uuid: dev.deviceUuid, name: deviceName, source: '' }),
      Devices: '[]',
      SymbolName: JSON.stringify({ uuid: dev.symbolUuid, name: symbolName, source: '' }),
      Symbols: '[]',
      FootprintName: JSON.stringify({ uuid: dev.footprintUuid, name: footprintName, source: '' }),
      Footprints: '[]',
    }
    records.push({
      type: 'COMPONENT',
      id: compId,
      payload: {
        partId,
        x: p.x,
        y: p.y,
        rotation: 0,
        isMirror: false,
        attrs,
        locked: false,
        zIndex: nextZ++,
        yAxisDirection: 'up',
      },
    })
    records.push({
      type: 'ATTR',
      id: idGen(),
      payload: {
        x: p.x,
        y: p.y + 15,
        rotation: 0,
        color: null,
        fontFamily: null,
        fontSize: 7,
        fontWeight: null,
        italic: null,
        underline: null,
        strikeout: null,
        align: 'CENTER_MIDDLE',
        value: p.part.ref,
        keyVisible: false,
        valueVisible: true,
        key: 'Designator',
        fillColor: null,
        parentId: compId,
        zIndex: nextZ++,
        locked: false,
        yAxisDirection: 'up',
      },
    })
    records.push({
      type: 'ATTR',
      id: idGen(),
      payload: {
        x: p.x,
        y: p.y - 15,
        rotation: 0,
        color: null,
        fontFamily: null,
        fontSize: 7,
        fontWeight: null,
        italic: null,
        underline: null,
        strikeout: null,
        align: 'CENTER_MIDDLE',
        value: p.part.value,
        keyVisible: false,
        valueVisible: true,
        key: 'Value',
        fillColor: null,
        parentId: compId,
        zIndex: nextZ++,
        locked: false,
        yAxisDirection: 'up',
      },
    })
  }

  interface PinPoint {
    x: number
    y: number
    dx: number
    dy: number
  }
  const pinPoint = (ref: string, pin: string): PinPoint => {
    const p = placedByRef.get(ref)
    if (!p) throw new Error(`unknown part ref: ${ref}`)
    const dev = libByDevice.get(p.part.device)!
    const info = symbolPins(dev.docs.symbol.records)[pin]
    if (!info) throw new Error(`part ${ref} (${p.part.device}) has no pin ${pin}`)
    const [dx, dy] = outward(info.rotation)
    return { x: p.x + info.x, y: p.y + info.y, dx, dy }
  }

  const emitWire = (net: string, segments: Segment[], labelX: number, labelY: number) => {
    const wireId = idGen()
    records.push({
      type: 'WIRE',
      id: wireId,
      payload: { zIndex: nextZ++, yAxisDirection: 'up', locked: false },
    })
    for (const s of segments) {
      records.push({
        type: 'LINE',
        id: idGen(),
        payload: {
          lineGroup: wireId,
          startX: s.x1,
          startY: s.y1,
          endX: s.x2,
          endY: s.y2,
          yAxisDirection: 'up',
          strokeColor: null,
          strokeStyle: null,
          fillColor: '',
          strokeWidth: null,
          fillStyle: null,
        },
      })
    }
    records.push({
      type: 'ATTR',
      id: idGen(),
      payload: {
        zIndex: nextZ++,
        parentId: wireId,
        key: 'NET',
        value: net,
        keyVisible: false,
        valueVisible: false,
        x: labelX,
        y: labelY,
        rotation: 0,
        color: null,
        fillColor: null,
        fontFamily: null,
        fontSize: 7,
        underline: null,
        italic: null,
        fontWeight: null,
        align: 'CENTER_MIDDLE',
        strikeout: null,
        locked: false,
        yAxisDirection: 'up',
      },
    })
  }

  for (const [net, refs] of Object.entries(design.nets)) {
    const points = refs.map(r => pinPoint(r.ref, r.pin))
    if (points.length < 2) throw new Error(`net ${net} has fewer than 2 pins`)
    const blockIds = new Set(refs.map(r => placedByRef.get(r.ref)!.blockId))
    const local = blockIds.size === 1 && net.startsWith(`${[...blockIds][0]}_`)

    if (!local) {
      for (const pt of points) {
        const ax = pt.x + pt.dx * STUB
        const ay = pt.y + pt.dy * STUB
        emitWire(net, [{ x1: pt.x, y1: pt.y, x2: ax, y2: ay }], ax, ay)
      }
      continue
    }

    const segments: Segment[] = []
    const anchors = points.map(pt => ({ x: pt.x + pt.dx * STUB, y: pt.y + pt.dy * STUB }))
    points.forEach((pt, i) => {
      addSegment(segments, pt.x, pt.y, anchors[i].x, anchors[i].y)
    })
    for (let i = 1; i < anchors.length; i++) {
      connectOrthogonal(segments, anchors[i - 1].x, anchors[i - 1].y, anchors[i].x, anchors[i].y)
    }
    emitWire(net, segments, anchors[0].x, anchors[0].y)
  }

  return records
}

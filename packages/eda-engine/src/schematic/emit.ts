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

const TITLE_FONT = 32
const LABEL_FONT = 24
const NET_FONT = 24
const BLOCK_GAP = 180
const BLOCK_PAD = 40
const TITLE_TOP_PAD = 20
const TITLE_BAND_PAD = 30
const PART_V_GAP = 160
const STUB = 40
const COL_STEP = 10
const LANE_GAP = 8
const PWR_STEM = 12
const PWR_BAR = 9
const GND_STEM = 10
const GND_BARS: Array<[number, number]> = [[10, 8], [15, 5], [20, 2]]
const GND_DEPTH = 20
const GLYPH_GAP = 4
const LABEL_GAP = 4
const ATTR_GAP = 16

interface Box {
  x1: number
  y1: number
  x2: number
  y2: number
}

interface Segment {
  x1: number
  y1: number
  x2: number
  y2: number
}

type NetClass = 'signal' | 'power' | 'gnd'

function textWidth(s: string, fontSize: number): number {
  let w = 0
  for (const ch of s) w += ch.codePointAt(0)! > 0x2e80 ? fontSize : fontSize * 0.65
  return w
}

function textBox(x: number, y: number, align: string, value: string, fontSize: number): Box {
  const w = textWidth(value, fontSize)
  const h = fontSize * 1.2
  const [hAlign, vAlign] = align.split('_')
  let x1 = x
  if (hAlign === 'CENTER') x1 = x - w / 2
  else if (hAlign === 'RIGHT') x1 = x - w
  let y1 = y
  if (vAlign === 'MIDDLE') y1 = y - h / 2
  else if (vAlign === 'TOP') y1 = y - h
  return { x1, y1, x2: x1 + w, y2: y1 + h }
}

function union(a: Box | null, b: Box): Box {
  if (!a) return { ...b }
  return { x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1), x2: Math.max(a.x2, b.x2), y2: Math.max(a.y2, b.y2) }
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

function symbolBBox(records: DocRecord[]): Box {
  let box: Box | null = null
  const add = (x: number, y: number) => {
    box = union(box, { x1: x, y1: y, x2: x, y2: y })
  }
  for (const r of records) {
    const p = r.payload as Record<string, any>
    if (!p || typeof p !== 'object') continue
    if (r.type === 'RECT') { add(p.dotX1, p.dotY1); add(p.dotX2, p.dotY2) }
    else if (r.type === 'CIRCLE') { add(p.centerX - p.radius, p.centerY - p.radius); add(p.centerX + p.radius, p.centerY + p.radius) }
    else if (r.type === 'POLY') for (const pt of p.points ?? []) add(pt.x, pt.y)
    else if (r.type === 'PIN') add(p.x, p.y)
  }
  if (!box) throw new Error('SYMBOL 文档没有几何记录')
  return box
}

function outward(dir: number): [number, number] {
  const n = ((dir % 360) + 360) % 360
  if (n === 0) return [-1, 0]
  if (n === 90) return [0, -1]
  if (n === 180) return [1, 0]
  if (n === 270) return [0, 1]
  throw new Error(`unsupported pin rotation: ${dir}`)
}

function netClassOf(net: string): NetClass {
  if (net === 'GND' || net.includes('GND')) return 'gnd'
  if (/^(V(BUS|BAT|CC|DD|SS)|\+?\d+V\d*|3V3|5V)$/i.test(net)) return 'power'
  return 'signal'
}

function extentsFor(cls: NetClass): { above: number; below: number } {
  const h = NET_FONT * 1.2
  if (cls === 'power') return { above: PWR_STEM + GLYPH_GAP + h + 2, below: 0 }
  if (cls === 'gnd') return { above: 0, below: GND_DEPTH + GLYPH_GAP + h + 2 }
  return { above: h / 2 + 2, below: h / 2 + 2 }
}

function segCross(a: Segment, b: Segment): boolean {
  const ah = a.y1 === a.y2
  const bh = b.y1 === b.y2
  const ax1 = Math.min(a.x1, a.x2), ax2 = Math.max(a.x1, a.x2), ay1 = Math.min(a.y1, a.y2), ay2 = Math.max(a.y1, a.y2)
  const bx1 = Math.min(b.x1, b.x2), bx2 = Math.max(b.x1, b.x2), by1 = Math.min(b.y1, b.y2), by2 = Math.max(b.y1, b.y2)
  if (ah && bh) return ay1 === by1 && ax1 <= bx2 && bx1 <= ax2
  if (!ah && !bh) return ax1 === bx1 && ay1 <= by2 && by1 <= ay2
  if (ah) return bx1 === bx2 && ax1 <= bx1 && bx1 <= ax2 && by1 <= ay1 && ay1 <= by2
  return ax1 === ax2 && bx1 <= ax1 && ax1 <= bx2 && ay1 <= by1 && by1 <= ay2
}

function permutations(n: number): number[][] {
  if (n > 6) return [Array.from({ length: n }, (_, i) => i)]
  const out: number[][] = []
  const cur: number[] = []
  const used = new Array(n).fill(false)
  const rec = () => {
    if (cur.length === n) { out.push([...cur]); return }
    for (let i = 0; i < n; i++) {
      if (used[i]) continue
      used[i] = true; cur.push(i); rec(); cur.pop(); used[i] = false
    }
  }
  rec()
  return out
}

interface Route {
  net: string
  cls: NetClass
  segments: Segment[]
  anchor: { x: number; y: number }
  glyphs: Array<Array<{ x: number; y: number }>>
  label: { x: number; y: number; align: string; text: string; fontSize: number }
}

interface AttrPos {
  x: number
  y: number
  align: string
  fontSize: number
}

interface PartGeom {
  part: DesignPart
  bbox: Box
  des: AttrPos
  val: AttrPos
  routes: Route[]
}

function makeRoute(net: string, cls: NetClass, segments: Segment[], anchor: { x: number; y: number }, dx: number, dy: number): Route {
  const glyphs: Array<Array<{ x: number; y: number }>> = []
  let label: Route['label']
  const ax = anchor.x, ay = anchor.y
  if (cls === 'power') {
    glyphs.push([{ x: ax, y: ay }, { x: ax, y: ay + PWR_STEM }])
    glyphs.push([{ x: ax - PWR_BAR, y: ay + PWR_STEM }, { x: ax + PWR_BAR, y: ay + PWR_STEM }])
    label = { x: ax, y: ay + PWR_STEM + GLYPH_GAP, align: 'CENTER_BOTTOM', text: net, fontSize: NET_FONT }
  } else if (cls === 'gnd') {
    glyphs.push([{ x: ax, y: ay }, { x: ax, y: ay - GND_STEM }])
    for (const [depth, half] of GND_BARS) {
      glyphs.push([{ x: ax - half, y: ay - depth }, { x: ax + half, y: ay - depth }])
    }
    label = { x: ax, y: ay - GND_DEPTH - GLYPH_GAP, align: 'CENTER_TOP', text: net, fontSize: NET_FONT }
  } else if (dx > 0) {
    label = { x: ax + LABEL_GAP, y: ay, align: 'LEFT_MIDDLE', text: net, fontSize: NET_FONT }
  } else if (dx < 0) {
    label = { x: ax - LABEL_GAP, y: ay, align: 'RIGHT_MIDDLE', text: net, fontSize: NET_FONT }
  } else if (dy < 0) {
    label = { x: ax, y: ay - LABEL_GAP, align: 'CENTER_TOP', text: net, fontSize: NET_FONT }
  } else {
    label = { x: ax, y: ay + LABEL_GAP, align: 'CENTER_BOTTOM', text: net, fontSize: NET_FONT }
  }
  return { net, cls, segments, anchor, glyphs, label }
}

function buildPartGeom(part: DesignPart, dev: LibDevice, pinNet: Map<string, string>): PartGeom {
  const pins = symbolPins(dev.docs.symbol.records)
  const sb = symbolBBox(dev.docs.symbol.records)
  const routes: Route[] = []
  const sides: Record<string, Array<{ pin: string; info: LibPin; net: string; dx: number; dy: number }>> = {
    left: [], right: [], down: [], up: [],
  }
  for (const pin of Object.keys(part.pins)) {
    const info = pins[pin]
    if (!info) throw new Error(`part ${part.ref} (${part.device}) has no pin ${pin}`)
    const net = pinNet.get(`${part.ref}.${pin}`)
    if (!net) throw new Error(`part ${part.ref} pin ${pin} has no net`)
    const [dx, dy] = outward(info.rotation)
    const side = dx < 0 ? 'left' : dx > 0 ? 'right' : dy < 0 ? 'down' : 'up'
    sides[side].push({ pin, info, net, dx, dy })
  }

  for (const side of ['down', 'up'] as const) {
    for (const p of sides[side]) {
      const anchor = { x: p.info.x + p.dx * STUB, y: p.info.y + p.dy * STUB }
      const seg: Segment = { x1: p.info.x, y1: p.info.y, x2: anchor.x, y2: anchor.y }
      routes.push(makeRoute(p.net, netClassOf(p.net), [seg], anchor, p.dx, p.dy))
    }
  }

  for (const side of ['left', 'right'] as const) {
    const list = sides[side].slice().sort((a, b) => b.info.y - a.info.y || a.pin.localeCompare(b.pin))
    if (list.length === 0) continue
    const dx = list[0].dx
    if (list.length === 1) {
      const p = list[0]
      const anchor = { x: p.info.x + dx * STUB, y: p.info.y }
      const seg: Segment = { x1: p.info.x, y1: p.info.y, x2: anchor.x, y2: p.info.y }
      routes.push(makeRoute(p.net, netClassOf(p.net), [seg], anchor, dx, 0))
      continue
    }

    const classes = list.map(p => netClassOf(p.net))
    const lanes: number[] = [0]
    for (let i = 1; i < list.length; i++) {
      const gap = extentsFor(classes[i - 1]).below + extentsFor(classes[i]).above + LANE_GAP
      lanes.push(lanes[i - 1] - gap)
    }
    const meanPin = list.reduce((s, p) => s + p.info.y, 0) / list.length
    const meanLane = lanes.reduce((s, y) => s + y, 0) / lanes.length
    const laneY = lanes.map(y => y + meanPin - meanLane)

    const baseX = list[0].info.x
    const anchorX = baseX + dx * (STUB + (list.length - 1) * COL_STEP)
    const colSegs = (perm: number[]) => list.map((p, i) => {
      const colX = baseX + dx * (STUB + perm[i] * COL_STEP)
      const py = p.info.y
      const ly = laneY[i]
      const segs: Segment[] = []
      if (p.info.x !== colX) segs.push({ x1: p.info.x, y1: py, x2: colX, y2: py })
      if (py !== ly) segs.push({ x1: colX, y1: py, x2: colX, y2: ly })
      if (colX !== anchorX) segs.push({ x1: colX, y1: ly, x2: anchorX, y2: ly })
      return segs
    })
    let bestPerm = list.map((_, i) => i)
    let bestCost = Infinity
    for (const perm of permutations(list.length)) {
      const all = colSegs(perm)
      let cost = 0
      for (let i = 0; i < all.length; i++) {
        for (let j = i + 1; j < all.length; j++) {
          for (const a of all[i]) for (const b of all[j]) if (segCross(a, b)) cost++
        }
      }
      if (cost < bestCost) { bestCost = cost; bestPerm = perm }
      if (bestCost === 0) break
    }
    const segsByPin = colSegs(bestPerm)
    list.forEach((p, i) => {
      const anchor = { x: anchorX, y: laneY[i] }
      routes.push(makeRoute(p.net, classes[i], segsByPin[i], anchor, dx, 0))
    })
  }

  const cx = (sb.x1 + sb.x2) / 2
  const obstacles: Box[] = []
  const strokes: Segment[] = []
  for (const r of routes) {
    for (const sg of r.segments) strokes.push(sg)
    for (const g of r.glyphs) {
      for (let i = 1; i < g.length; i++) strokes.push({ x1: g[i - 1].x, y1: g[i - 1].y, x2: g[i].x, y2: g[i].y })
    }
    obstacles.push(textBox(r.label.x, r.label.y, r.label.align, r.label.text, r.label.fontSize))
  }
  const boxOverlap = (a: Box, b: Box) => a.x1 < b.x2 + 2 && b.x1 < a.x2 + 2 && a.y1 < b.y2 + 2 && b.y1 < a.y2 + 2
  const boxHitsStroke = (box: Box, sg: Segment) => {
    const sx1 = Math.min(sg.x1, sg.x2), sx2 = Math.max(sg.x1, sg.x2)
    const sy1 = Math.min(sg.y1, sg.y2), sy2 = Math.max(sg.y1, sg.y2)
    return box.x1 - 2 <= sx2 && sx1 <= box.x2 + 2 && box.y1 - 2 <= sy2 && sy1 <= box.y2 + 2
  }
  const free = (box: Box) => !obstacles.some(b => boxOverlap(box, b)) && !strokes.some(sg => boxHitsStroke(box, sg))
  let desGap = ATTR_GAP
  let desBox = textBox(cx, sb.y2 + desGap, 'CENTER_BOTTOM', part.ref, LABEL_FONT)
  while ((desBox.y1 < sb.y2 || !free(desBox)) && desGap < 600) {
    desGap += 4
    desBox = textBox(cx, sb.y2 + desGap, 'CENTER_BOTTOM', part.ref, LABEL_FONT)
  }
  const des: AttrPos = { x: cx, y: sb.y2 + desGap, align: 'CENTER_BOTTOM', fontSize: LABEL_FONT }
  let val: AttrPos
  let valBox: Box
  if (sides.down.length + sides.up.length > 0) {
    // 底部引脚及其符号占据正下方，值叠在位号上方，保持贴近元件
    let valY = desBox.y2 + 8
    valBox = textBox(cx, valY, 'CENTER_BOTTOM', part.value, LABEL_FONT)
    while (!free(valBox) && valY < sb.y2 + 600) {
      valY += 4
      valBox = textBox(cx, valY, 'CENTER_BOTTOM', part.value, LABEL_FONT)
    }
    val = { x: cx, y: valY, align: 'CENTER_BOTTOM', fontSize: LABEL_FONT }
  } else {
    let valGap = ATTR_GAP
    valBox = textBox(cx, sb.y1 - valGap, 'CENTER_TOP', part.value, LABEL_FONT)
    while ((valBox.y2 > sb.y1 || !free(valBox)) && valGap < 600) {
      valGap += 4
      valBox = textBox(cx, sb.y1 - valGap, 'CENTER_TOP', part.value, LABEL_FONT)
    }
    val = { x: cx, y: sb.y1 - valGap, align: 'CENTER_TOP', fontSize: LABEL_FONT }
  }

  let bbox: Box | null = { ...sb }
  bbox = union(bbox, desBox)
  bbox = union(bbox, valBox)
  for (const r of routes) {
    for (const s of r.segments) {
      bbox = union(bbox, { x1: Math.min(s.x1, s.x2), y1: Math.min(s.y1, s.y2), x2: Math.max(s.x1, s.x2), y2: Math.max(s.y1, s.y2) })
    }
    for (const g of r.glyphs) for (const pt of g) bbox = union(bbox, { x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y })
    bbox = union(bbox, textBox(r.label.x, r.label.y, r.label.align, r.label.text, r.label.fontSize))
  }
  return { part, bbox, des, val, routes }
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

  const pinNet = new Map<string, string>()
  for (const [net, refs] of Object.entries(design.nets)) {
    for (const r of refs) pinNet.set(`${r.ref}.${r.pin}`, net)
  }

  const partsByBlock = new Map<string, DesignPart[]>()
  for (const b of design.blocks) partsByBlock.set(b.id, [])
  for (const part of design.parts) {
    const list = partsByBlock.get(part.blockId)
    if (!list) throw new Error(`part ${part.ref} references unknown block ${part.blockId}`)
    list.push(part)
  }

  const geomByRef = new Map<string, PartGeom>()
  for (const part of design.parts) {
    geomByRef.set(part.ref, buildPartGeom(part, libByDevice.get(part.device)!, pinNet))
  }

  interface BlockLayout {
    region: { x1: number; y1: number; x2: number; y2: number; title: string }
    placed: Array<{ geom: PartGeom; x: number; y: number }>
  }
  const layouts: BlockLayout[] = []
  let cursorX = 0
  for (const block of design.blocks) {
    const parts = partsByBlock.get(block.id) ?? []
    const rank = (p: DesignPart): number => {
      if (p.kind === 'J') return 0
      if (p.kind === 'U' || Object.keys(p.pins).length > 4) return 1
      return 2
    }
    const geoms = parts
      .map((p, i) => ({ p, i }))
      .sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i)
      .map(e => geomByRef.get(e.p.ref)!)

    const contentW = geoms.reduce((m, g) => Math.max(m, g.bbox.x2 - g.bbox.x1), 0)
    const contentH = geoms.reduce((s, g) => s + (g.bbox.y2 - g.bbox.y1), 0) + PART_V_GAP * Math.max(0, geoms.length - 1)
    const blockTitle = CASE1_TEMPLATES[block.type]?.title ?? block.type
    const tw = textWidth(blockTitle, TITLE_FONT)
    const th = TITLE_FONT * 1.2
    const blockW = Math.max(contentW, tw + 20) + 2 * BLOCK_PAD
    const titleBand = th + TITLE_BAND_PAD
    const blockH = titleBand + BLOCK_PAD + contentH + BLOCK_PAD

    const x1 = cursorX
    const x2 = cursorX + blockW
    const y2 = blockH
    const centerX = (x1 + x2) / 2
    const placed: BlockLayout['placed'] = []
    let top = y2 - titleBand - BLOCK_PAD
    for (const geom of geoms) {
      const px = centerX - (geom.bbox.x1 + geom.bbox.x2) / 2
      const py = top - geom.bbox.y2
      placed.push({ geom, x: px, y: py })
      top = py + geom.bbox.y1 - PART_V_GAP
    }
    layouts.push({ region: { x1, y1: 0, x2, y2, title: blockTitle }, placed })
    cursorX = x2 + BLOCK_GAP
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
  const titleTh = TITLE_FONT * 1.2
  for (const layout of layouts) {
    const { region } = layout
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
    // 实测 lceda-pro 渲染 TEXT 的 y 轴与 RECT/LINE/COMPONENT/ATTR 相反，写入值取世界坐标的负值
    const titleBottomWorld = region.y2 - TITLE_TOP_PAD - titleTh
    records.push({
      type: 'TEXT',
      id: idGen(),
      payload: {
        zIndex: nextZ++,
        x: region.x1 + TITLE_TOP_PAD,
        y: -titleBottomWorld,
        rotation: 0,
        value: region.title,
        color: null,
        fillColor: null,
        fontFamily: null,
        fontSize: TITLE_FONT,
        strikeout: null,
        underline: null,
        italic: null,
        fontWeight: null,
        align: 'LEFT_BOTTOM',
      },
    })
  }

  for (const layout of layouts) {
    for (const { geom, x, y } of layout.placed) {
      const { part } = geom
      const dev = libByDevice.get(part.device)!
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
          x,
          y,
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
          x: x + geom.des.x,
          y: y + geom.des.y,
          rotation: 0,
          color: null,
          fontFamily: null,
          fontSize: geom.des.fontSize,
          fontWeight: null,
          italic: null,
          underline: null,
          strikeout: null,
          align: geom.des.align,
          value: part.ref,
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
          x: x + geom.val.x,
          y: y + geom.val.y,
          rotation: 0,
          color: null,
          fontFamily: null,
          fontSize: geom.val.fontSize,
          fontWeight: null,
          italic: null,
          underline: null,
          strikeout: null,
          align: geom.val.align,
          value: part.value,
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
  }

  for (const layout of layouts) {
    for (const { geom, x, y } of layout.placed) {
      for (const route of geom.routes) {
        const wireId = idGen()
        records.push({
          type: 'WIRE',
          id: wireId,
          payload: { zIndex: nextZ++, yAxisDirection: 'up', locked: false },
        })
        for (const s of route.segments) {
          records.push({
            type: 'LINE',
            id: idGen(),
            payload: {
              lineGroup: wireId,
              startX: x + s.x1,
              startY: y + s.y1,
              endX: x + s.x2,
              endY: y + s.y2,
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
            value: route.net,
            keyVisible: false,
            valueVisible: true,
            x: x + route.label.x,
            y: y + route.label.y,
            rotation: 0,
            color: null,
            fillColor: null,
            fontFamily: null,
            fontSize: route.label.fontSize,
            underline: null,
            italic: null,
            fontWeight: null,
            align: route.label.align,
            strikeout: null,
            locked: false,
            yAxisDirection: 'up',
          },
        })
        for (const glyph of route.glyphs) {
          records.push({
            type: 'POLY',
            id: idGen(),
            payload: {
              locked: false,
              zIndex: nextZ++,
              yAxisDirection: 'up',
              points: glyph.map(pt => ({ x: x + pt.x, y: y + pt.y })),
              closed: false,
              startShape: null,
              endShape: null,
              strokeColor: null,
              strokeStyle: null,
              fillColor: null,
              strokeWidth: null,
              fillStyle: null,
            },
          })
        }
      }
    }
  }

  return records
}

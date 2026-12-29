import { createIdGen } from '../ids.ts'
import { docHead, type DocRecord } from '../records.ts'
import type { Design } from '../types.ts'
import { footprintPads, getLibDevice, patchLibCanvas } from './lib.ts'
import { CASE1_BOARD, PCB_ATTR_FONT_SIZE, defaultPlacement, silkTextPlacement, type Placement } from './layout.ts'
import { routeNets } from './router.ts'

export interface EmitPcbOptions {
  pcbUuid?: string
  boardUuid?: string
  title?: string
  placement?: Record<string, Placement>
  boardW?: number
  boardH?: number
}

export function emitPcb(design: Design, opts: EmitPcbOptions = {}): DocRecord[] {
  const deriveUuid = (tag: string): string => createIdGen(`pcb-uuid:${design.name}:${tag}`)()
  const pcbUuid = opts.pcbUuid ?? deriveUuid('pcb')
  const boardUuid = opts.boardUuid ?? deriveUuid('board')
  const title = opts.title ?? design.name
  const boardW = opts.boardW ?? CASE1_BOARD.w
  const boardH = opts.boardH ?? CASE1_BOARD.h
  const placement = opts.placement ?? defaultPlacement(design)
  const idGen = createIdGen(`pcb:${design.name}`)

  const records: DocRecord[] = []
  const usedDevices: string[] = []
  for (const part of design.parts) {
    if (!usedDevices.includes(part.device)) usedDevices.push(part.device)
  }
  for (const key of usedDevices) {
    const dev = getLibDevice(key)
    records.push(
      ...dev.docs.symbol.records.map(patchLibCanvas),
      ...dev.docs.device.records.map(patchLibCanvas),
      ...dev.docs.footprint.records.map(patchLibCanvas),
    )
  }

  records.push(docHead({ docType: 'PCB', uuid: pcbUuid }))
  records.push({ type: 'META', id: 'META', payload: { title, parent: '', source: '', board: boardUuid, zIndex: null } })
  records.push({
    type: 'CANVAS',
    id: 'CANVAS',
    payload: {
      originX: 0,
      originY: 0,
      unit: 'mil',
      gridXSize: 5,
      gridYSize: 5,
      snapXSize: 5,
      snapYSize: 5,
      altSnapXSize: 1,
      altSnapYSize: 1,
      gridType: 'GRID',
      multiGridType: 'NONE',
      multiGridRatio: 5,
      highlightValue: 0.5,
      layerBrightness: 'NORMAL',
    },
  })
  records.push({ type: 'BOARD', id: 'BOARD', payload: { path: [['R', 0, 0, boardW, boardH, 0, 0]] } })

  let nextZ = 1
  for (const [idx, part] of design.parts.entries()) {
    const pos = placement[part.ref]
    if (!pos) throw new Error(`no placement for ${part.ref}`)
    const x = pos.x
    const y = pos.y
    const angle = pos.angle ?? 0
    const dev = getLibDevice(part.device)
    const compId = idGen()
    const pads = footprintPads(part.device)
    const pinSwapInfo: Record<string, { pinClass: string; differentialPairClass: string }> = {}
    for (const pad of pads) pinSwapInfo[`${compId}${pad.padId}`] = { pinClass: '', differentialPairClass: '' }
    records.push({
      type: 'COMPONENT',
      id: compId,
      payload: {
        partitionId: '',
        groupId: 0,
        layerId: 1,
        x,
        y,
        angle,
        attrs: {
          'Reuse Block': '',
          'Group ID': '',
          'Channel ID': `$1I${idx + 1}`,
          'Unique ID': `gge${idx + 1}`,
          DeviceName: JSON.stringify({ name: dev.deviceName, source: '', uuid: dev.deviceUuid }),
        },
        locked: false,
        zIndex: -1,
        specialColor: null,
        pinSwap: false,
        pinSwapInfo,
        footprintPrimitives: true,
      },
    })
    const attrBase = {
      partitionId: '',
      groupID: 0,
      parentId: compId,
      layerId: 3,
      keyVisible: false,
      valueVisible: false,
      fontFamily: 'default',
      fontSize: PCB_ATTR_FONT_SIZE,
      strokeWidth: 6,
      bold: 0,
      italic: 0,
      origin: 'LEFT_BOTTOM',
      angle: 0,
      reverse: false,
      expansion: 0,
      mirror: false,
      locked: false,
      specialColor: null,
    }
    records.push({
      type: 'ATTR',
      id: idGen(),
      payload: { ...attrBase, key: 'Footprint', value: dev.footprintUuid, zIndex: nextZ++, x: null, y: null },
    })
    records.push({
      type: 'ATTR',
      id: idGen(),
      payload: { ...attrBase, key: 'Device', value: dev.deviceUuid, zIndex: nextZ++, x: null, y: null },
    })
    const silk = silkTextPlacement(part.device, part.ref, part.value, pos)
    records.push({
      type: 'ATTR',
      id: idGen(),
      payload: { ...attrBase, key: 'Designator', value: part.ref, valueVisible: true, zIndex: nextZ++, x: silk.designator.x, y: silk.designator.y },
    })
    records.push({
      type: 'ATTR',
      id: idGen(),
      payload: { ...attrBase, key: 'Value', value: part.value, valueVisible: true, zIndex: nextZ++, x: silk.value.x, y: silk.value.y },
    })
    for (const pad of pads) {
      const net = part.pins[pad.padNumber] ?? ''
      records.push({
        type: 'PAD_NET',
        id: JSON.stringify(['PAD_NET', compId, pad.padNumber, pad.padId]),
        payload: { partitionId: '', padNet: net, padLen: null, propagationDelay: null, attrsMap: {} },
      })
    }
  }

  const routed = routeNets(design, placement, boardW, boardH)
  if (routed.failures.length > 0) throw new Error(`pcb routing failed: ${routed.failures.join('; ')}`)
  for (const t of routed.tracks) {
    records.push({
      type: 'LINE',
      id: idGen(),
      payload: {
        partitionId: '',
        groupId: 0,
        netName: t.net,
        layerId: t.layerId,
        startX: t.x1,
        startY: t.y1,
        endX: t.x2,
        endY: t.y2,
        width: t.width,
        locked: false,
        zIndex: -1,
      },
    })
  }
  for (const v of routed.vias) {
    records.push({
      type: 'VIA',
      id: idGen(),
      payload: {
        partitionId: '',
        groupId: 0,
        netName: v.net,
        ruleName: '',
        centerX: v.x,
        centerY: v.y,
        holeDiameter: v.hole,
        viaDiameter: v.dia,
        viaType: 'NORMAL',
        topSolderExpansion: null,
        bottomSolderExpansion: null,
        locked: false,
        unusedInnerLayers: [],
        propagationDelay: 0,
      },
    })
  }
  return records
}

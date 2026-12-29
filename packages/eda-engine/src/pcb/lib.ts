import { readFileSync } from 'node:fs'
import type { DocRecord } from '../records.ts'

export interface FootprintPad {
  padNumber: string
  padId: string
  centerX: number
  centerY: number
  width: number
  height: number
  layerId: number
}

export interface LibDeviceDocs {
  deviceName: string
  package: string
  symbolUuid: string
  deviceUuid: string
  footprintUuid: string
  docs: {
    symbol: { records: DocRecord[] }
    device: { records: DocRecord[] }
    footprint: { records: DocRecord[] }
  }
}

const RAW = JSON.parse(
  readFileSync(new URL('../lib/lib-docs.json', import.meta.url), 'utf8'),
) as { devices: Record<string, LibDeviceDocs> }

export const LIB_DEVICES: Record<string, LibDeviceDocs> = RAW.devices

export function getLibDevice(deviceKey: string): LibDeviceDocs {
  const dev = LIB_DEVICES[deviceKey]
  if (!dev) throw new Error(`device ${deviceKey} not in lib-docs`)
  return dev
}

export function footprintPads(deviceKey: string): FootprintPad[] {
  const fp = getLibDevice(deviceKey).docs.footprint.records
  const out: FootprintPad[] = []
  for (const r of fp) {
    if (r.type !== 'PAD' || r.id === undefined) continue
    const p = r.payload as Record<string, unknown>
    const dp = (p.defaultPad ?? {}) as Record<string, unknown>
    out.push({
      padNumber: String(p.num),
      padId: r.id,
      centerX: Number(p.centerX),
      centerY: Number(p.centerY),
      width: Number(dp.width ?? 0),
      height: Number(dp.height ?? 0),
      layerId: Number(p.layerId),
    })
  }
  return out
}

// lib-docs 副本缺 TCanvas 必填的 snapXSize/snapYSize（编辑器回写时省略），生成侧补齐
export function patchLibCanvas(r: DocRecord): DocRecord {
  if (r.type !== 'CANVAS' || !r.payload || typeof r.payload !== 'object') return r
  const p = r.payload as Record<string, unknown>
  if ('snapXSize' in p && 'snapYSize' in p) return r
  return {
    ...r,
    payload: { ...p, snapXSize: p.snapXSize ?? p.gridXSize, snapYSize: p.snapYSize ?? p.gridYSize },
  }
}

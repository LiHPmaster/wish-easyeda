import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const lib = JSON.parse(fs.readFileSync(path.join(HERE, '../src/lib/lib-docs.json'), 'utf8'))

const KEYS = ['USB-C-16P', 'RES-0603', 'CAP-0805', 'CAP-0603', 'TP4056', 'JST-PH-2P', 'TLC555', 'LED-0805']
const HEX16 = /^[0-9a-f]{16}$/
const SOURCE = /^[0-9a-f]{32}\|[0-9a-f]{32}$/

interface Rec {
  type: string
  id?: string
  payload: any
}

function meta(records: Rec[]): any {
  return records.find(r => r.type === 'META')?.payload
}

function pinsFromSymbol(records: Rec[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const pin of records) {
    if (pin.type !== 'PIN') continue
    const attrs = records.filter(r => r.type === 'ATTR' && r.payload?.parentId === pin.id)
    const num = attrs.find(a => a.payload.key === 'Pin Number')?.payload.value
    const name = attrs.find(a => a.payload.key === 'Pin Name')?.payload.value
    if (num !== undefined && num !== null) out[String(num)] = name === undefined || name === null ? '' : String(name)
  }
  return out
}

test('lib-docs：顶层字段与 8 个逻辑器件齐全', () => {
  assert.match(lib.lcedaVersion, /^\d+\.\d+\.\d+/)
  assert.match(lib.systemLibraryUuid, /^[0-9a-f]{32}$/)
  assert.deepEqual(Object.keys(lib.devices), KEYS)
  for (const key of KEYS) {
    const d = lib.devices[key]
    assert.equal(d.logicalKey, key)
    assert.match(d.lcsc, /^C\d+$/)
    assert.ok(typeof d.deviceName === 'string' && d.deviceName.length > 0, key)
    assert.ok(typeof d.package === 'string' && d.package.length > 0, key)
  }
})

test('lib-docs：每个器件都内嵌 SYMBOL/DEVICE/FOOTPRINT 三个文档块', () => {
  const allUuids = new Set<string>()
  for (const key of KEYS) {
    const d = lib.devices[key]
    const expected: Array<[string, string, string]> = [
      ['symbol', 'SYMBOL', d.symbolUuid],
      ['device', 'DEVICE', d.deviceUuid],
      ['footprint', 'FOOTPRINT', d.footprintUuid],
    ]
    for (const [slot, docType, uuid] of expected) {
      assert.match(uuid, HEX16, `${key}.${slot} uuid`)
      assert.ok(!allUuids.has(uuid), `duplicate uuid ${uuid}`)
      allUuids.add(uuid)
      const doc = d.docs[slot]
      assert.equal(doc.docType, docType, `${key}.${slot} docType`)
      assert.equal(doc.uuid, uuid, `${key}.${slot} doc uuid`)
      assert.ok(Array.isArray(doc.records) && doc.records.length >= 2, `${key}.${slot} records`)
      for (const r of doc.records) {
        assert.equal(typeof r.type, 'string')
        assert.ok('payload' in r)
        assert.ok(!('ticket' in r), 'DocRecord shape has no ticket')
      }
      assert.equal(doc.records[0].type, 'DOCHEAD')
      assert.equal(doc.records[0].payload.docType, docType)
      assert.equal(doc.records[0].payload.uuid, uuid)
      assert.match(meta(doc.records).source, SOURCE, `${key}.${slot} META.source`)
    }
  }
})

test('lib-docs：pins 从 SYMBOL 提取且非空，与文档一致', () => {
  for (const key of KEYS) {
    const d = lib.devices[key]
    const pins = d.pins
    assert.ok(pins && typeof pins === 'object' && Object.keys(pins).length > 0, `${key} pins`)
    assert.deepEqual(pins, pinsFromSymbol(d.docs.symbol.records), `${key} pins match SYMBOL`)
    for (const v of Object.values(pins)) assert.equal(typeof v, 'string')
  }
})

test('lib-docs：DEVICE 文档的 Symbol/Footprint 引用自洽', () => {
  for (const key of KEYS) {
    const d = lib.devices[key]
    const attrs = meta(d.docs.device.records).attributes
    assert.equal(attrs.Symbol, d.symbolUuid, key)
    assert.equal(attrs.Footprint, d.footprintUuid, key)
    assert.equal(JSON.parse(attrs.SymbolName).uuid, d.symbolUuid, key)
    assert.equal(JSON.parse(attrs.FootprintName).uuid, d.footprintUuid, key)
    assert.equal(attrs['Supplier Part'], d.lcsc, key)
  }
})

test('lib-docs：用例 1 器件关键脚位核对', () => {
  const usb = lib.devices['USB-C-16P']
  const usbNames = Object.values(usb.pins) as string[]
  for (const want of ['VBUS', 'GND', 'CC1', 'CC2']) assert.ok(usbNames.includes(want), want)
  const usbSignalPins = Object.keys(usb.pins).filter(p => p !== '0')
  assert.equal(usbSignalPins.length, 16)

  for (const key of ['RES-0603', 'CAP-0805', 'CAP-0603']) {
    assert.deepEqual(Object.keys(lib.devices[key].pins).sort(), ['1', '2'])
  }

  const tp = lib.devices['TP4056']
  assert.deepEqual(Object.keys(tp.pins).sort(), ['1', '2', '3', '4', '5', '6', '7', '8', '9'])

  const jst = lib.devices['JST-PH-2P']
  assert.ok(jst.pins['1'] && jst.pins['2'])

  const tlc = lib.devices['TLC555']
  assert.deepEqual(Object.keys(tlc.pins).sort(), ['1', '2', '3', '4', '5', '6', '7', '8'])
  assert.deepEqual(tlc.pins['1'], 'GND')
  assert.deepEqual(tlc.pins['8'], 'VDD')

  const led = lib.devices['LED-0805']
  assert.deepEqual(Object.values(led.pins).sort(), ['A', 'K'])
})

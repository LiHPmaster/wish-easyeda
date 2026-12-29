import type { BlockInstance, BlockTemplate, TemplatePart } from '../types.ts'

const R_PROG_MAX_MA = 1000

function formatOhm(ohm: number): string {
  return ohm >= 1000 ? `${ohm / 1000}k` : `${ohm}`
}

export const usbCInput: BlockTemplate = {
  type: 'usb-c-input',
  title: 'USB Type-C 5V 输入',
  ports: ['VBUS', 'GND'],
  params: {},
  build: (): TemplatePart[] => [
    { kind: 'J', value: 'USB-C-16P', device: 'USB-C-16P', footprint: 'USB-C-SMT-16P', pins: { A4: 'VBUS', A9: 'VBUS', B4: 'VBUS', B9: 'VBUS', A1: 'GND', A12: 'GND', B1: 'GND', B12: 'GND', A5: '~CC1', B5: '~CC2' } },
    { kind: 'R', value: '5.1k', device: 'RES-0603', footprint: 'R0603', pins: { '1': '~CC1', '2': 'GND' } },
    { kind: 'R', value: '5.1k', device: 'RES-0603', footprint: 'R0603', pins: { '1': '~CC2', '2': 'GND' } },
  ],
}

export const tp4056Charger: BlockTemplate = {
  type: 'tp4056-charger',
  title: 'TP4056 单节锂电充电',
  ports: ['VBUS', 'GND', 'VBAT'],
  params: { iCharge: { default: 500, unit: 'mA' } },
  build: ({ iCharge }): TemplatePart[] => {
    if (iCharge <= 0 || iCharge > R_PROG_MAX_MA) throw new Error(`iCharge out of range: ${iCharge}mA`)
    const rProg = Math.round(1200000 / iCharge)
    return [
      { kind: 'U', value: 'TP4056', device: 'TP4056', footprint: 'ESOP-8', pins: { '1': 'GND', '2': '~PROG', '3': 'GND', '4': 'VBUS', '5': 'VBAT', '8': 'VBUS', '9': 'GND' } },
      { kind: 'R', value: formatOhm(rProg), device: 'RES-0603', footprint: 'R0603', pins: { '1': '~PROG', '2': 'GND' } },
      { kind: 'C', value: '10uF', device: 'CAP-0805', footprint: 'C0805', pins: { '1': 'VBUS', '2': 'GND' } },
      { kind: 'C', value: '10uF', device: 'CAP-0805', footprint: 'C0805', pins: { '1': 'VBAT', '2': 'GND' } },
    ]
  },
}

export const battery1s: BlockTemplate = {
  type: 'battery-1s',
  title: '单节锂电池接口',
  ports: ['VBAT', 'GND'],
  params: {},
  build: (): TemplatePart[] => [
    { kind: 'J', value: 'BAT-1S', device: 'JST-PH-2P', footprint: 'JST-PH-2P', pins: { '1': 'VBAT', '2': 'GND' } },
  ],
}

export const ne555Astable: BlockTemplate = {
  type: 'ne555-astable',
  title: '555 低频振荡呼吸灯',
  ports: ['VBAT', 'GND', 'LED_IN'],
  params: {},
  build: (): TemplatePart[] => [
    { kind: 'U', value: 'TLC555', device: 'TLC555', footprint: 'SOIC-8', pins: { '1': 'GND', '2': '~TRIG', '3': '~OUT', '4': 'VBAT', '5': '~CV', '6': '~TRIG', '7': '~DISCH', '8': 'VBAT' } },
    { kind: 'R', value: '1k', device: 'RES-0603', footprint: 'R0603', pins: { '1': 'VBAT', '2': '~DISCH' } },
    { kind: 'R', value: '100k', device: 'RES-0603', footprint: 'R0603', pins: { '1': '~DISCH', '2': '~TRIG' } },
    { kind: 'C', value: '10uF', device: 'CAP-0603', footprint: 'C0603', pins: { '1': '~TRIG', '2': 'GND' } },
    { kind: 'C', value: '100nF', device: 'CAP-0603', footprint: 'C0603', pins: { '1': '~CV', '2': 'GND' } },
    { kind: 'C', value: '10uF', device: 'CAP-0603', footprint: 'C0603', pins: { '1': 'VBAT', '2': 'GND' } },
    { kind: 'R', value: '330', device: 'RES-0603', footprint: 'R0603', pins: { '1': '~OUT', '2': 'LED_IN' } },
  ],
}

export const ledIndicator: BlockTemplate = {
  type: 'led-indicator',
  title: 'LED 指示',
  ports: ['LED_IN', 'GND'],
  params: {},
  build: (): TemplatePart[] => [
    { kind: 'D', value: 'LED', device: 'LED-0805', footprint: 'LED0805', pins: { '2': 'LED_IN', '1': 'GND' } },
  ],
}

export const CASE1_TEMPLATES: Record<string, BlockTemplate> = {
  'usb-c-input': usbCInput,
  'tp4056-charger': tp4056Charger,
  'battery-1s': battery1s,
  'ne555-astable': ne555Astable,
  'led-indicator': ledIndicator,
}

export function case1(overrides: Record<string, Record<string, number>> = {}): BlockInstance[] {
  const base: BlockInstance[] = [
    { id: 'usb1', type: 'usb-c-input' },
    { id: 'chg1', type: 'tp4056-charger', params: { iCharge: 500 } },
    { id: 'bat1', type: 'battery-1s' },
    { id: 'osc1', type: 'ne555-astable' },
    { id: 'led1', type: 'led-indicator' },
  ]
  return base.map(b => (overrides[b.id] ? { ...b, params: { ...b.params, ...overrides[b.id] } } : b))
}

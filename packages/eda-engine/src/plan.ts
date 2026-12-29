import { CASE1_TEMPLATES, case1 } from './blocks/index.ts'
import { resolveDesign } from './design.ts'
import { CASE1_BOARD } from './pcb/layout.ts'

export interface PlanCard {
  design: 'case1'
  title: string
  request: string
  blocks: Array<{ id: string; type: string; title: string; params: Record<string, number> }>
  parts: Array<{ ref: string; value: string; device: string; footprint: string }>
  nets: string[]
  assumptions: string[]
  warnings: string[]
}

const TITLE = 'USB-C 5V 输入 → TP4056 充电 → 1S 锂电 → NE555 呼吸灯'

const UNSUPPORTED: Array<{ keywords: string[]; label: string }> = [
  { keywords: ['3.3v', '3v3', 'ldo', 'buck', '稳压'], label: '3.3V 稳压/电源转换' },
  { keywords: ['stm32', 'mcu', '单片机', 'esp', 'wifi', '蓝牙', '无线'], label: 'MCU/无线通信' },
  { keywords: ['i2c', 'spi', 'uart', '串口'], label: '数字接口' },
  { keywords: ['按键', '开关', 'tactile'], label: '按键输入' },
]

export function planCase1(request: string): PlanCard {
  const design = resolveDesign('case1', case1(), CASE1_TEMPLATES)
  const lower = request.toLowerCase()
  const assumptions = [
    '充电电流按默认 500mA（R_PROG=2.4kΩ）',
    '电池按单节 1S 锂电（JST-PH-2P 接口）',
    `未指定板框，按 ${CASE1_BOARD.w}×${CASE1_BOARD.h} mil 双层板布局布线`,
  ]
  const warnings: string[] = []

  if (request.trim() === '') {
    const msg = '请求未描述具体需求，默认采用用例 1 方案'
    assumptions.push(msg)
    warnings.push(msg)
  } else {
    for (const { keywords, label } of UNSUPPORTED) {
      const matched = keywords.filter(k => lower.includes(k))
      if (matched.length > 0) {
        warnings.push(`当前块模板未包含：${label}（请求含：${matched.join(' / ')}），本方案仅生成用例 1（USB-C 5V 输入 + TP4056 充电 + 1S 电池 + NE555 呼吸灯 + LED）`)
      }
    }
  }

  return {
    design: 'case1',
    title: TITLE,
    request,
    blocks: design.blocks.map(b => ({
      id: b.id,
      type: b.type,
      title: CASE1_TEMPLATES[b.type]?.title ?? b.type,
      params: { ...b.params },
    })),
    parts: design.parts.map(p => ({ ref: p.ref, value: p.value, device: p.device, footprint: p.footprint })),
    nets: Object.keys(design.nets),
    assumptions,
    warnings,
  }
}

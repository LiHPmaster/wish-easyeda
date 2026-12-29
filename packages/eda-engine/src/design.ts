import type { BlockInstance, BlockTemplate, Design, DesignPart, PinRef } from './types.ts'

export function resolveDesign(
  name: string,
  instances: BlockInstance[],
  templates: Record<string, BlockTemplate>,
): Design {
  const counters: Record<string, number> = {}
  const parts: DesignPart[] = []
  const nets: Record<string, PinRef[]> = {}
  const seen = new Set<string>()
  const blocks: Design['blocks'] = []

  for (const inst of instances) {
    if (seen.has(inst.id)) throw new Error(`duplicate block id: ${inst.id}`)
    seen.add(inst.id)
    const tpl = templates[inst.type]
    if (!tpl) throw new Error(`unknown block type: ${inst.type}`)

    const params: Record<string, number> = {}
    for (const [key, spec] of Object.entries(tpl.params)) {
      const value = inst.params?.[key] ?? spec.default
      if (!Number.isFinite(value)) throw new Error(`invalid param ${inst.id}.${key}: ${value}`)
      params[key] = value
    }
    blocks.push({ id: inst.id, type: inst.type, params })

    for (const tp of tpl.build(params)) {
      const n = (counters[tp.kind] ?? 0) + 1
      counters[tp.kind] = n
      const ref = `${tp.kind}${n}`
      const pins: Record<string, string> = {}
      for (const [pin, rawNet] of Object.entries(tp.pins)) {
        const local = rawNet.startsWith('~')
        if (!local && !tpl.ports.includes(rawNet)) {
          throw new Error(`block ${inst.type} pin ${ref}.${pin} uses undeclared port ${rawNet}`)
        }
        const net = local ? `${inst.id}_${rawNet.slice(1)}` : rawNet
        pins[pin] = net
        ;(nets[net] ??= []).push({ ref, pin })
      }
      parts.push({ ref, value: tp.value, device: tp.device, footprint: tp.footprint, lcsc: tp.lcsc, blockId: inst.id, pins })
    }
  }

  for (const [net, refs] of Object.entries(nets)) {
    if (refs.length < 2) throw new Error(`net ${net} has only ${refs.length} pin`)
  }
  return { name, blocks, parts, nets }
}

export interface PinRef {
  ref: string
  pin: string
}

export interface BlockInstance {
  id: string
  type: string
  params?: Record<string, number>
}

export interface TemplatePart {
  kind: 'J' | 'R' | 'C' | 'U' | 'D'
  value: string
  device: string
  footprint: string
  lcsc?: string
  pins: Record<string, string>
}

export interface BlockTemplate {
  type: string
  title: string
  ports: string[]
  params: Record<string, { default: number; unit: string }>
  build(params: Record<string, number>): TemplatePart[]
}

export interface DesignPart {
  ref: string
  value: string
  device: string
  footprint: string
  lcsc?: string
  blockId: string
  pins: Record<string, string>
}

export interface Design {
  name: string
  blocks: Array<{ id: string; type: string; params: Record<string, number> }>
  parts: DesignPart[]
  nets: Record<string, PinRef[]>
}

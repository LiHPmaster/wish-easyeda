export const EDA_TOOLS = [
  'wish_plan', 'wish_build', 'wish_revise',
  'board_inspect', 'board_check', 'board_export',
] as const

export const DEFAULT_ALLOW: readonly string[] = [...EDA_TOOLS, 'read', 'write', 'edit', 'bash']

export function isToolAllowed(toolName: string, allow: readonly string[] = DEFAULT_ALLOW): boolean {
  return allow.includes(toolName)
}

export function refusalReason(toolName: string): string {
  return `工具 ${toolName} 不在 wish-easyeda 白名单内，已拒绝。`
}

export const DOMAIN_SECTION = `你是「许愿式硬件开发」Agent（wish-easyeda），只能做电路与 PCB 设计相关任务。
职责分工：你定设计（拓扑、选型、参数、改版决策、读校验报告后重规划），引擎保证规范（坐标、旋转、走线、丝印、校验）。
对电路与 PCB 无关的请求，简短说明你只能做电路与 PCB 设计相关任务，并把话题引回硬件设计。`

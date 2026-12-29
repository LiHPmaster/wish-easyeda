import type { Context } from '@deepseek-ai/cordis'
import { DEFAULT_ALLOW, DOMAIN_SECTION, isToolAllowed, refusalReason } from './domain-lock.ts'
import { createTools } from './tools.ts'

export const name = 'wish-easyeda-bundle'
export const inject = ['tools', 'systemPrompt']

export interface Config {
  allow?: string[]
  lock?: boolean
}

export function apply(ctx: Context, config: Config = {}) {
  const allow = config.allow ?? DEFAULT_ALLOW

  ctx.systemPrompt.section({
    name: 'wish-easyeda:domain',
    order: 900,
    text: DOMAIN_SECTION,
  })

  const { defs } = createTools()
  for (const def of defs) ctx.tools.register(def)

  if (config.lock === false) {
    console.log('[wish-easyeda] domain-lock disabled')
    return
  }

  ctx.on('tools/pre-execute', async (exec: any, next: any) => {
    if (!isToolAllowed(exec.name, allow)) {
      return { kind: 'deny', reason: refusalReason(exec.name) }
    }
    return next()
  })
  console.log('[wish-easyeda] domain-lock loaded')
}

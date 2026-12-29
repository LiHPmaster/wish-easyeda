import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../src/index.ts'

function fakeCtx() {
  const sections: any[] = []
  const tools: any[] = []
  let pre: any
  return {
    ctx: {
      tools: { register: (d: any) => { tools.push(d); return () => {} } },
      systemPrompt: { section: (s: any) => { sections.push(s); return () => {} } },
      on: (ev: string, fn: any) => { if (ev === 'tools/pre-execute') pre = fn; return () => {} },
    },
    sections,
    tools,
    pre: (exec: any, next: () => Promise<any>) => (pre ? pre(exec, next) : next()),
  }
}

test('注册 5 个 EDA 工具', () => {
  const { ctx, tools } = fakeCtx()
  apply(ctx as any)
  assert.deepEqual(tools.map((d: any) => d.name), ['wish_plan', 'wish_build', 'board_inspect', 'board_check', 'board_export'])
})

test('lock:false 时仍注册工具', () => {
  const { ctx, tools } = fakeCtx()
  apply(ctx as any, { lock: false })
  assert.equal(tools.length, 5)
})

test('注册域提示段', () => {
  const { ctx, sections } = fakeCtx()
  apply(ctx as any)
  assert.equal(sections.length, 1)
  assert.equal(sections[0].name, 'wish-easyeda:domain')
  assert.match(sections[0].text, /wish-easyeda/)
})

test('白名单外工具被拒绝', async () => {
  const { ctx, pre } = fakeCtx()
  apply(ctx as any)
  const decision = await pre({ name: 'web_search' }, async () => ({ kind: 'allow' }))
  assert.equal(decision.kind, 'deny')
  assert.match(decision.reason, /web_search/)
})

test('白名单内工具放行并调用 next', async () => {
  const { ctx, pre } = fakeCtx()
  apply(ctx as any)
  const sentinel = { kind: 'allow' }
  const decision = await pre({ name: 'wish_plan' }, async () => sentinel)
  assert.equal(decision, sentinel)
})

test('lock:false 时不拦截', async () => {
  const { ctx, pre } = fakeCtx()
  apply(ctx as any, { lock: false })
  const sentinel = { kind: 'allow' }
  const decision = await pre({ name: 'web_search' }, async () => sentinel)
  assert.equal(decision, sentinel)
})

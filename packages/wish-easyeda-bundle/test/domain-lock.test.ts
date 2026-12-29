import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DOMAIN_SECTION, EDA_TOOLS, isToolAllowed, refusalReason } from '../src/domain-lock.ts'

test('默认白名单包含 6 个 EDA 工具', () => {
  assert.deepEqual([...EDA_TOOLS], [
    'wish_plan', 'wish_build', 'wish_revise',
    'board_inspect', 'board_check', 'board_export',
  ])
})

test('默认拒绝 EDA 域外工具', () => {
  assert.equal(isToolAllowed('web_search'), false)
  assert.equal(isToolAllowed('wish_plan'), true)
  assert.equal(isToolAllowed('wish_plan', ['board_inspect']), false)
})

test('拒绝原因带工具名', () => {
  assert.match(refusalReason('web_fetch'), /web_fetch/)
})

test('域提示段包含产品身份与范围限制', () => {
  assert.match(DOMAIN_SECTION, /wish-easyeda/)
  assert.match(DOMAIN_SECTION, /只能/)
})

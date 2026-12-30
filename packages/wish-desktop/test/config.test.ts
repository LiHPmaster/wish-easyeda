import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appHome, loadConfig, sanitizeConfig, saveConfig, validateModelConfig } from '../src/config.ts'

function tempHome(): string {
  return mkdtempSync(join(tmpdir(), 'wish-desktop-config-'))
}

test('appHome 优先使用 WISH_EASYEDA_HOME', () => {
  const prev = process.env.WISH_EASYEDA_HOME
  try {
    process.env.WISH_EASYEDA_HOME = 'C:/tmp/custom-wish-home'
    assert.equal(appHome(), 'C:/tmp/custom-wish-home')
  } finally {
    if (prev === undefined) delete process.env.WISH_EASYEDA_HOME
    else process.env.WISH_EASYEDA_HOME = prev
  }
})

test('validateModelConfig 校验格式、URL、模型名与 Key', () => {
  const noKey = validateModelConfig({ format: 'openai', baseURL: 'https://api.example.com/v1', apiKey: '', model: 'gpt-4o-mini' })
  assert.equal(noKey.ok, false)
  if (!noKey.ok) assert.match(noKey.error, /API Key/)

  const badFormat = validateModelConfig({ format: 'gemini', baseURL: 'https://x.test', apiKey: 'k', model: 'm' })
  assert.equal(badFormat.ok, false)

  const badUrl = validateModelConfig({ format: 'anthropic', baseURL: 'ftp://x.test', apiKey: 'k', model: 'm' })
  assert.equal(badUrl.ok, false)
  if (!badUrl.ok) assert.match(badUrl.error, /http/)

  const badModel = validateModelConfig({ format: 'openai', baseURL: 'https://x.test/v1', apiKey: 'k', model: '  ' })
  assert.equal(badModel.ok, false)

  const ok = validateModelConfig({ format: 'anthropic', baseURL: ' https://api.anthropic.com/v1 ', apiKey: ' sk-ant ', model: ' claude-sonnet-4-5 ' })
  assert.equal(ok.ok, true)
  if (ok.ok) {
    assert.deepEqual(ok.config, {
      format: 'anthropic',
      baseURL: 'https://api.anthropic.com/v1',
      apiKey: 'sk-ant',
      model: 'claude-sonnet-4-5',
      onboarded: true,
    })
  }
})

test('validateModelConfig 空 Key 沿用已有 Key', () => {
  const existing = {
    format: 'openai' as const,
    baseURL: 'https://old.test/v1',
    apiKey: 'sk-existing',
    model: 'old-model',
    onboarded: true,
  }
  const res = validateModelConfig({ format: 'openai', baseURL: 'https://new.test/v1', apiKey: '', model: 'new-model' }, existing)
  assert.equal(res.ok, true)
  if (res.ok) {
    assert.equal(res.config.apiKey, 'sk-existing')
    assert.equal(res.config.baseURL, 'https://new.test/v1')
    assert.equal(res.config.model, 'new-model')
    assert.equal(res.config.onboarded, true)
  }
})

test('saveConfig / loadConfig 读写与脱敏', () => {
  const home = tempHome()
  try {
    assert.equal(loadConfig(home), null)
    const cfg = {
      format: 'openai' as const,
      baseURL: 'https://api.example.com/v1',
      apiKey: 'sk-secret-value',
      model: 'gpt-4o-mini',
      onboarded: true,
    }
    saveConfig(cfg, home)
    assert.ok(existsSync(join(home, 'config.json')))
    assert.deepEqual(loadConfig(home), cfg)
    const raw = readFileSync(join(home, 'config.json'), 'utf8')
    assert.match(raw, /sk-secret-value/)

    const sanitized = sanitizeConfig(cfg)
    assert.deepEqual(sanitized, {
      format: 'openai',
      baseURL: 'https://api.example.com/v1',
      model: 'gpt-4o-mini',
      onboarded: true,
      hasApiKey: true,
    })
    assert.equal('apiKey' in sanitized, false)
    assert.equal(JSON.stringify(sanitized).includes('sk-secret-value'), false)

    assert.deepEqual(sanitizeConfig(null), null)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

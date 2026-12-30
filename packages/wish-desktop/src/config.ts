import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export type ModelFormat = 'openai' | 'anthropic'

export interface ModelConfig {
  format: ModelFormat
  baseURL: string
  apiKey: string
  model: string
  onboarded: boolean
}

export interface SanitizedConfig {
  format: ModelFormat
  baseURL: string
  model: string
  onboarded: boolean
  hasApiKey: boolean
}

export interface ModelConfigInput {
  format?: unknown
  baseURL?: unknown
  apiKey?: unknown
  model?: unknown
}

export const DEFAULT_BASE_URLS: Record<ModelFormat, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
}

export function appHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.WISH_EASYEDA_HOME || join(homedir(), '.wish-easyeda')
}

export function configPath(home: string = appHome()): string {
  return join(home, 'config.json')
}

export function loadConfig(home: string = appHome()): ModelConfig | null {
  const file = configPath(home)
  if (!existsSync(file)) return null
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<ModelConfig>
    if (parsed.format !== 'openai' && parsed.format !== 'anthropic') return null
    if (typeof parsed.baseURL !== 'string' || typeof parsed.apiKey !== 'string' || typeof parsed.model !== 'string') return null
    return {
      format: parsed.format,
      baseURL: parsed.baseURL,
      apiKey: parsed.apiKey,
      model: parsed.model,
      onboarded: parsed.onboarded === true,
    }
  } catch {
    return null
  }
}

export function saveConfig(cfg: ModelConfig, home: string = appHome()): void {
  mkdirSync(home, { recursive: true })
  const file = configPath(home)
  writeFileSync(file, JSON.stringify(cfg, null, 2), { encoding: 'utf8', mode: 0o600 })
  try {
    chmodSync(file, 0o600)
  } catch { /* Windows 不完全支持 POSIX 权限 */ }
}

export function sanitizeConfig(cfg: ModelConfig | null): SanitizedConfig | null {
  if (!cfg) return null
  return {
    format: cfg.format,
    baseURL: cfg.baseURL,
    model: cfg.model,
    onboarded: cfg.onboarded,
    hasApiKey: cfg.apiKey.length > 0,
  }
}

export type ValidateResult = { ok: true; config: ModelConfig } | { ok: false; error: string }

export function validateModelConfig(input: ModelConfigInput, existing: ModelConfig | null = null): ValidateResult {
  const { format, baseURL, apiKey, model } = input
  if (format !== 'openai' && format !== 'anthropic') {
    return { ok: false, error: '接口格式仅支持 OpenAI 兼容或 Anthropic 兼容。' }
  }
  if (typeof baseURL !== 'string' || !/^https?:\/\/\S+$/i.test(baseURL.trim())) {
    return { ok: false, error: '接口地址需以 http:// 或 https:// 开头。' }
  }
  if (typeof model !== 'string' || model.trim().length === 0) {
    return { ok: false, error: '请填写模型名。' }
  }
  const inputKey = typeof apiKey === 'string' ? apiKey.trim() : ''
  const key = inputKey.length > 0 ? inputKey : existing?.apiKey ?? ''
  if (key.length === 0) {
    return { ok: false, error: '请填写 API Key。' }
  }
  return {
    ok: true,
    config: {
      format,
      baseURL: baseURL.trim(),
      apiKey: key,
      model: model.trim(),
      onboarded: true,
    },
  }
}

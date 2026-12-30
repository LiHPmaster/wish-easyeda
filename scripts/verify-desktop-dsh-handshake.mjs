import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DshSdkClient, ensureProfile, writeModelPatch } from '../packages/wish-desktop/src/dsh.ts'

const home = mkdtempSync(join(tmpdir(), 'wish-verify-dsh-'))
const dshHome = join(home, 'dsh-home')
const workspace = join(home, 'workspace')
const patchFile = join(dshHome, 'model.patch.yml')
const apiKey = 'sk-handshake-fake'
let client
try {
  mkdirSync(workspace, { recursive: true })
  const profile = await ensureProfile(dshHome)
  writeModelPatch(patchFile, {
    format: 'openai',
    baseURL: 'http://127.0.0.1:9/v1',
    apiKey,
    model: 'handshake-model',
    onboarded: true,
  })
  assert.equal(readFileSync(patchFile, 'utf8').includes(apiKey), false, 'patch 文件不得包含 API Key')

  client = new DshSdkClient()
  client.start({ homeDshDir: dshHome, patchFile, apiKey, cwd: workspace })
  const init = await client.initialize({ cwd: workspace, provider: 'wish-model', model: 'handshake-model' })
  assert.equal(init?.serverInfo?.name, 'deepseek-harness-sdk-runtime')
  console.log(`DSH_HANDSHAKE serverInfo=${init.serverInfo.name}@${init.serverInfo.version} profileCreated=${profile.created} bundleAdded=${profile.added}`)
  await client.shutdown()
  client = null
  console.log('VERIFY_DESKTOP_DSH_OK')
} finally {
  if (client) {
    try { await client.kill() } catch { /* ignore */ }
  }
  rmSync(home, { recursive: true, force: true })
}

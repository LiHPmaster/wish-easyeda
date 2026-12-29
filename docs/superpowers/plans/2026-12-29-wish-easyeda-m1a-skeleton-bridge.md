# M1a 骨架、最小 DSH 组合包与 EDA 桥接 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 交付一个能启动的 wish-easyeda 产品骨架：MIT 许可仓库、可装入 DSH profile 的最小组合包（域锁定白名单 + 提示段）、`eda-bridge` 的 lceda-pro 探测/命令封装。

**Architecture:** 根目录是 npm workspaces monorepo；`packages/wish-easyeda-bundle` 是纯 ESM TypeScript 的 DSH 组合包（`dsh.bundle.patch` → `cordis.patch.yml`），通过 `tools/pre-execute` 做域白名单拒绝、`systemPrompt.section` 注入产品规则；`packages/eda-bridge` 用 `node:child_process` 封装 `lceda-pro` 探测与调用，runner 可注入便于单测。Node 24 原生执行 `.ts`，无构建步骤，测试用 `node --test`。

**Tech Stack:** Node.js 24（原生 TS type stripping）、`node:test`、npm workspaces、`@deepseek-ai/dsh@0.4.0-rc.1`、嘉立创EDA专业版 CLI（`lceda-pro` 4.1.70+）。

**Spec:** `docs/superpowers/specs/2026-12-29-wish-easyeda-design.md`（本计划只覆盖其中 §2.2、§2.3、§3 eda-bridge、§5.7 测试分层、§9.1 许可、§12 W1 的第一段；引擎/DOCHEAD/看板/bench 由后续计划覆盖）。

## Global Constraints

- DSH 内核不改、不 fork，只用官方文档化扩展点（bundle / `tools/pre-execute` / `systemPrompt.section` / 后续 slots、permissionPresets）。
- 仓库许可 MIT；`THIRD_PARTY_NOTICES.md` 保留 DSH 的 MIT 原文与版权行 `Copyright (c) 2026 DeepSeek`。
- 模型可见 EDA 工具名固定为 6 个：`wish_plan`、`wish_build`、`wish_revise`、`board_inspect`、`board_check`、`board_export`。
- 域锁定默认开启（白名单外的工具一律 `{kind:'deny'}`）。
- 测试不调用真实大模型；外部进程用注入的假 runner。
- 每次提交后 `main` 可运行 `npm test`；提交信息用中文或 conventional 前缀。
- 代码注释只在“为什么”不自明时写一行。

---

### Task 1: 仓库骨架与许可

**Files:**
- Create: `LICENSE`
- Create: `THIRD_PARTY_NOTICES.md`
- Create: `README.md`
- Create: `package.json`
- Modify: `.gitignore`

**Interfaces:**
- Produces: 根 `package.json` 的 npm scripts：`test`（`node --test "packages/*/test/*.test.ts"`）；workspaces `packages/*`。

- [ ] **Step 1: 写 LICENSE（MIT）**

`LICENSE`：

```text
MIT License

Copyright (c) 2026 LiHPmaster

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

- [ ] **Step 2: 写 THIRD_PARTY_NOTICES.md**

```markdown
# Third-Party Notices

## DeepSeek Harness (dsh)

本项目的运行时宿主为 DeepSeek Harness（https://github.com/deepseek-ai/deepseek-harness），
未修改其源码，仅通过官方扩展点加载组合包。

MIT License

Copyright (c) 2026 DeepSeek

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## easyeda-cli-skill

设计阶段参考了 https://github.com/easyeda/easyeda-cli-skill 的文档（Apache-2.0），未复制其代码。
```

- [ ] **Step 3: 写 README.md（v0.1 骨架）**

```markdown
# wish-easyeda

#嘉立创EDA AI生态热身赛

许愿式硬件开发 Agent：一句话 → 规范原理图 + PCB + BOM/制造文件，自然语言增量改版。

- 基于 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（MIT）的组合包产品，内核未修改。
- 当前状态：M1 开发中，已可安装域锁定骨架并探测本机嘉立创EDA专业版。

## 环境

- Node.js 24（原生运行 TypeScript）
- 嘉立创EDA专业版桌面客户端 4.1.70+（`lceda-pro` 在 PATH 中）

## 开发

```sh
npm install
npm test
```

设计文档：`docs/superpowers/specs/2026-12-29-wish-easyeda-design.md`

## License

MIT，见 `LICENSE` 与 `THIRD_PARTY_NOTICES.md`。
```

- [ ] **Step 4: 写根 package.json 并补充 .gitignore**

`package.json`：

```json
{
  "name": "wish-easyeda",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "workspaces": ["packages/*"],
  "scripts": {
    "test": "node --test \"packages/*/test/*.test.ts\""
  },
  "devDependencies": {
    "@deepseek-ai/dsh": "0.4.0-rc.1"
  }
}
```

`.gitignore` 追加一行：

```text
*.tgz
```

- [ ] **Step 5: 提交**

```bash
git add LICENSE THIRD_PARTY_NOTICES.md README.md package.json .gitignore
git commit -m "chore: 初始化仓库骨架与 MIT 许可"
```

---

### Task 2: 域锁定策略模块

**Files:**
- Create: `packages/wish-easyeda-bundle/src/domain-lock.ts`
- Create: `packages/wish-easyeda-bundle/test/domain-lock.test.ts`

**Interfaces:**
- Produces: `EDA_TOOLS: readonly string[]`、`DEFAULT_ALLOW: readonly string[]`、`DOMAIN_SECTION: string`、`isToolAllowed(toolName: string, allow?: readonly string[]): boolean`、`refusalReason(toolName: string): string`。Task 3 的插件入口依赖这些导出。

- [ ] **Step 1: 写失败测试**

`packages/wish-easyeda-bundle/test/domain-lock.test.ts`：

```ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_ALLOW, DOMAIN_SECTION, EDA_TOOLS, isToolAllowed, refusalReason } from '../src/domain-lock.ts'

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
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test "packages/*/test/*.test.ts"`
Expected: FAIL，`Cannot find module '../src/domain-lock.ts'`。

- [ ] **Step 3: 写实现**

`packages/wish-easyeda-bundle/src/domain-lock.ts`：

```ts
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
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test "packages/*/test/*.test.ts"`
Expected: PASS（4 个测试）。

- [ ] **Step 5: 提交**

```bash
git add packages/wish-easyeda-bundle/src/domain-lock.ts packages/wish-easyeda-bundle/test/domain-lock.test.ts
git commit -m "feat(domain-lock): 工具白名单与域提示段"
```

---

### Task 3: 最小 DSH 组合包插件（提示段 + pre-execute 门禁）

**Files:**
- Create: `packages/wish-easyeda-bundle/package.json`
- Create: `packages/wish-easyeda-bundle/cordis.patch.yml`
- Create: `packages/wish-easyeda-bundle/src/index.ts`
- Create: `packages/wish-easyeda-bundle/test/index.test.ts`

**Interfaces:**
- Consumes: Task 2 的 `DEFAULT_ALLOW`、`DOMAIN_SECTION`、`isToolAllowed`、`refusalReason`。
- Produces: 插件 `apply(ctx, config?)`，`name = 'wish-easyeda-bundle'`，`inject = ['tools', 'systemPrompt']`；`Config = { allow?: string[]; lock?: boolean }`。

- [ ] **Step 1: 写失败测试**

`packages/wish-easyeda-bundle/test/index.test.ts`：

```ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../src/index.ts'

function fakeCtx() {
  const sections: any[] = []
  let pre: any
  return {
    ctx: {
      systemPrompt: { section: (s: any) => { sections.push(s); return () => {} } },
      on: (ev: string, fn: any) => { if (ev === 'tools/pre-execute') pre = fn; return () => {} },
    },
    sections,
    pre: (exec: any, next: () => Promise<any>) => pre(exec, next),
  }
}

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
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test "packages/*/test/*.test.ts"`
Expected: FAIL，`Cannot find module '../src/index.ts'`。

- [ ] **Step 3: 写包清单与 patch**

`packages/wish-easyeda-bundle/package.json`：

```json
{
  "name": "wish-easyeda-bundle",
  "version": "0.1.0",
  "type": "module",
  "main": "src/index.ts",
  "files": ["src", "cordis.patch.yml"],
  "dsh": { "bundle": { "patch": "./cordis.patch.yml" } },
  "engines": { "dsh": ">=0.4.0-rc.1 <0.5.0" }
}
```

`packages/wish-easyeda-bundle/cordis.patch.yml`：

```yaml
- insert:
    - id: wish-easyeda-domain-lock
      name: wish-easyeda-bundle
```

- [ ] **Step 4: 写插件入口**

`packages/wish-easyeda-bundle/src/index.ts`：

```ts
import type { Context } from '@deepseek-ai/cordis'
import { DEFAULT_ALLOW, DOMAIN_SECTION, isToolAllowed, refusalReason } from './domain-lock.ts'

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
```

- [ ] **Step 5: 运行测试确认通过**

Run: `node --test "packages/*/test/*.test.ts"`
Expected: 8 个测试全部 PASS。

- [ ] **Step 6: 提交**

```bash
git add packages/wish-easyeda-bundle
git commit -m "feat(bundle): 最小 DSH 组合包与域锁定门禁"
```

---

### Task 4: eda-bridge 探测与命令封装

**Files:**
- Create: `packages/eda-bridge/package.json`
- Create: `packages/eda-bridge/src/detect.ts`
- Create: `packages/eda-bridge/src/run.ts`
- Create: `packages/eda-bridge/test/detect.test.ts`
- Create: `packages/eda-bridge/test/run.test.ts`

**Interfaces:**
- Produces: `parseHelp(text): {version?: string; edition?: 'lceda-pro'|'easyeda-pro'}`、`detectLceda(opts?): Promise<LcedaInfo>`（`LcedaInfo = {ok: boolean; bin: string; version?: string; edition?: string; error?: string}`）、`execRunner`、`runLceda(bin, args, opts?): Promise<RunResult>`（`RunResult = {code: number; stdout: string; stderr: string; timedOut: boolean}`）。后续桥接任务依赖这些签名。

- [ ] **Step 1: 写失败测试**

`packages/eda-bridge/test/detect.test.ts`：

```ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { detectLceda, parseHelp } from '../src/detect.ts'

const HELP = `JLCEDA Pro 4.1.140.8cc86230

Usage:
  lceda-pro <command> [options]
`

test('解析 lceda-pro 帮助版本行', () => {
  assert.deepEqual(parseHelp(HELP), { edition: 'lceda-pro', version: '4.1.140.8cc86230' })
})

test('识别国际版', () => {
  assert.deepEqual(parseHelp('EasyEDA Pro 4.1.118\n'), { edition: 'easyeda-pro', version: '4.1.118' })
})

test('无法识别的帮助文本返回空对象', () => {
  assert.deepEqual(parseHelp('whatever'), {})
})

test('优先使用 WISH_LCEDA_BIN，失败后尝试 lceda-pro', async () => {
  const calls: string[] = []
  const info = await detectLceda({
    env: { WISH_LCEDA_BIN: 'custom-bin' } as any,
    execHelp: async (bin) => {
      calls.push(bin)
      if (bin === 'custom-bin') throw new Error('not found')
      return HELP
    },
  })
  assert.equal(info.ok, true)
  assert.equal(info.bin, 'lceda-pro')
  assert.equal(info.version, '4.1.140.8cc86230')
  assert.deepEqual(calls, ['custom-bin', 'lceda-pro'])
})

test('全部候选失败返回 ok:false 与错误信息', async () => {
  const info = await detectLceda({
    env: {} as any,
    execHelp: async (bin) => { throw new Error(`${bin} missing`) },
  })
  assert.equal(info.ok, false)
  assert.match(info.error ?? '', /lceda-pro/)
})
```

`packages/eda-bridge/test/run.test.ts`：

```ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runLceda } from '../src/run.ts'

test('runLceda 传递参数与默认超时给 runner', async () => {
  const calls: any[] = []
  const res = await runLceda('lceda-pro', ['--help'], {
    runner: async (bin, args, timeoutMs) => {
      calls.push({ bin, args, timeoutMs })
      return { code: 0, stdout: 'ok', stderr: '', timedOut: false }
    },
  })
  assert.equal(res.stdout, 'ok')
  assert.deepEqual(calls, [{ bin: 'lceda-pro', args: ['--help'], timeoutMs: 120000 }])
})

test('runLceda 透传自定义超时', async () => {
  let seen = 0
  await runLceda('lceda-pro', ['doctor'], {
    timeoutMs: 5000,
    runner: async (_b, _a, timeoutMs) => { seen = timeoutMs; return { code: 0, stdout: '', stderr: '', timedOut: false } },
  })
  assert.equal(seen, 5000)
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test "packages/*/test/*.test.ts"`
Expected: FAIL，`Cannot find module '../src/detect.ts'`。

- [ ] **Step 3: 写包清单与实现**

`packages/eda-bridge/package.json`：

```json
{
  "name": "eda-bridge",
  "version": "0.1.0",
  "type": "module",
  "main": "src/index.ts"
}
```

`packages/eda-bridge/src/detect.ts`：

```ts
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

export interface LcedaInfo {
  ok: boolean
  bin: string
  version?: string
  edition?: 'lceda-pro' | 'easyeda-pro'
  error?: string
}

export type ExecHelp = (bin: string) => Promise<string>

const exec = promisify(execFile)

export const defaultExecHelp: ExecHelp = async (bin) => {
  const { stdout } = await exec(bin, ['--help'], { timeout: 20000, windowsHide: true })
  return stdout
}

export function parseHelp(text: string): { version?: string; edition?: 'lceda-pro' | 'easyeda-pro' } {
  const m = text.match(/^(JLCEDA Pro|EasyEDA Pro)\s+(\S+)/m)
  if (!m) return {}
  return {
    edition: m[1].startsWith('JLCEDA') ? 'lceda-pro' : 'easyeda-pro',
    version: m[2],
  }
}

export async function detectLceda(opts: { env?: NodeJS.ProcessEnv; execHelp?: ExecHelp } = {}): Promise<LcedaInfo> {
  const env = opts.env ?? process.env
  const execHelp = opts.execHelp ?? defaultExecHelp
  const candidates = [env.WISH_LCEDA_BIN, 'lceda-pro', 'easyeda-pro'].filter((x): x is string => Boolean(x))
  const errors: string[] = []
  for (const bin of candidates) {
    try {
      const parsed = parseHelp(await execHelp(bin))
      if (parsed.version) return { ok: true, bin, ...parsed }
      errors.push(`${bin}: 未识别版本行`)
    } catch (err) {
      errors.push(`${bin}: ${(err as Error).message}`)
    }
  }
  return { ok: false, bin: candidates[0] ?? 'lceda-pro', error: errors.join('; ') }
}
```

`packages/eda-bridge/src/run.ts`：

```ts
import { execFile } from 'node:child_process'

export interface RunResult {
  code: number
  stdout: string
  stderr: string
  timedOut: boolean
}

export type Runner = (bin: string, args: string[], timeoutMs: number) => Promise<RunResult>

export const execRunner: Runner = (bin, args, timeoutMs) => new Promise((resolve) => {
  execFile(bin, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
    const e = err as (NodeJS.ErrnoException & { killed?: boolean; signal?: string }) | null
    resolve({
      code: e && typeof e.code === 'number' ? e.code : e ? 1 : 0,
      stdout: String(stdout),
      stderr: String(stderr || (e ? e.message : '')),
      timedOut: Boolean(e && (e.killed || e.signal === 'SIGTERM')),
    })
  })
})

export async function runLceda(
  bin: string,
  args: string[],
  opts: { timeoutMs?: number; runner?: Runner } = {},
): Promise<RunResult> {
  return (opts.runner ?? execRunner)(bin, args, opts.timeoutMs ?? 120000)
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test "packages/*/test/*.test.ts"`
Expected: 15 个测试全部 PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/eda-bridge
git commit -m "feat(eda-bridge): lceda-pro 探测与命令封装"
```

---

### Task 5: 启动器、profile 安装与真实启动冒烟

**Files:**
- Create: `bin/wish-easyeda.mjs`
- Modify: `package.json`（加 `bin`、`start` 脚本）
- Modify: `README.md`（写真实启动命令）

**Interfaces:**
- Consumes: Task 3 的 `wish-easyeda-bundle` 包（`dsh plugin add ./packages/wish-easyeda-bundle`）、Task 4 的 `detectLceda`（仅在冒烟说明中使用）。
- Produces: `npm start -- --no-open --port 3081` 等价于 `dsh --profile wish-easyeda ...`。

- [ ] **Step 1: 写启动器**

`bin/wish-easyeda.mjs`：

```js
#!/usr/bin/env node
import { spawn } from 'node:child_process'

const child = spawn('dsh', ['--profile', 'wish-easyeda', ...process.argv.slice(2)], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
})
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
```

- [ ] **Step 2: 更新根 package.json**

在根 `package.json` 增加：

```json
"bin": { "wish-easyeda": "./bin/wish-easyeda.mjs" },
```

并在 `scripts` 增加：

```json
"start": "wish-easyeda"
```

完整 `scripts` 段：

```json
"scripts": {
  "start": "wish-easyeda",
  "test": "node --test \"packages/*/test/*.test.ts\""
}
```

- [ ] **Step 3: 安装依赖并确认 pnpm 可用**

Run:

```sh
npm install
pnpm --version || npm i -g pnpm
```

Expected: `node_modules/.bin/dsh` 存在；`pnpm --version` 输出 10+ 或安装成功。若 `@deepseek-ai/dsh` 因 engines（要求 Node ^24.22.3）拒绝安装，先执行 `npm i -g n` 不必要——改在 `.npmrc` 加 `engine-strict=false` 后重试（npm 默认只警告）。

- [ ] **Step 4: 初始化 web 模板 profile 并装入我们的组合包**

Run:

```sh
npx dsh --profile wish-easyeda --from-default-profile web --help
npx dsh plugin --profile wish-easyeda add ./packages/wish-easyeda-bundle
```

Expected: 第一条重置 profile 并打印 web 应用帮助后退出；第二条把 `wish-easyeda-bundle` 写入 `$DSH_HOME/profiles/wish-easyeda/package.json` 的 `dsh.profile.bundles`。

- [ ] **Step 5: 验证配置层包含我们的插件**

Run:

```sh
npx dsh --profile wish-easyeda --dump-config | grep -n -A3 wish-easyeda-bundle
```

Expected: 输出包含 `id: wish-easyeda-domain-lock` 与 `name: wish-easyeda-bundle` 的行，注释标明来自 `cordis.patch.yml`。

- [ ] **Step 6: 启动冒烟**

Run（后台执行，记住 PID，验证后关闭）：

```sh
npx dsh --profile wish-easyeda --no-open --port 3081 > /tmp/wish-easyeda-smoke.log 2>&1 &
sleep 8
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:3081
grep -n "wish-easyeda" /tmp/wish-easyeda-smoke.log
```

Expected: HTTP 200；日志出现 `[wish-easyeda] domain-lock loaded`。若启动报插件加载错误，检查 `src/index.ts` 中 `inject` 的服务名是否与 `--dump-config` 输出的服务名一致（在 `node_modules/@deepseek-ai` 中 grep `systemPrompt` 确认），修正后重跑。

- [ ] **Step 7: 验证 bridge 探测真实客户端**

Run:

```sh
node -e "import('./packages/eda-bridge/src/detect.ts').then(m=>m.detectLceda()).then(r=>console.log(JSON.stringify(r)))"
```

Expected: `{"ok":true,"bin":"lceda-pro","edition":"lceda-pro","version":"4.1.140..."}`（版本号以本机为准）。

- [ ] **Step 8: 更新 README 的运行段**

把 `README.md` 的「开发」段替换为：

```markdown
## 安装与启动

```sh
npm install
npx dsh --profile wish-easyeda --from-default-profile web --help
npx dsh plugin --profile wish-easyeda add ./packages/wish-easyeda-bundle
npm start -- --no-open --port 3081
```

浏览器打开 http://127.0.0.1:3081 。首次使用需在 DSH 设置页填 DeepSeek API Key。

## 开发

```sh
npm test
```
```

- [ ] **Step 9: 提交**

```bash
git add bin/wish-easyeda.mjs package.json README.md
git commit -m "feat(cli): 启动器与 profile 安装说明"
```

---

## 计划自审

- 规格覆盖：§2.3 域锁定（提示段 + 白名单拒绝；权限预设留给后续计划）、§2.2 组合包/启动器（M1a 最小版）、§3 eda-bridge（探测 + 运行封装；会话管理留给 M1b）、§9.1 许可（完整）。
- 后续计划（本计划不含）：eda-engine（IR/块模板/原理图与 PCB/DOCHEAD/校验/修复）、桥的会话与回读、看板 client slot、6 个 `wish_*` 工具、权限预设、改版、bench。
- 类型一致性：`isToolAllowed`、`refusalReason`、`DOMAIN_SECTION`、`detectLceda`、`runLceda` 在任务间引用名一致。
- 已知待实测点（Task 5 步骤 6 会验证）：DSH 服务名 `systemPrompt`、`.ts` 入口能否被 DSH loader 直接加载、`--from-default-profile web` 后 `--no-open --port` 是否被 web 应用接受。


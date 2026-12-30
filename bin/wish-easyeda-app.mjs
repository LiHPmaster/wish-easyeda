#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SERVER_TS = join(ROOT, 'packages', 'wish-desktop', 'src', 'server.ts')

export function parseLauncherArgs(argv) {
  const opts = { port: 3210, printUrl: false, noWindow: false, help: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--port' && argv[i + 1] !== undefined) opts.port = Number(argv[++i])
    else if (a.startsWith('--port=')) opts.port = Number(a.slice('--port='.length))
    else if (a === '--print-url') opts.printUrl = true
    else if (a === '--no-window') opts.noWindow = true
    else if (a === '--help' || a === '-h') opts.help = true
  }
  if (!Number.isFinite(opts.port) || opts.port < 1 || opts.port > 65535) opts.port = 3210
  return opts
}

export function browserCandidates(platform = process.platform, env = process.env) {
  if (platform !== 'win32') {
    return platform === 'darwin'
      ? [
          '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        ]
      : ['/usr/bin/microsoft-edge', '/usr/bin/google-chrome', '/usr/bin/chromium']
  }
  const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
  const pf = env.ProgramFiles || 'C:\\Program Files'
  const local = env.LOCALAPPDATA || join(env.USERPROFILE || '', 'AppData', 'Local')
  return [
    join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    join(local, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ]
}

export function findBrowser(platform = process.platform, env = process.env, exists = existsSync) {
  for (const candidate of browserCandidates(platform, env)) {
    if (exists(candidate)) return candidate
  }
  return null
}

export function isPortFree(port, host = '127.0.0.1') {
  return new Promise((resolvePort) => {
    const srv = createServer()
    srv.once('error', () => resolvePort(false))
    srv.listen(port, host, () => {
      srv.close(() => resolvePort(true))
    })
  })
}

export async function pickAvailablePort(startPort, isFree = isPortFree) {
  for (let port = startPort; port < startPort + 50; port++) {
    if (await isFree(port)) return port
  }
  return null
}

async function waitForServer(url, child, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs
  let exited = false
  child?.once('exit', () => { exited = true })
  while (Date.now() < deadline) {
    if (exited) throw new Error('本机服务启动失败：进程提前退出')
    try {
      const res = await fetch(`${url}/api/status`)
      if (res.ok) return
    } catch { /* retry */ }
    await new Promise(r => setTimeout(r, 150))
  }
  throw new Error('本机服务启动超时')
}

function openDefaultBrowser(url) {
  if (process.platform === 'win32') {
    spawn('cmd', ['/c', 'start', '', url], { stdio: 'ignore', detached: true, windowsHide: true }).unref()
  } else if (process.platform === 'darwin') {
    spawn('open', [url], { stdio: 'ignore', detached: true }).unref()
  } else {
    spawn('xdg-open', [url], { stdio: 'ignore', detached: true }).unref()
  }
}

async function main() {
  const opts = parseLauncherArgs(process.argv.slice(2))
  if (opts.help) {
    console.log('用法: wish-easyeda-app [--port 3210] [--no-window] [--print-url]')
    return
  }
  const home = process.env.WISH_EASYEDA_HOME || join(homedir(), '.wish-easyeda')
  mkdirSync(home, { recursive: true })
  const port = await pickAvailablePort(opts.port)
  if (!port) throw new Error('未找到可用的本机端口')
  const url = `http://127.0.0.1:${port}`

  const server = spawn(process.execPath, [SERVER_TS, '--port', String(port)], {
    cwd: ROOT,
    env: { ...process.env, WISH_EASYEDA_HOME: home },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let closing = false
  let browser = null
  const cleanup = () => {
    if (closing) return
    closing = true
    try { browser?.kill() } catch { /* ignore */ }
    try { server.kill() } catch { /* ignore */ }
  }
  process.on('SIGINT', () => { cleanup(); process.exit(0) })
  process.on('SIGTERM', () => { cleanup(); process.exit(0) })
  server.stdout.setEncoding('utf8')
  server.stderr.setEncoding('utf8')
  server.stdout.on('data', (d) => {
    const line = String(d).trim()
    if (line && !opts.printUrl) console.log(line)
  })
  server.stderr.on('data', (d) => {
    const line = String(d).trim()
    if (line && !opts.printUrl) console.error(line)
  })

  try {
    await waitForServer(url, server)
  } catch (err) {
    cleanup()
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
    return
  }

  if (opts.printUrl) {
    console.log(url)
    cleanup()
    process.exit(0)
    return
  }
  if (opts.noWindow) {
    console.log(`许愿式硬件开发已启动：${url}`)
    console.log('按 Ctrl+C 退出。')
    return
  }

  const browserPath = findBrowser()
  if (!browserPath) {
    console.log(`许愿式硬件开发已启动：${url}`)
    console.log('未找到本机 Edge/Chrome，已尝试用默认浏览器打开，也可手动复制上方地址。')
    openDefaultBrowser(url)
    return
  }
  browser = spawn(browserPath, [
    `--app=${url}`,
    '--window-size=1360,860',
    `--user-data-dir=${join(home, 'window')}`,
    '--no-first-run',
    '--no-default-browser-check',
  ], { stdio: 'ignore' })
  browser.on('error', (err) => {
    console.error(`无法打开独立窗口：${err.message}`)
    console.log(`可手动在浏览器打开：${url}`)
    openDefaultBrowser(url)
  })
  browser.on('exit', () => {
    cleanup()
    process.exit(0)
  })
  server.on('exit', (code) => {
    if (!closing) {
      console.error(`本机服务已退出（退出码 ${code ?? '未知'}）`)
      cleanup()
      process.exit(code ?? 1)
    }
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  })
}

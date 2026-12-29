#!/usr/bin/env node
import { spawn } from 'node:child_process'

const child = spawn('dsh', ['--profile', 'wish-easyeda', ...process.argv.slice(2)], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
})
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))

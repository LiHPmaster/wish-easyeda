import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateSync } from 'node:zlib'
import { CASE1_BOARD } from '../packages/eda-engine/src/pcb/layout.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const previewDir = resolve(process.argv[2] ?? join(root, '.pcb-preview'))
const reportPath = join(previewDir, 'report.json')
const pngPath = join(previewDir, 'artifacts', 'pcb-board.png')

assert.ok(existsSync(reportPath), `report.json exists: ${reportPath}`)
const report = JSON.parse(readFileSync(reportPath, 'utf8'))
assert.equal(report.ok, true, `report.ok: ${report.errors?.join(' | ')}`)
assert.deepEqual(report.errors, [])
assert.equal(report.validations?.pcb?.ok, true, 'pcb format validate')
assert.equal(report.checks?.find(c => c.ruleId === 'drc-zero')?.ok, true, 'drc-zero')
assert.equal(report.generated.components, 16, `components ${report.generated.components}`)
assert.ok(report.generated.lines > 0, `lines ${report.generated.lines}`)
assert.ok(report.generated.vias > 0, `vias ${report.generated.vias}`)

const pcbPath = report.project?.pcb
assert.ok(pcbPath && existsSync(pcbPath), `pcb source exists: ${pcbPath}`)
const lines = readFileSync(pcbPath, 'utf8').split(/\r?\n/)
const count = type => lines.filter(l => l.startsWith(`{"type":"${type}"`)).length
const components = count('COMPONENT')
const lineCount = count('LINE')
const viaCount = count('VIA')
assert.equal(components, 16, `pcb COMPONENT count ${components}`)
assert.equal(lineCount, report.generated.lines, `pcb LINE count ${lineCount} == report ${report.generated.lines}`)
assert.equal(viaCount, report.generated.vias, `pcb VIA count ${viaCount} == report ${report.generated.vias}`)

const boardLine = lines.find(l => l.startsWith('{"type":"BOARD"'))
assert.ok(boardLine, 'BOARD record exists')
const boardSep = boardLine.indexOf('||')
assert.ok(boardSep > 0, 'BOARD record has payload')
const board = JSON.parse(boardLine.slice(boardSep + 2).replace(/\|$/, ''))
const rect = board.path?.[0]
assert.ok(Array.isArray(rect) && rect[0] === 'R', `BOARD path ${JSON.stringify(board.path)}`)
const [, , , boardW, boardH] = rect
assert.equal(boardW, CASE1_BOARD.w, `board width ${boardW} == ${CASE1_BOARD.w}`)
assert.equal(boardH, CASE1_BOARD.h, `board height ${boardH} == ${CASE1_BOARD.h}`)
assert.ok(boardW >= 3000 && boardW <= 4200, `board width in range ${boardW}`)
assert.ok(boardH >= 2200 && boardH <= 3200, `board height in range ${boardH}`)

assert.ok(existsSync(pngPath), `render png exists: ${pngPath}`)
const pngBytes = readFileSync(pngPath)
assert.ok(statSync(pngPath).size > 0, 'render png non-empty')
assert.equal(pngBytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'png signature')

function decodePng(buf) {
  let off = 8
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0
  const idat = []
  while (off < buf.length) {
    const len = buf.readUInt32BE(off)
    const type = buf.subarray(off + 4, off + 8).toString('ascii')
    const data = buf.subarray(off + 8, off + 8 + len)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
      interlace = data[12]
    } else if (type === 'IDAT') idat.push(data)
    else if (type === 'IEND') break
    off += 12 + len
  }
  assert.equal(bitDepth, 8, 'png bit depth 8')
  assert.equal(interlace, 0, 'non-interlaced png')
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : 0
  assert.ok(channels > 0, `supported color type ${colorType}`)
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * channels
  const out = Buffer.alloc(height * stride)
  let pos = 0
  for (let y = 0; y < height; y++) {
    const filter = raw[pos++]
    const row = raw.subarray(pos, pos + stride)
    pos += stride
    const cur = out.subarray(y * stride, (y + 1) * stride)
    const prev = y > 0 ? out.subarray((y - 1) * stride, y * stride) : null
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? cur[i - channels] : 0
      const b = prev ? prev[i] : 0
      const c = prev && i >= channels ? prev[i - channels] : 0
      let v = row[i]
      if (filter === 1) v += a
      else if (filter === 2) v += b
      else if (filter === 3) v += (a + b) >> 1
      else if (filter === 4) {
        const p = a + b - c
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      }
      cur[i] = v & 0xff
    }
  }
  return { width, height, channels, pixels: out }
}

const img = decodePng(pngBytes)
assert.ok(img.width >= 600 && img.height >= 400, `png dimensions ${img.width}x${img.height}`)
let colored = 0
for (let y = 0; y < img.height; y++) {
  for (let x = 0; x < img.width; x++) {
    const i = (y * img.width + x) * img.channels
    const r = img.pixels[i], g = img.pixels[i + 1], b = img.pixels[i + 2]
    if (Math.max(r, g, b) - Math.min(r, g, b) > 40) colored++
  }
}
assert.ok(colored > 1000, `colored content pixels ${colored}`)

console.log(JSON.stringify({
  report: reportPath,
  board: { width: boardW, height: boardH },
  counts: { components, lines: lineCount, vias: viaCount },
  drcZero: true,
  png: { path: pngPath, bytes: pngBytes.length, width: img.width, height: img.height, coloredPixels: colored },
}, null, 2))
console.log('VERIFY_PCB_LAYOUT_OK')

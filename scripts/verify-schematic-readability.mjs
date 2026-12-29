import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateSync } from 'node:zlib'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pngPath = resolve(process.argv[2] ?? join(root, '.schematic-preview', 'artifacts', 'sch-sheet.png'))
assert.ok(existsSync(pngPath), `render png exists: ${pngPath}`)

function decodePng(buf) {
  assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'png signature')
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

const img = decodePng(readFileSync(pngPath))
assert.ok(img.width >= 600 && img.height >= 400, `png dimensions ${img.width}x${img.height}`)

let x1 = img.width, y1 = img.height, x2 = -1, y2 = -1, colored = 0
for (let y = 0; y < img.height; y++) {
  for (let x = 0; x < img.width; x++) {
    const i = (y * img.width + x) * img.channels
    const r = img.pixels[i], g = img.pixels[i + 1], b = img.pixels[i + 2]
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b)
    if (mx - mn > 40) {
      colored++
      if (x < x1) x1 = x
      if (x > x2) x2 = x
      if (y < y1) y1 = y
      if (y > y2) y2 = y
    }
  }
}
assert.ok(colored > 500, `colored content pixels ${colored}`)
const fillX = (x2 - x1 + 1) / img.width
const fillY = (y2 - y1 + 1) / img.height
assert.ok(fillX >= 0.6, `horizontal fill ${fillX.toFixed(3)} >= 0.6`)
assert.ok(fillY >= 0.6, `vertical fill ${fillY.toFixed(3)} >= 0.6`)

console.log(JSON.stringify({
  png: pngPath,
  size: { width: img.width, height: img.height },
  contentBBox: { x1, y1, x2, y2 },
  fill: { x: Number(fillX.toFixed(3)), y: Number(fillY.toFixed(3)) },
  coloredPixels: colored,
}, null, 2))
console.log('VERIFY_SCHEMATIC_READABILITY_OK')

/**
 * Generates the extension and website icons from the clean master artwork.
 *
 * The master (`scripts/assets/icon-source.png`) is the Cogflo "C" circuit
 * mark supplied for the December 2026 icon refresh. It was cleaned once from
 * the 1280x1280 source: the white backdrop and the "AI生成" watermark were
 * removed, the alpha edge was un-matted from white, and the mark was cropped
 * to its own bounds so it fills the square — its full height touches the top
 * and bottom edges. This file is the source of truth for the icon rather than
 * a hand-rescaled PNG. The script derives every toolbar size for the extension
 * (`public/icons/`) and the website (`website/icons/`), so the two committed
 * copies stay in step.
 *
 * Sizes are produced by an area-averaged downscale in premultiplied alpha.
 * That keeps the gradient and the anti-aliased edges of the open C smooth and
 * stops a naive RGBA resize from leaving a white fringe around its outline.
 * No image dependency is needed: the master is 8-bit RGBA PNG, decoded here
 * with Node's own zlib.
 *
 * Run with: pnpm icons (node scripts/generate-icons.mjs)
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync, inflateSync } from 'node:zlib'

const HERE = dirname(fileURLToPath(import.meta.url))
const SOURCE_FILE = join(HERE, 'assets', 'icon-source.png')
const OUTPUT_DIRS = [join(HERE, '..', 'public', 'icons'), join(HERE, '..', 'website', 'icons')]

/** Sizes Chrome asks for across the toolbar, management page, and store. */
const SIZES = [16, 32, 48, 128]

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

// --- Minimal PNG decoder -----------------------------------------------------
// The master is 8-bit straight-alpha RGBA, non-interlaced. Supporting all five
// scanline filters keeps the script usable if the master is re-saved by a
// different PNG writer later.

/** Paeth predictor from the PNG specification. */
function paeth(a, b, c) {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  return pb <= pc ? b : c
}

function decodePng(buffer) {
  if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('icon source is not a PNG file')
  }
  let width = 0
  let height = 0
  const idatChunks = []
  let offset = 8
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset)
    const type = buffer.toString('latin1', offset + 4, offset + 8)
    const data = buffer.subarray(offset + 8, offset + 8 + length)
    offset += 12 + length
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      const bitDepth = data[8]
      const colorType = data[9]
      const compression = data[10]
      const filterMethod = data[11]
      const interlace = data[12]
      if (
        bitDepth !== 8 ||
        colorType !== 6 ||
        compression !== 0 ||
        filterMethod !== 0 ||
        interlace !== 0
      ) {
        throw new Error('icon source must be non-interlaced 8-bit RGBA PNG')
      }
    } else if (type === 'IDAT') {
      idatChunks.push(data)
    } else if (type === 'IEND') {
      break
    }
  }
  if (width === 0 || height === 0) throw new Error('icon source has no IHDR')
  if (width !== height) throw new Error('icon source must be square')

  const raw = inflateSync(Buffer.concat(idatChunks))
  const stride = width * 4
  if (raw.length !== height * (stride + 1)) {
    throw new Error('icon source PNG data does not match its dimensions')
  }
  const pixels = new Uint8Array(width * height * 4)
  let cursor = 0
  for (let y = 0; y < height; y += 1) {
    const filter = raw[cursor]
    cursor += 1
    for (let x = 0; x < stride; x += 1) {
      const filtered = raw[cursor]
      cursor += 1
      const left = x >= 4 ? pixels[y * stride + x - 4] : 0
      const up = y > 0 ? pixels[(y - 1) * stride + x] : 0
      const upLeft = y > 0 && x >= 4 ? pixels[(y - 1) * stride + x - 4] : 0
      let predictor = 0
      if (filter === 1) predictor = left
      else if (filter === 2) predictor = up
      else if (filter === 3) predictor = Math.floor((left + up) / 2)
      else if (filter === 4) predictor = paeth(left, up, upLeft)
      else if (filter !== 0) throw new Error(`unsupported PNG filter ${filter}`)
      pixels[y * stride + x] = (filtered + predictor) & 0xff
    }
  }
  return { width, height, pixels }
}

// --- Area-averaged downscale -------------------------------------------------
// Each output pixel is the exact area average of the source pixels it covers.
// Colours are accumulated premultiplied so transparent corners do not bleed a
// white halo into the blue edge.

/** Source-pixel overlap weights for every output position along one axis. */
function boxWeights(sourceLength, targetLength) {
  const scale = sourceLength / targetLength
  const weights = []
  for (let target = 0; target < targetLength; target += 1) {
    const start = target * scale
    const end = (target + 1) * scale
    const overlaps = []
    for (let source = Math.floor(start); source < Math.ceil(end); source += 1) {
      if (source < 0 || source >= sourceLength) continue
      const overlap = Math.min(end, source + 1) - Math.max(start, source)
      if (overlap > 0) overlaps.push([source, overlap])
    }
    weights.push(overlaps)
  }
  return weights
}

function downscale(source, size) {
  const { width, height, pixels } = source
  const xWeights = boxWeights(width, size)
  const yWeights = boxWeights(height, size)
  const out = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let red = 0
      let green = 0
      let blue = 0
      let alpha = 0
      let weightSum = 0
      for (const [sy, yWeight] of yWeights[y]) {
        for (const [sx, xWeight] of xWeights[x]) {
          const weight = xWeight * yWeight
          const index = (sy * width + sx) * 4
          const sourceAlpha = pixels[index + 3] / 255
          red += pixels[index] * sourceAlpha * weight
          green += pixels[index + 1] * sourceAlpha * weight
          blue += pixels[index + 2] * sourceAlpha * weight
          alpha += sourceAlpha * weight
          weightSum += weight
        }
      }
      const outIndex = (y * size + x) * 4
      if (alpha > 0) {
        out[outIndex] = Math.round(red / alpha)
        out[outIndex + 1] = Math.round(green / alpha)
        out[outIndex + 2] = Math.round(blue / alpha)
        out[outIndex + 3] = Math.round((alpha / weightSum) * 255)
      }
    }
  }
  return out
}

// --- Minimal PNG encoder -----------------------------------------------------
// Only what these icons need: 8-bit RGBA, no interlacing. Avoids adding an image
// dependency for four small files.

function crc32(buffer) {
  let crc = 0xffffffff
  for (const byte of buffer) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const typeAndData = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(typeAndData))
  return Buffer.concat([length, typeAndData, crc])
}

function encodePng(size, data) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header[8] = 8 // bit depth
  header[9] = 6 // colour type: RGBA
  header[10] = 0
  header[11] = 0
  header[12] = 0

  // Each scanline is prefixed with its filter type (0 = none).
  const raw = Buffer.alloc(size * (size * 4 + 1))
  for (let y = 0; y < size; y += 1) {
    const rowStart = y * (size * 4 + 1)
    raw[rowStart] = 0
    for (let x = 0; x < size * 4; x += 1) {
      raw[rowStart + 1 + x] = data[y * size * 4 + x]
    }
  }

  return Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const master = decodePng(readFileSync(SOURCE_FILE))
for (const outDir of OUTPUT_DIRS) mkdirSync(outDir, { recursive: true })
for (const size of SIZES) {
  const png = encodePng(size, downscale(master, size))
  for (const outDir of OUTPUT_DIRS) {
    const file = join(outDir, `icon-${size}.png`)
    writeFileSync(file, png)
    console.log(`wrote ${file}`)
  }
}

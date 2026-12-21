/**
 * The shipped app icon set.
 *
 * `scripts/generate-icons.mjs` derives every size from the cleaned, tightly
 * cropped C-shaped circuit master, and writes the extension (`public/icons`)
 * and website (`website/icons`) copies together. These checks fail if a size
 * is missing, is not a square RGBA PNG of the expected dimension, or the two
 * copies drift apart — all of which would ship a stale or broken brand icon.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const SIZES = [16, 32, 48, 128] as const
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

interface PngHeader {
  width: number
  height: number
  bitDepth: number
  colorType: number
}

function readHeader(bytes: Buffer): PngHeader {
  expect(bytes.subarray(0, 8).equals(PNG_SIGNATURE), 'PNG signature').toBe(true)
  expect(bytes.readUInt32BE(8), 'IHDR length').toBe(13)
  expect(bytes.toString('latin1', 12, 16)).toBe('IHDR')
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
    bitDepth: bytes.readUInt8(24),
    colorType: bytes.readUInt8(25),
  }
}

function readAsset(...segments: string[]): Buffer {
  return readFileSync(new URL(`../${segments.join('/')}`, import.meta.url))
}

describe('app icon assets', () => {
  it('ships one square 8-bit RGBA PNG per manifest size in both folders', () => {
    for (const size of SIZES) {
      const extension = readAsset('public', 'icons', `icon-${size}.png`)
      const website = readAsset('website', 'icons', `icon-${size}.png`)
      expect(readHeader(extension), `public/icons/icon-${size}.png`).toEqual({
        width: size,
        height: size,
        bitDepth: 8,
        colorType: 6,
      })
      expect(website.equals(extension), `website/icons/icon-${size}.png matches public copy`).toBe(
        true,
      )
    }
  })

  it('keeps the clean master as a square 8-bit RGBA PNG', () => {
    const master = readAsset('scripts', 'assets', 'icon-source.png')
    expect(readHeader(master)).toEqual({ width: 512, height: 512, bitDepth: 8, colorType: 6 })
  })
})

/**
 * Flattens the cropped scene at image resolution and encodes it within the
 * published MCP budget: PNG first, then JPEG q0.92, then progressively smaller
 * JPEG attempts until the 2 MiB / 1920 px limits are met.
 *
 * @module annotator/encode
 */

import type { PickedBounds } from '../lib/messages'
import {
  MAX_IMAGE_DIMENSION,
  MAX_SCREENSHOT_BYTES,
  parseScreenshotDataUrl,
} from '../lib/picked-context'
import { renderAnnotationScene } from './render'
import type { RasterImage } from './image'
import type { EditorAnnotation, ElementOverlay, EncodedScreenshot } from './model'

export interface EncodingStep {
  mimeType: 'image/png' | 'image/jpeg'
  /** Only set for JPEG; PNG ignores it. */
  quality?: number
  width: number
  height: number
}

/** Scales dimensions down to the longest-edge limit, preserving aspect ratio. */
export function fitWithinMaxDimension(
  width: number,
  height: number,
  max = MAX_IMAGE_DIMENSION,
): { width: number; height: number } {
  const safeWidth = Math.max(1, Math.round(width))
  const safeHeight = Math.max(1, Math.round(height))
  const longest = Math.max(safeWidth, safeHeight)
  if (longest <= max) return { width: safeWidth, height: safeHeight }
  const scale = max / longest
  return {
    width: Math.max(1, Math.round(safeWidth * scale)),
    height: Math.max(1, Math.round(safeHeight * scale)),
  }
}

/** The ordered encode attempts: lossless first, then shrinking JPEG fallbacks. */
export function buildEncodingSteps(
  sourceWidth: number,
  sourceHeight: number,
  maxDimension = MAX_IMAGE_DIMENSION,
): EncodingStep[] {
  const base = fitWithinMaxDimension(sourceWidth, sourceHeight, maxDimension)
  const steps: EncodingStep[] = [
    { mimeType: 'image/png', width: base.width, height: base.height },
    { mimeType: 'image/jpeg', quality: 0.92, width: base.width, height: base.height },
  ]
  for (const quality of [0.85, 0.75, 0.62, 0.5]) {
    steps.push({ mimeType: 'image/jpeg', quality, width: base.width, height: base.height })
  }
  for (const scale of [0.75, 0.6, 0.45]) {
    const scaled = fitWithinMaxDimension(base.width * scale, base.height * scale, maxDimension)
    steps.push({ mimeType: 'image/jpeg', quality: 0.8, width: scaled.width, height: scaled.height })
  }
  return steps
}

export interface SelectedEncoding {
  step: EncodingStep
  dataUrl: string
  bytes: number
}

/**
 * Tries each step in order and returns the first data URL that fits the byte
 * budget (and whose MIME matches what was requested). Returns null when every
 * attempt failed or overflowed, so the caller can surface a save error instead
 * of sending an oversized image the worker would reject.
 */
export function chooseWithinBudget(
  steps: readonly EncodingStep[],
  encode: (step: EncodingStep) => string,
  budget = MAX_SCREENSHOT_BYTES,
): SelectedEncoding | null {
  for (const step of steps) {
    let dataUrl: string
    try {
      dataUrl = encode(step)
    } catch {
      continue
    }
    const parsed = parseScreenshotDataUrl(dataUrl)
    if (!parsed || parsed.mimeType !== step.mimeType) continue
    if (parsed.bytes <= budget) return { step, dataUrl, bytes: parsed.bytes }
  }
  return null
}

export interface FlattenInput {
  image: RasterImage
  crop: PickedBounds
  overlays: readonly ElementOverlay[]
  annotations: readonly EditorAnnotation[]
  boxesShown: boolean
}

/** Renders the crop plus annotations to a canvas set and returns the best fit. */
export async function flattenScreenshot(input: FlattenInput): Promise<EncodedScreenshot> {
  const { image, crop, overlays, annotations, boxesShown } = input
  if (crop.width <= 0 || crop.height <= 0) {
    throw new Error('The crop is empty.')
  }
  const steps = buildEncodingSteps(crop.width, crop.height)
  const selected = chooseWithinBudget(steps, (step) => {
    const canvas = document.createElement('canvas')
    canvas.width = step.width
    canvas.height = step.height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('A 2D canvas context is unavailable.')
    renderAnnotationScene(
      ctx,
      { image, crop, overlays: [...overlays], annotations: [...annotations], boxesShown },
      {
        scaleX: step.width / crop.width,
        scaleY: step.height / crop.height,
        interactive: false,
      },
    )
    return step.mimeType === 'image/png'
      ? canvas.toDataURL('image/png')
      : canvas.toDataURL('image/jpeg', step.quality ?? 0.92)
  })
  if (!selected) {
    throw new Error('Could not encode the screenshot within the size limit.')
  }
  return {
    dataUrl: selected.dataUrl,
    mimeType: selected.step.mimeType,
    width: selected.step.width,
    height: selected.step.height,
  }
}

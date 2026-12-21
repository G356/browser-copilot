/**
 * Pure screen geometry for the in-page screenshot editor: fitting the capture
 * to the overlay viewport, mapping crop rectangles into CSS pixels, and placing
 * the floating toolbar and the dimensions badge.
 *
 * Kept DOM-free so the placement rules (below → above → viewport bottom) are
 * directly testable.
 *
 * @module annotator/layout
 */

import type { PickedBounds } from '../lib/messages'
import { clamp, type Size } from './model'

export interface DisplayRect {
  left: number
  top: number
  width: number
  height: number
}

export interface ImageFit {
  /** CSS pixels per image pixel. */
  scale: number
  rect: DisplayRect
}

export interface FloatingPlacement {
  left: number
  top: number
}

/** Pointer travel below which a selection press counts as a click. */
export const DRAG_THRESHOLD_PX = 4
export const FLOATING_MARGIN = 8
export const FLOATING_GAP = 8

/** Fits the screenshot inside the viewport (aspect preserved) and centers it. */
export function fitImageToViewport(image: Size, viewport: Size): ImageFit {
  const imageWidth = Math.max(1, image.width)
  const imageHeight = Math.max(1, image.height)
  const viewportWidth = Math.max(1, viewport.width)
  const viewportHeight = Math.max(1, viewport.height)
  const scale = Math.min(viewportWidth / imageWidth, viewportHeight / imageHeight)
  const width = imageWidth * scale
  const height = imageHeight * scale
  return {
    scale,
    rect: {
      left: (viewportWidth - width) / 2,
      top: (viewportHeight - height) / 2,
      width,
      height,
    },
  }
}

/** Where a crop rectangle (image pixels) appears on screen at the current fit. */
export function cropDisplayRect(fit: ImageFit, crop: PickedBounds): DisplayRect {
  return {
    left: fit.rect.left + crop.x * fit.scale,
    top: fit.rect.top + crop.y * fit.scale,
    width: crop.width * fit.scale,
    height: crop.height * fit.scale,
  }
}

/**
 * The dimensions shown in the selection badge: the page's CSS pixels, not the
 * (possibly Retina-doubled) image pixels. Matches Feishu's badge.
 */
export function pageDimensions(crop: PickedBounds, image: Size, viewport: Size): Size {
  return {
    width: Math.round(crop.width * (viewport.width / Math.max(1, image.width))),
    height: Math.round(crop.height * (viewport.height / Math.max(1, image.height))),
  }
}

/**
 * Places the floating toolbar centered below the selection. If it does not fit
 * below, it flips above; if neither side fits, it sticks to the viewport bottom.
 */
export function placeToolbar(input: {
  crop: DisplayRect
  viewport: Size
  toolbar: Size
  margin?: number
  gap?: number
}): FloatingPlacement {
  const margin = input.margin ?? FLOATING_MARGIN
  const gap = input.gap ?? FLOATING_GAP
  const maxLeft = Math.max(margin, input.viewport.width - input.toolbar.width - margin)
  const left = clamp(
    input.crop.left + input.crop.width / 2 - input.toolbar.width / 2,
    margin,
    maxLeft,
  )
  const maxTop = Math.max(margin, input.viewport.height - input.toolbar.height - margin)
  const below = input.crop.top + input.crop.height + gap
  let top: number
  if (below + input.toolbar.height <= input.viewport.height - margin) {
    top = below
  } else {
    const above = input.crop.top - gap - input.toolbar.height
    top = above >= margin ? above : input.viewport.height - input.toolbar.height - margin
  }
  return { left, top: clamp(top, margin, maxTop) }
}

/**
 * Places the dimensions badge at the selection's top-left corner, just above
 * it; when there is no room above, it tucks inside the selection's top-left.
 */
export function placeBadge(input: {
  crop: DisplayRect
  viewport: Size
  badge: Size
  margin?: number
  gap?: number
}): FloatingPlacement {
  const margin = input.margin ?? FLOATING_MARGIN
  const gap = input.gap ?? FLOATING_GAP
  const maxLeft = Math.max(margin, input.viewport.width - input.badge.width - margin)
  const left = clamp(input.crop.left, margin, maxLeft)
  const above = input.crop.top - gap - input.badge.height
  const maxTop = Math.max(margin, input.viewport.height - input.badge.height - margin)
  const top = above >= margin ? above : clamp(input.crop.top + gap, margin, maxTop)
  return { left, top }
}

/** A drag selection is usable when it resolves to at least one whole pixel. */
export function isUsableCrop(crop: PickedBounds): boolean {
  return (
    Number.isFinite(crop.x) &&
    Number.isFinite(crop.y) &&
    Number.isFinite(crop.width) &&
    Number.isFinite(crop.height) &&
    crop.width >= 1 &&
    crop.height >= 1
  )
}

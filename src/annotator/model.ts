/**
 * Pure geometry, text layout, annotation history and save payload for the
 * screenshot editor.
 *
 * Three coordinate spaces are in play:
 *  - viewport CSS pixels: `PickedElement.bounds` as captured by the picker;
 *  - draft image pixels: the full screenshot and the crop inside it;
 *  - crop-relative image pixels: element boxes and annotations.
 *
 * The live preview and the flattened export both go through these helpers, so
 * what the user sees is the geometry that gets saved. Nothing here touches the
 * DOM, which keeps it directly testable under the node test environment.
 *
 * @module annotator/model
 */

import type {
  PickedBounds,
  PickedElement,
  PickedScreenshot,
  PickedScreenshotDraft,
  PickedScreenshotSave,
} from '../lib/messages'
import {
  MAX_ANNOTATION_CHARS,
  MAX_SCREENSHOT_EDITS,
  MAX_SCREENSHOT_TEXT_CHARS,
  normalizeAnnotation,
} from '../lib/picked-context'

/** Minimum crop edge in image pixels (unless the whole image or current crop is smaller). */
export const MIN_CROP_SIZE = 32
/** Minimum drag distance for an arrow/rectangle to count as a shape. */
const MIN_SHAPE_SIZE = 6
/** Annotation text geometry, in logical crop pixels; shared by preview and export. */
export const TEXT_FONT_SIZE = 22
export const TEXT_LINE_HEIGHT = 30
export const TEXT_PADDING = 9
const TEXT_MAX_WIDTH = 420
export const TEXT_FONT_STACK =
  "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif"

export interface Point {
  x: number
  y: number
}

export interface Size {
  width: number
  height: number
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

export function fontString(fontSize: number): string {
  return `600 ${fontSize}px ${TEXT_FONT_STACK}`
}

// --- Text layout ------------------------------------------------------------

/** Measures one run of text at a font size; the canvas renderer passes `ctx.measureText`. */
export type TextMeasurer = (text: string, fontSize: number) => number

export interface TextLayout {
  lines: string[]
  width: number
  height: number
}

/**
 * Deterministic fallback used where no 2D context exists (SSR/tests). It is
 * only a rough estimate; real preview and save always use the canvas measurer.
 */
export const estimateTextWidth: TextMeasurer = (text, fontSize) => {
  let units = 0
  for (const character of Array.from(text)) {
    units += (character.codePointAt(0) ?? 0) > 0x2e7f ? 1 : 0.58
  }
  return units * fontSize
}

function isCjk(character: string): boolean {
  return (character.codePointAt(0) ?? 0) > 0x2e7f
}

/** Splits a paragraph into breakable atoms: CJK glyphs, words and spaces. */
function wrapAtoms(paragraph: string): string[] {
  const atoms: string[] = []
  let word = ''
  const flushWord = (): void => {
    if (word.length > 0) {
      atoms.push(word)
      word = ''
    }
  }
  for (const character of Array.from(paragraph)) {
    if (character === ' ') {
      flushWord()
      atoms.push(' ')
    } else if (isCjk(character)) {
      flushWord()
      atoms.push(character)
    } else {
      word += character
    }
  }
  flushWord()
  return atoms
}

/** Hard-breaks a single atom wider than the wrap width at glyph boundaries. */
function hardBreakAtom(
  atom: string,
  maxWidth: number,
  measure: TextMeasurer,
  fontSize: number,
): string[] {
  const chunks: string[] = []
  let chunk = ''
  for (const character of Array.from(atom)) {
    if (chunk.length > 0 && measure(chunk + character, fontSize) > maxWidth) {
      chunks.push(chunk)
      chunk = character
    } else {
      chunk += character
    }
  }
  if (chunk.length > 0) chunks.push(chunk)
  return chunks
}

/**
 * Word-wraps text for the on-image labels. Existing newlines are preserved;
 * Latin words stay whole when they fit, CJK glyphs may break anywhere.
 */
export function wrapText(
  text: string,
  maxWidth: number,
  measure: TextMeasurer,
  fontSize = TEXT_FONT_SIZE,
): string[] {
  const lines: string[] = []
  for (const paragraph of text.split('\n')) {
    if (paragraph.length === 0) {
      lines.push('')
      continue
    }
    let line = ''
    for (const atom of wrapAtoms(paragraph)) {
      if (atom === ' ') {
        if (line.length > 0) line += ' '
        continue
      }
      if (line.length === 0) {
        if (measure(atom, fontSize) > maxWidth) {
          const chunks = hardBreakAtom(atom, maxWidth, measure, fontSize)
          const last = chunks.pop() ?? ''
          for (const chunk of chunks) lines.push(chunk)
          line = last
        } else {
          line = atom
        }
        continue
      }
      if (measure(line + atom, fontSize) <= maxWidth) {
        line += atom
        continue
      }
      lines.push(line.trimEnd())
      line = ''
      if (measure(atom, fontSize) > maxWidth) {
        const chunks = hardBreakAtom(atom, maxWidth, measure, fontSize)
        const last = chunks.pop() ?? ''
        for (const chunk of chunks) lines.push(chunk)
        line = last
      } else {
        line = atom
      }
    }
    lines.push(line.trimEnd())
  }
  return lines
}

export function layoutText(
  text: string,
  maxWidth: number,
  measure: TextMeasurer,
  fontSize = TEXT_FONT_SIZE,
  lineHeight = TEXT_LINE_HEIGHT,
): TextLayout {
  const lines = wrapText(text, maxWidth, measure, fontSize)
  let width = 0
  for (const line of lines) width = Math.max(width, measure(line, fontSize))
  return { lines, width, height: lines.length * lineHeight }
}

/** Usable wrap width for a crop; keeps a narrow crop from wrapping every glyph. */
export function textWrapWidth(crop: Size): number {
  return Math.max(80, Math.min(TEXT_MAX_WIDTH, crop.width - TEXT_PADDING * 2))
}

/** Outer background box of a text annotation (text block plus padding). */
export function textBlockSize(text: string, crop: Size, measure: TextMeasurer): Size {
  const layout = layoutText(text, textWrapWidth(crop), measure)
  return { width: layout.width + TEXT_PADDING * 2, height: layout.height + TEXT_PADDING * 2 }
}

// --- Crop -------------------------------------------------------------------

export function fullImageCrop(image: Size): PickedBounds {
  return { x: 0, y: 0, width: image.width, height: image.height }
}

export function isFullImageCrop(crop: PickedBounds, image: Size): boolean {
  return (
    crop.x <= 0.5 &&
    crop.y <= 0.5 &&
    crop.width >= image.width - 1 &&
    crop.height >= image.height - 1
  )
}

/** A crop is usable when it is inside the image and at least 32×32 where possible. */
export function isCropValid(crop: PickedBounds, image: Size): boolean {
  if (![crop.x, crop.y, crop.width, crop.height].every(Number.isFinite)) return false
  const minWidth = Math.min(MIN_CROP_SIZE, image.width)
  const minHeight = Math.min(MIN_CROP_SIZE, image.height)
  return (
    crop.x >= -0.5 &&
    crop.y >= -0.5 &&
    crop.width >= minWidth &&
    crop.height >= minHeight &&
    crop.x + crop.width <= image.width + 0.5 &&
    crop.y + crop.height <= image.height + 0.5
  )
}

/** Normalizes a drag in image pixels into a rounded, clamped crop rectangle. */
export function cropFromDrag(start: Point, end: Point, image: Size): PickedBounds {
  const left = Math.round(clamp(Math.min(start.x, end.x), 0, image.width))
  const top = Math.round(clamp(Math.min(start.y, end.y), 0, image.height))
  const right = Math.round(clamp(Math.max(start.x, end.x), 0, image.width))
  const bottom = Math.round(clamp(Math.max(start.y, end.y), 0, image.height))
  return { x: left, y: top, width: right - left, height: bottom - top }
}

export type CropHandle = 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw'

/**
 * Moves an existing selection frame inside the image, preserving its size.
 * Deltas are image pixels; the result is rounded and clamped so the frame can
 * never leave the screenshot.
 */
export function moveCrop(start: PickedBounds, image: Size, dx: number, dy: number): PickedBounds {
  const width = Math.min(image.width, Math.max(1, Math.round(start.width)))
  const height = Math.min(image.height, Math.max(1, Math.round(start.height)))
  const left = clamp(Math.round(start.x + dx), 0, Math.max(0, image.width - width))
  const top = clamp(Math.round(start.y + dy), 0, Math.max(0, image.height - height))
  return { x: left, y: top, width, height }
}

/**
 * Resizes a selection from one of its eight handles. The opposite edge stays
 * put. Edges are clamped to the image and the frame never shrinks below the
 * usual 32px minimum, unless the selection already started smaller than that.
 */
export function resizeCrop(
  start: PickedBounds,
  image: Size,
  handle: CropHandle,
  dx: number,
  dy: number,
): PickedBounds {
  const startLeft = clamp(Math.round(start.x), 0, image.width)
  const startTop = clamp(Math.round(start.y), 0, image.height)
  const startRight = clamp(Math.round(start.x + start.width), startLeft, image.width)
  const startBottom = clamp(Math.round(start.y + start.height), startTop, image.height)
  const minWidth = Math.min(MIN_CROP_SIZE, Math.max(1, startRight - startLeft), image.width)
  const minHeight = Math.min(MIN_CROP_SIZE, Math.max(1, startBottom - startTop), image.height)

  let left = startLeft
  let top = startTop
  let right = startRight
  let bottom = startBottom
  if (handle === 'w' || handle === 'nw' || handle === 'sw') {
    left = clamp(Math.round(startLeft + dx), 0, startRight - minWidth)
  }
  if (handle === 'e' || handle === 'ne' || handle === 'se') {
    right = clamp(Math.round(startRight + dx), startLeft + minWidth, image.width)
  }
  if (handle === 'n' || handle === 'nw' || handle === 'ne') {
    top = clamp(Math.round(startTop + dy), 0, startBottom - minHeight)
  }
  if (handle === 's' || handle === 'sw' || handle === 'se') {
    bottom = clamp(Math.round(startBottom + dy), startTop + minHeight, image.height)
  }
  return { x: left, y: top, width: right - left, height: bottom - top }
}

// --- Element boxes ----------------------------------------------------------

export interface ElementOverlay {
  /** 1-based label; legacy records without one fall back to their index. */
  label: number
  element: PickedElement
  elementIndex: number
  /** Intersection of the element box with the crop, in crop-relative image pixels. */
  box: PickedBounds
}

function intersectBounds(a: PickedBounds, b: PickedBounds): PickedBounds | null {
  const left = Math.max(a.x, b.x)
  const top = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.width, b.x + b.width)
  const bottom = Math.min(a.y + a.height, b.y + b.height)
  if (right <= left || bottom <= top) return null
  return { x: left, y: top, width: right - left, height: bottom - top }
}

export function elementLabel(element: PickedElement, elementIndex: number): number {
  return typeof element.label === 'number' ? element.label : elementIndex + 1
}

/**
 * Maps viewport-CSS element boxes into the crop. Elements without bounds or
 * outside the crop produce no overlay; overlays are clipped to the crop.
 */
export function buildElementOverlays(
  elements: readonly PickedElement[],
  viewport: { width: number; height: number },
  image: Size,
  crop: PickedBounds,
): ElementOverlay[] {
  const scaleX = viewport.width > 0 ? image.width / viewport.width : 0
  const scaleY = viewport.height > 0 ? image.height / viewport.height : 0
  if (scaleX <= 0 || scaleY <= 0) return []
  const overlays: ElementOverlay[] = []
  elements.forEach((element, elementIndex) => {
    const bounds = element.bounds
    if (!bounds) return
    const mapped: PickedBounds = {
      x: bounds.x * scaleX,
      y: bounds.y * scaleY,
      width: bounds.width * scaleX,
      height: bounds.height * scaleY,
    }
    const clipped = intersectBounds(mapped, crop)
    if (!clipped || clipped.width < 0.5 || clipped.height < 0.5) return
    overlays.push({
      label: elementLabel(element, elementIndex),
      element,
      elementIndex,
      box: {
        x: clipped.x - crop.x,
        y: clipped.y - crop.y,
        width: clipped.width,
        height: clipped.height,
      },
    })
  })
  return overlays
}

/** Sorted unique labels of the elements whose boxes intersect the crop. */
export function visibleLabels(overlays: readonly ElementOverlay[]): number[] {
  return [...new Set(overlays.map((overlay) => overlay.label))].sort((a, b) => a - b)
}

// --- Element note callouts --------------------------------------------------

const CALLOUT_BADGE_SIZE = 22
const CALLOUT_BADGE_GAP = 6
const CALLOUT_GAP = 8

/**
 * An element's note drawn on the screenshot as a numbered callout. Position is
 * derived from the element box, so callouts are never dragged; the note text
 * itself is edited (on the canvas or in the notes panel) and stays on the
 * element record.
 */
export interface ElementCallout {
  elementIndex: number
  label: number
  text: string
  /** Outer pill in crop-relative logical pixels. */
  x: number
  y: number
  width: number
  height: number
  /** Where the text lines start, right of the number badge. */
  textX: number
  textY: number
  layout: TextLayout
}

/** Wrap width available to callout text after reserving the badge column. */
export function calloutWrapWidth(crop: Size): number {
  return Math.max(
    80,
    Math.min(
      TEXT_MAX_WIDTH,
      crop.width - CALLOUT_BADGE_SIZE - CALLOUT_BADGE_GAP - TEXT_PADDING * 2,
    ),
  )
}

/**
 * Places an element note just below its box, flipping above when there is no
 * room, and clamps the pill inside the crop. Returns null when the element has
 * no note.
 */
export function buildElementCallout(
  overlay: ElementOverlay,
  canvas: Size,
  measure: TextMeasurer,
): ElementCallout | null {
  const text = normalizeAnnotation(overlay.element.annotation, MAX_ANNOTATION_CHARS)
  if (text.length === 0) return null
  const layout = layoutText(text, calloutWrapWidth(canvas), measure)
  const badgeInset = CALLOUT_BADGE_SIZE + CALLOUT_BADGE_GAP
  const width = badgeInset + layout.width + TEXT_PADDING * 2
  const height = Math.max(layout.height, CALLOUT_BADGE_SIZE) + TEXT_PADDING * 2
  const x = clamp(overlay.box.x, 0, Math.max(0, canvas.width - width))
  const below = overlay.box.y + overlay.box.height + CALLOUT_GAP
  const above = overlay.box.y - CALLOUT_GAP - height
  let y = below + height <= canvas.height ? below : above >= 0 ? above : below
  y = clamp(y, 0, Math.max(0, canvas.height - height))
  return {
    elementIndex: overlay.elementIndex,
    label: overlay.label,
    text,
    x,
    y,
    width,
    height,
    textX: x + TEXT_PADDING + badgeInset,
    textY: y + TEXT_PADDING,
    layout,
  }
}

export function buildElementCallouts(
  overlays: readonly ElementOverlay[],
  canvas: Size,
  measure: TextMeasurer,
): ElementCallout[] {
  const callouts: ElementCallout[] = []
  for (const overlay of overlays) {
    const callout = buildElementCallout(overlay, canvas, measure)
    if (callout) callouts.push(callout)
  }
  return callouts
}

/** Topmost element callout under a point (callouts are drawn above boxes). */
export function hitTestElementCallout(
  callouts: readonly ElementCallout[],
  point: Point,
): ElementCallout | null {
  for (let index = callouts.length - 1; index >= 0; index -= 1) {
    const callout = callouts[index]
    if (!callout) continue
    if (
      pointInBounds(point, {
        x: callout.x,
        y: callout.y,
        width: callout.width,
        height: callout.height,
      })
    ) {
      return callout
    }
  }
  return null
}

// --- Annotations ------------------------------------------------------------

type AnnotationKind = 'text' | 'arrow' | 'rect' | 'ellipse' | 'pen'
export type AnnotationTool = 'select' | 'move' | AnnotationKind

/** Annotation colors are content colors painted into the screenshot, independent of the UI theme. */
export type AnnotationColor = 'red' | 'orange' | 'yellow' | 'green' | 'blue' | 'black' | 'white'
export type StrokeWidth = 'thin' | 'medium' | 'thick'

export interface ShapeStyle {
  color: AnnotationColor
  strokeWidth: StrokeWidth
}

export interface TextStyle {
  color: AnnotationColor
}

export const SHAPE_COLORS: readonly { id: AnnotationColor; value: string }[] = [
  { id: 'red', value: '#ef4444' },
  { id: 'orange', value: '#f97316' },
  { id: 'yellow', value: '#eab308' },
  { id: 'green', value: '#22c55e' },
  { id: 'blue', value: '#3b82f6' },
  { id: 'black', value: '#111827' },
  { id: 'white', value: '#ffffff' },
]

export const STROKE_WIDTHS: readonly { id: StrokeWidth; value: number }[] = [
  { id: 'thin', value: 2 },
  { id: 'medium', value: 4 },
  { id: 'thick', value: 7 },
]

export const DEFAULT_SHAPE_STYLE: ShapeStyle = { color: 'red', strokeWidth: 'medium' }
export const DEFAULT_TEXT_STYLE: TextStyle = { color: 'white' }

export function annotationColorValue(color: AnnotationColor): string {
  return SHAPE_COLORS.find((entry) => entry.id === color)?.value ?? '#ef4444'
}

export interface TextAnnotation {
  id: string
  kind: 'text'
  /** Top-left of the text background box, crop-relative image pixels. */
  x: number
  y: number
  text: string
  style?: TextStyle
}

export interface ArrowAnnotation {
  id: string
  kind: 'arrow'
  x1: number
  y1: number
  x2: number
  y2: number
  style?: ShapeStyle
}

export interface RectAnnotation {
  id: string
  kind: 'rect'
  x: number
  y: number
  width: number
  height: number
  style?: ShapeStyle
}

export interface EllipseAnnotation {
  id: string
  kind: 'ellipse'
  x: number
  y: number
  width: number
  height: number
  style?: ShapeStyle
}

export interface PenAnnotation {
  id: string
  kind: 'pen'
  points: Point[]
  style?: ShapeStyle
}

export type EditorAnnotation =
  TextAnnotation | ArrowAnnotation | RectAnnotation | EllipseAnnotation | PenAnnotation

let annotationSequence = 0

/** Local-only id; the worker never sees annotation ids. */
export function nextAnnotationId(): string {
  annotationSequence += 1
  return `annotation-${annotationSequence}`
}

export function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function distanceToSegment(point: Point, start: Point, end: Point): number {
  const dx = end.x - start.x
  const dy = end.y - start.y
  const lengthSquared = dx * dx + dy * dy
  if (lengthSquared === 0) return distance(point, start)
  const t = clamp(((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared, 0, 1)
  return distance(point, { x: start.x + t * dx, y: start.y + t * dy })
}

export function expandBounds(bounds: PickedBounds, padding: number): PickedBounds {
  return {
    x: bounds.x - padding,
    y: bounds.y - padding,
    width: bounds.width + padding * 2,
    height: bounds.height + padding * 2,
  }
}

function pointInBounds(point: Point, bounds: PickedBounds): boolean {
  return (
    point.x >= bounds.x &&
    point.x <= bounds.x + bounds.width &&
    point.y >= bounds.y &&
    point.y <= bounds.y + bounds.height
  )
}

/** Axis-aligned rectangle from two corners, rounded to pixels and clamped. */
export function normalizeRect(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  canvas: Size,
): PickedBounds {
  const left = clamp(Math.min(x1, x2), 0, canvas.width)
  const top = clamp(Math.min(y1, y2), 0, canvas.height)
  const right = clamp(Math.max(x1, x2), 0, canvas.width)
  const bottom = clamp(Math.max(y1, y2), 0, canvas.height)
  return { x: left, y: top, width: right - left, height: bottom - top }
}

/** Bounding box of an annotation in crop-relative logical pixels. */
export function annotationBounds(
  annotation: EditorAnnotation,
  canvas: Size,
  measure: TextMeasurer,
): PickedBounds {
  switch (annotation.kind) {
    case 'text': {
      const block = textBlockSize(annotation.text, canvas, measure)
      return { x: annotation.x, y: annotation.y, width: block.width, height: block.height }
    }
    case 'arrow':
      return normalizeRect(annotation.x1, annotation.y1, annotation.x2, annotation.y2, canvas)
    case 'rect':
    case 'ellipse':
      return normalizeRect(
        annotation.x,
        annotation.y,
        annotation.x + annotation.width,
        annotation.y + annotation.height,
        canvas,
      )
    case 'pen': {
      const first = annotation.points[0]
      if (!first) return { x: 0, y: 0, width: 0, height: 0 }
      let left = first.x
      let right = first.x
      let top = first.y
      let bottom = first.y
      for (const point of annotation.points) {
        left = Math.min(left, point.x)
        right = Math.max(right, point.x)
        top = Math.min(top, point.y)
        bottom = Math.max(bottom, point.y)
      }
      return { x: left, y: top, width: right - left, height: bottom - top }
    }
  }
}

interface HitTestOptions {
  canvas: Size
  measure: TextMeasurer
  tolerance?: number
}

/** Returns the topmost annotation under a crop-relative point, if any. */
export function hitTestAnnotation(
  annotations: readonly EditorAnnotation[],
  point: Point,
  options: HitTestOptions,
): EditorAnnotation | null {
  const tolerance = options.tolerance ?? 8
  for (let index = annotations.length - 1; index >= 0; index -= 1) {
    const annotation = annotations[index]
    if (!annotation) continue
    if (annotation.kind === 'arrow') {
      const start = { x: annotation.x1, y: annotation.y1 }
      const end = { x: annotation.x2, y: annotation.y2 }
      if (distanceToSegment(point, start, end) <= tolerance + 2) return annotation
      continue
    }
    if (annotation.kind === 'pen') {
      const points = annotation.points
      if (points.length === 1) {
        const only = points[0]
        if (only && distance(point, only) <= tolerance + 2) return annotation
        continue
      }
      for (let index2 = 0; index2 < points.length - 1; index2 += 1) {
        const start = points[index2]
        const end = points[index2 + 1]
        if (start && end && distanceToSegment(point, start, end) <= tolerance + 2) return annotation
      }
      continue
    }
    const bounds = annotationBounds(annotation, options.canvas, options.measure)
    if (annotation.kind === 'rect') {
      if (distanceToRectOutline(point, bounds) <= tolerance) return annotation
      continue
    }
    if (annotation.kind === 'ellipse') {
      if (distanceToEllipseOutline(point, bounds) <= tolerance) return annotation
      continue
    }
    if (pointInBounds(point, expandBounds(bounds, tolerance))) return annotation
  }
  return null
}

/** Distance from a point to a rectangle's border; zero on the border itself. */
function distanceToRectOutline(point: Point, bounds: PickedBounds): number {
  const outsideX = Math.max(bounds.x - point.x, 0, point.x - (bounds.x + bounds.width))
  const outsideY = Math.max(bounds.y - point.y, 0, point.y - (bounds.y + bounds.height))
  if (outsideX > 0 || outsideY > 0) return Math.hypot(outsideX, outsideY)
  return Math.min(
    point.x - bounds.x,
    bounds.x + bounds.width - point.x,
    point.y - bounds.y,
    bounds.y + bounds.height - point.y,
  )
}

/** First-order distance from a point to an ellipse's outline; zero on the outline. */
function distanceToEllipseOutline(point: Point, bounds: PickedBounds): number {
  const rx = bounds.width / 2
  const ry = bounds.height / 2
  const cx = bounds.x + rx
  const cy = bounds.y + ry
  if (rx <= 0 || ry <= 0) return Math.hypot(point.x - cx, point.y - cy)
  const nx = (point.x - cx) / rx
  const ny = (point.y - cy) / ry
  const gradientX = (2 * nx) / rx
  const gradientY = (2 * ny) / ry
  const gradientLength = Math.hypot(gradientX, gradientY)
  if (gradientLength === 0) return Math.min(rx, ry)
  return Math.abs(nx * nx + ny * ny - 1) / gradientLength
}

export function clampTextPosition(
  position: Point,
  text: string,
  canvas: Size,
  measure: TextMeasurer,
): Point {
  const block = textBlockSize(text, canvas, measure)
  return {
    x: clamp(position.x, 0, Math.max(0, canvas.width - block.width)),
    y: clamp(position.y, 0, Math.max(0, canvas.height - block.height)),
  }
}

/** Keeps the whole shape inside the canvas while translating it. */
/** Shifts an annotation without clamping; used when the crop frame moves so annotations stay image-fixed. */
export function shiftAnnotation(
  annotation: EditorAnnotation,
  dx: number,
  dy: number,
): EditorAnnotation {
  if (dx === 0 && dy === 0) return annotation
  switch (annotation.kind) {
    case 'text':
      return { ...annotation, x: annotation.x + dx, y: annotation.y + dy }
    case 'arrow':
      return {
        ...annotation,
        x1: annotation.x1 + dx,
        y1: annotation.y1 + dy,
        x2: annotation.x2 + dx,
        y2: annotation.y2 + dy,
      }
    case 'rect':
    case 'ellipse':
      return { ...annotation, x: annotation.x + dx, y: annotation.y + dy }
    case 'pen':
      return {
        ...annotation,
        points: annotation.points.map((point) => ({ x: point.x + dx, y: point.y + dy })),
      }
  }
}

export function translateAnnotation(
  annotation: EditorAnnotation,
  dx: number,
  dy: number,
  canvas: Size,
  measure: TextMeasurer,
): EditorAnnotation {
  switch (annotation.kind) {
    case 'text': {
      const next = clampTextPosition(
        { x: annotation.x + dx, y: annotation.y + dy },
        annotation.text,
        canvas,
        measure,
      )
      return { ...annotation, x: next.x, y: next.y }
    }
    case 'arrow': {
      const bounds = annotationBounds(annotation, canvas, measure)
      const limited = clampTranslation(bounds, dx, dy, canvas)
      return {
        ...annotation,
        x1: clamp(annotation.x1 + limited.x, 0, canvas.width),
        y1: clamp(annotation.y1 + limited.y, 0, canvas.height),
        x2: clamp(annotation.x2 + limited.x, 0, canvas.width),
        y2: clamp(annotation.y2 + limited.y, 0, canvas.height),
      }
    }
    case 'rect':
    case 'ellipse': {
      const current = normalizeRect(
        annotation.x,
        annotation.y,
        annotation.x + annotation.width,
        annotation.y + annotation.height,
        canvas,
      )
      return {
        ...annotation,
        x: clamp(current.x + dx, 0, Math.max(0, canvas.width - current.width)),
        y: clamp(current.y + dy, 0, Math.max(0, canvas.height - current.height)),
        width: current.width,
        height: current.height,
      }
    }
    case 'pen': {
      const bounds = annotationBounds(annotation, canvas, measure)
      const limited = clampTranslation(bounds, dx, dy, canvas)
      return {
        ...annotation,
        points: annotation.points.map((point) => ({
          x: clamp(point.x + limited.x, 0, canvas.width),
          y: clamp(point.y + limited.y, 0, canvas.height),
        })),
      }
    }
  }
}

function clampTranslation(bounds: PickedBounds, dx: number, dy: number, canvas: Size): Point {
  return {
    x: clamp(dx, -bounds.x, Math.max(-bounds.x, canvas.width - (bounds.x + bounds.width))),
    y: clamp(dy, -bounds.y, Math.max(-bounds.y, canvas.height - (bounds.y + bounds.height))),
  }
}

function clampToCanvas(point: Point, canvas: Size): Point {
  return { x: clamp(point.x, 0, canvas.width), y: clamp(point.y, 0, canvas.height) }
}

export function createArrow(
  id: string,
  start: Point,
  end: Point,
  canvas: Size,
  style?: ShapeStyle,
): ArrowAnnotation | null {
  const from = clampToCanvas(start, canvas)
  const to = clampToCanvas(end, canvas)
  if (distance(from, to) < MIN_SHAPE_SIZE) return null
  return {
    id,
    kind: 'arrow',
    x1: from.x,
    y1: from.y,
    x2: to.x,
    y2: to.y,
    ...(style ? { style } : {}),
  }
}

export function createRect(
  id: string,
  start: Point,
  end: Point,
  canvas: Size,
  style?: ShapeStyle,
): RectAnnotation | null {
  const rect = normalizeRect(start.x, start.y, end.x, end.y, canvas)
  if (rect.width < MIN_SHAPE_SIZE || rect.height < MIN_SHAPE_SIZE) return null
  return { id, kind: 'rect', ...rect, ...(style ? { style } : {}) }
}

export function createEllipse(
  id: string,
  start: Point,
  end: Point,
  canvas: Size,
  style?: ShapeStyle,
): EllipseAnnotation | null {
  const rect = normalizeRect(start.x, start.y, end.x, end.y, canvas)
  if (rect.width < MIN_SHAPE_SIZE || rect.height < MIN_SHAPE_SIZE) return null
  return { id, kind: 'ellipse', ...rect, ...(style ? { style } : {}) }
}

export function penPathLength(points: readonly Point[]): number {
  let length = 0
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1]
    const current = points[index]
    if (previous && current) length += distance(previous, current)
  }
  return length
}

export function createPen(
  id: string,
  rawPoints: readonly Point[],
  canvas: Size,
  style?: ShapeStyle,
): PenAnnotation | null {
  const points = rawPoints.map((point) => clampToCanvas(point, canvas))
  if (points.length < 2 || penPathLength(points) < MIN_SHAPE_SIZE) return null
  return { id, kind: 'pen', points, ...(style ? { style } : {}) }
}

export function createTextAnnotation(
  id: string,
  position: Point,
  text: string,
  canvas: Size,
  measure: TextMeasurer,
  style?: TextStyle,
): TextAnnotation | null {
  const normalized = normalizeAnnotation(text, MAX_SCREENSHOT_TEXT_CHARS)
  if (normalized.length === 0) return null
  const clamped = clampTextPosition(position, normalized, canvas, measure)
  return {
    id,
    kind: 'text',
    x: clamped.x,
    y: clamped.y,
    text: normalized,
    ...(style ? { style } : {}),
  }
}

/** Live shape shown while the pointer is still dragging; never enters history. */
export function draftShapeFromDrag(
  tool: 'arrow' | 'rect' | 'ellipse' | 'pen',
  start: Point,
  current: Point,
  penPoints: readonly Point[],
  canvas: Size,
  style?: ShapeStyle,
): EditorAnnotation {
  const id = 'draft'
  const shapeStyle = style ? { style } : {}
  if (tool === 'arrow') {
    return {
      id,
      kind: 'arrow',
      x1: start.x,
      y1: start.y,
      x2: current.x,
      y2: current.y,
      ...shapeStyle,
    }
  }
  if (tool === 'rect') {
    const rect = normalizeRect(start.x, start.y, current.x, current.y, canvas)
    return { id, kind: 'rect', ...rect, ...shapeStyle }
  }
  if (tool === 'ellipse') {
    const rect = normalizeRect(start.x, start.y, current.x, current.y, canvas)
    return { id, kind: 'ellipse', ...rect, ...shapeStyle }
  }
  const points = penPoints.length > 0 ? [...penPoints] : [start]
  return { id, kind: 'pen', points, ...shapeStyle }
}

// --- History ----------------------------------------------------------------

export interface AnnotationState {
  annotations: EditorAnnotation[]
  selectedId: string | null
  tool: AnnotationTool
  boxesShown: boolean
  past: EditorAnnotation[][]
  future: EditorAnnotation[][]
}

export function createAnnotationState(): AnnotationState {
  return {
    annotations: [],
    selectedId: null,
    tool: 'select',
    boxesShown: true,
    past: [],
    future: [],
  }
}

export type AnnotationAction =
  | { type: 'add'; annotation: EditorAnnotation }
  | { type: 'replace'; annotation: EditorAnnotation }
  | { type: 'delete'; id: string }
  | { type: 'select'; id: string | null }
  | { type: 'setTool'; tool: AnnotationTool }
  | { type: 'rebase'; dx: number; dy: number }
  | { type: 'undo' }
  | { type: 'redo' }

function commit(
  state: AnnotationState,
  annotations: EditorAnnotation[],
  selectedId: string | null,
): AnnotationState {
  return {
    ...state,
    annotations,
    selectedId,
    past: [...state.past, state.annotations],
    future: [],
  }
}

export function annotationReducer(
  state: AnnotationState,
  action: AnnotationAction,
): AnnotationState {
  switch (action.type) {
    case 'add': {
      if (state.annotations.length >= MAX_SCREENSHOT_EDITS) return state
      return commit(state, [...state.annotations, action.annotation], action.annotation.id)
    }
    case 'replace': {
      if (!state.annotations.some((annotation) => annotation.id === action.annotation.id))
        return state
      return commit(
        state,
        state.annotations.map((annotation) =>
          annotation.id === action.annotation.id ? action.annotation : annotation,
        ),
        action.annotation.id,
      )
    }
    case 'delete': {
      if (!state.annotations.some((annotation) => annotation.id === action.id)) return state
      return commit(
        state,
        state.annotations.filter((annotation) => annotation.id !== action.id),
        null,
      )
    }
    case 'select':
      return state.selectedId === action.id ? state : { ...state, selectedId: action.id }
    case 'setTool': {
      // The move tool only moves the crop frame, so an annotation selection
      // would give keyboard nudge/delete a target that the tool cannot use.
      const selectedId = action.tool === 'move' ? null : state.selectedId
      if (state.tool === action.tool && state.selectedId === selectedId) return state
      return { ...state, tool: action.tool, selectedId }
    }
    case 'rebase': {
      if (action.dx === 0 && action.dy === 0) return state
      const rebase = (list: EditorAnnotation[]): EditorAnnotation[] =>
        list.map((annotation) => shiftAnnotation(annotation, action.dx, action.dy))
      return {
        ...state,
        annotations: rebase(state.annotations),
        past: state.past.map(rebase),
        future: state.future.map(rebase),
      }
    }
    case 'undo': {
      const previous = state.past[state.past.length - 1]
      if (!previous) return state
      return {
        ...state,
        annotations: previous,
        selectedId: previous.some((annotation) => annotation.id === state.selectedId)
          ? state.selectedId
          : null,
        past: state.past.slice(0, -1),
        future: [state.annotations, ...state.future],
      }
    }
    case 'redo': {
      const next = state.future[0]
      if (!next) return state
      return {
        ...state,
        annotations: next,
        selectedId: next.some((annotation) => annotation.id === state.selectedId)
          ? state.selectedId
          : null,
        past: [...state.past, state.annotations],
        future: state.future.slice(1),
      }
    }
  }
}

/** True once anything that would change the saved screenshot has been edited. */
export function hasAnnotationEdits(state: AnnotationState): boolean {
  return state.annotations.length > 0
}

// --- Save payload -----------------------------------------------------------

export interface EncodedScreenshot {
  dataUrl: string
  mimeType: 'image/png' | 'image/jpeg'
  width: number
  height: number
}

export interface SavePayloadInput {
  draft: PickedScreenshotDraft
  crop: PickedBounds
  elements: readonly PickedElement[]
  overlays: readonly ElementOverlay[]
  annotations: readonly EditorAnnotation[]
  boxesShown: boolean
  encoded: EncodedScreenshot
}

/**
 * Builds the committed batch from the editor state. Free-text labels become
 * `texts`; element notes are normalized; element boxes contribute their labels
 * to `visibleLabels` whether or not they were drawn.
 */
export function buildSavePayload(input: SavePayloadInput): PickedScreenshotSave {
  const { draft, crop, elements, overlays, annotations, boxesShown, encoded } = input
  const texts: string[] = []
  for (const annotation of annotations) {
    if (annotation.kind !== 'text') continue
    const text = normalizeAnnotation(annotation.text, MAX_SCREENSHOT_TEXT_CHARS)
    if (text.length > 0) texts.push(text)
  }
  const screenshot: PickedScreenshot = {
    dataUrl: encoded.dataUrl,
    mimeType: encoded.mimeType,
    width: encoded.width,
    height: encoded.height,
    viewport: { width: draft.viewport.width, height: draft.viewport.height },
    crop: {
      x: Math.round(crop.x),
      y: Math.round(crop.y),
      width: Math.round(crop.width),
      height: Math.round(crop.height),
    },
    texts,
    boxesShown,
    visibleLabels: visibleLabels(overlays),
  }
  return {
    elements: elements.map((element) => ({
      ...element,
      annotation: normalizeAnnotation(element.annotation, MAX_ANNOTATION_CHARS),
    })),
    screenshot,
  }
}

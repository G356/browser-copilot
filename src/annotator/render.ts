/**
 * Canvas drawing for the crop stage and the annotation stage.
 *
 * The live preview and the exported image call the same renderers; only the
 * transform (and interactive-only selection chrome) differs. That is what keeps
 * the preview, the wrap geometry and the saved PNG/JPEG pixel-identical.
 *
 * @module annotator/render
 */

import type { PickedBounds } from '../lib/messages'
import type { RasterImage } from './image'
import {
  annotationBounds,
  annotationColorValue,
  buildElementCallout,
  clamp,
  expandBounds,
  fontString,
  layoutText,
  normalizeRect,
  STROKE_WIDTHS,
  textWrapWidth,
  TEXT_FONT_SIZE,
  TEXT_FONT_STACK,
  TEXT_LINE_HEIGHT,
  TEXT_PADDING,
  type EditorAnnotation,
  type ElementCallout,
  type ElementOverlay,
  type Point,
  type ShapeStyle,
  type TextMeasurer,
} from './model'

/** Content colors live in the saved image, so they do not follow the UI theme. */
const INDIGO = '#6366f1'
const OUTLINE = '#ffffff'
const TEXT_INK = '#ffffff'
const TEXT_FILL = 'rgba(15, 17, 21, 0.88)'
const SHADOW_INK = 'rgba(15, 17, 21, 0.75)'
const CROP_MASK = 'rgba(8, 10, 14, 0.58)'
const BADGE_RADIUS = 14
const ARROW_HEAD_LENGTH = 18
const ARROW_HEAD_SPREAD = 0.48

/** Canvas-backed text measurer; the same one drives hit testing and drawing. */
export function createMeasurer(ctx: CanvasRenderingContext2D): TextMeasurer {
  return (text, fontSize) => {
    ctx.font = fontString(fontSize)
    return ctx.measureText(text).width
  }
}

export interface AnnotationScene {
  image: RasterImage
  crop: PickedBounds
  overlays: readonly ElementOverlay[]
  annotations: readonly EditorAnnotation[]
  boxesShown: boolean
}

export interface AnnotationRenderOptions {
  /** Output pixels per logical crop pixel (1 for preview, scaled for export). */
  scaleX: number
  scaleY: number
  /** Draw the selection ring (preview only). */
  interactive?: boolean
  selectedId?: string | null
  /** Hide the annotation currently being edited in the text input. */
  hiddenAnnotationId?: string | null
  /** Hide the element callout currently being edited in the text input. */
  hiddenElementIndex?: number | null
}

export function renderAnnotationScene(
  ctx: CanvasRenderingContext2D,
  scene: AnnotationScene,
  options: AnnotationRenderOptions,
): void {
  const width = scene.crop.width
  const height = scene.crop.height
  const canvas: { width: number; height: number } = { width, height }
  ctx.save()
  ctx.setTransform(options.scaleX, 0, 0, options.scaleY, 0, 0)
  ctx.clearRect(0, 0, width, height)
  ctx.drawImage(scene.image.source, scene.crop.x, scene.crop.y, width, height, 0, 0, width, height)
  const measure = createMeasurer(ctx)
  if (scene.boxesShown) {
    for (const overlay of scene.overlays) drawElementBox(ctx, overlay, width, height)
    for (const overlay of scene.overlays) {
      if (overlay.elementIndex === options.hiddenElementIndex) continue
      const callout = buildElementCallout(overlay, canvas, measure)
      if (callout) drawElementCallout(ctx, callout)
    }
  }
  for (const annotation of scene.annotations) {
    if (annotation.id === options.hiddenAnnotationId) continue
    drawAnnotation(ctx, annotation, canvas, measure)
  }
  if (options.interactive) {
    const selected = scene.annotations.find(
      (annotation) =>
        annotation.id === options.selectedId && annotation.id !== options.hiddenAnnotationId,
    )
    if (selected) drawSelectionRing(ctx, annotationBounds(selected, canvas, measure))
  }
  ctx.restore()
}

export interface CropScene {
  image: RasterImage
  /** Current selection; while dragging this is the live rectangle. */
  rect: PickedBounds
  dragging: boolean
}

export interface CropSceneOptions {
  /** Draw the blue/white selection border (default true). */
  border?: boolean
  /** Draw the corner resize handles (default true). */
  handles?: boolean
}

/** Draws the full screenshot with everything outside `rect` dimmed. */
export function renderCropScene(
  ctx: CanvasRenderingContext2D,
  scene: CropScene,
  options: CropSceneOptions = {},
): void {
  const { image, rect, dragging } = scene
  const width = image.width
  const height = image.height
  const left = clamp(rect.x, 0, width)
  const top = clamp(rect.y, 0, height)
  const right = clamp(rect.x + rect.width, 0, width)
  const bottom = clamp(rect.y + rect.height, 0, height)
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, width, height)
  ctx.drawImage(image.source, 0, 0, width, height)

  ctx.fillStyle = CROP_MASK
  if (top > 0) ctx.fillRect(0, 0, width, top)
  if (bottom < height) ctx.fillRect(0, bottom, width, height - bottom)
  if (left > 0) ctx.fillRect(0, top, left, bottom - top)
  if (right < width) ctx.fillRect(right, top, width - right, bottom - top)

  if (options.border !== false) {
    ctx.lineJoin = 'round'
    ctx.strokeStyle = OUTLINE
    ctx.lineWidth = dragging ? 5 : 4
    ctx.strokeRect(left, top, right - left, bottom - top)
    ctx.strokeStyle = INDIGO
    ctx.lineWidth = 2
    ctx.strokeRect(left, top, right - left, bottom - top)
  }

  if (options.handles === false) {
    ctx.restore()
    return
  }
  // Handles sit just inside the corners so they stay visible on full-width crops.
  const handle = 12
  const corners: Point[] = [
    { x: left + handle / 2, y: top + handle / 2 },
    { x: right - handle / 2, y: top + handle / 2 },
    { x: left + handle / 2, y: bottom - handle / 2 },
    { x: right - handle / 2, y: bottom - handle / 2 },
  ]
  for (const corner of corners) {
    ctx.fillStyle = OUTLINE
    ctx.fillRect(corner.x - handle / 2, corner.y - handle / 2, handle, handle)
    ctx.strokeStyle = INDIGO
    ctx.lineWidth = 2
    ctx.strokeRect(corner.x - handle / 2, corner.y - handle / 2, handle, handle)
  }
  ctx.restore()
}

function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.min(radius, width / 2, height / 2)
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.lineTo(x + width - r, y)
  ctx.quadraticCurveTo(x + width, y, x + width, y + r)
  ctx.lineTo(x + width, y + height - r)
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height)
  ctx.lineTo(x + r, y + height)
  ctx.quadraticCurveTo(x, y + height, x, y + height - r)
  ctx.lineTo(x, y + r)
  ctx.quadraticCurveTo(x, y, x + r, y)
  ctx.closePath()
}

function drawElementBox(
  ctx: CanvasRenderingContext2D,
  overlay: ElementOverlay,
  canvasWidth: number,
  canvasHeight: number,
): void {
  const { box, label } = overlay
  ctx.save()
  ctx.lineJoin = 'round'
  ctx.strokeStyle = OUTLINE
  ctx.lineWidth = 7
  ctx.strokeRect(box.x, box.y, box.width, box.height)
  ctx.strokeStyle = INDIGO
  ctx.lineWidth = 4
  ctx.strokeRect(box.x, box.y, box.width, box.height)

  const radius = Math.min(BADGE_RADIUS, Math.max(8, Math.min(canvasWidth, canvasHeight) / 4))
  const centerX = clamp(box.x, radius, Math.max(radius, canvasWidth - radius))
  const centerY = clamp(box.y, radius, Math.max(radius, canvasHeight - radius))
  ctx.beginPath()
  ctx.arc(centerX, centerY, radius, 0, Math.PI * 2)
  ctx.fillStyle = INDIGO
  ctx.fill()
  ctx.strokeStyle = OUTLINE
  ctx.lineWidth = 3
  ctx.stroke()
  ctx.fillStyle = TEXT_INK
  ctx.font = `700 ${Math.round(radius)}px ${TEXT_FONT_STACK}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(String(label), centerX, centerY + 0.5)
  ctx.restore()
}

/** Element note callout: numbered badge plus wrapped text, clamped to the crop. */
function drawElementCallout(ctx: CanvasRenderingContext2D, callout: ElementCallout): void {
  ctx.save()
  roundedRectPath(ctx, callout.x, callout.y, callout.width, callout.height, 8)
  ctx.fillStyle = TEXT_FILL
  ctx.fill()
  ctx.strokeStyle = INDIGO
  ctx.lineWidth = 2
  ctx.stroke()

  const badgeRadius = 11
  const badgeCenterX = callout.x + TEXT_PADDING + badgeRadius
  const badgeCenterY = callout.y + TEXT_PADDING + badgeRadius
  ctx.beginPath()
  ctx.arc(badgeCenterX, badgeCenterY, badgeRadius, 0, Math.PI * 2)
  ctx.fillStyle = INDIGO
  ctx.fill()
  ctx.strokeStyle = OUTLINE
  ctx.lineWidth = 2
  ctx.stroke()
  ctx.fillStyle = TEXT_INK
  ctx.font = `700 13px ${TEXT_FONT_STACK}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(String(callout.label), badgeCenterX, badgeCenterY + 0.5)

  ctx.font = fontString(TEXT_FONT_SIZE)
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  callout.layout.lines.forEach((line, index) => {
    ctx.fillText(
      line,
      callout.textX,
      callout.textY + index * TEXT_LINE_HEIGHT + TEXT_LINE_HEIGHT / 2,
    )
  })
  ctx.restore()
}

function shapePaint(style: ShapeStyle | undefined): {
  color: string
  width: number
  underlay: number
} {
  const width = style
    ? (STROKE_WIDTHS.find((entry) => entry.id === style.strokeWidth)?.value ?? 4)
    : 4
  return { color: style ? annotationColorValue(style.color) : INDIGO, width, underlay: width + 4 }
}

function drawAnnotation(
  ctx: CanvasRenderingContext2D,
  annotation: EditorAnnotation,
  canvas: { width: number; height: number },
  measure: TextMeasurer,
): void {
  switch (annotation.kind) {
    case 'text':
      drawTextAnnotation(ctx, annotation, canvas, measure)
      return
    case 'arrow':
      drawArrowAnnotation(ctx, annotation)
      return
    case 'rect':
      drawRectAnnotation(ctx, annotation, canvas)
      return
    case 'ellipse':
      drawEllipseAnnotation(ctx, annotation, canvas)
      return
    case 'pen':
      drawPenAnnotation(ctx, annotation, canvas)
      return
  }
}

function drawTextAnnotation(
  ctx: CanvasRenderingContext2D,
  annotation: Extract<EditorAnnotation, { kind: 'text' }>,
  canvas: { width: number; height: number },
  measure: TextMeasurer,
): void {
  const layout = layoutText(annotation.text, textWrapWidth(canvas), measure)
  const block = {
    width: layout.width + TEXT_PADDING * 2,
    height: layout.height + TEXT_PADDING * 2,
  }
  ctx.save()
  roundedRectPath(ctx, annotation.x, annotation.y, block.width, block.height, 8)
  ctx.fillStyle = TEXT_FILL
  ctx.fill()
  ctx.strokeStyle = INDIGO
  ctx.lineWidth = 2
  ctx.stroke()
  ctx.fillStyle = annotation.style ? annotationColorValue(annotation.style.color) : TEXT_INK
  ctx.font = fontString(TEXT_FONT_SIZE)
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  layout.lines.forEach((line, index) => {
    ctx.fillText(
      line,
      annotation.x + TEXT_PADDING,
      annotation.y + TEXT_PADDING + index * TEXT_LINE_HEIGHT + TEXT_LINE_HEIGHT / 2,
    )
  })
  ctx.restore()
}

function arrowHeadPoints(annotation: Extract<EditorAnnotation, { kind: 'arrow' }>): {
  tip: Point
  left: Point
  right: Point
} {
  const angle = Math.atan2(annotation.y2 - annotation.y1, annotation.x2 - annotation.x1)
  return {
    tip: { x: annotation.x2, y: annotation.y2 },
    left: {
      x: annotation.x2 - ARROW_HEAD_LENGTH * Math.cos(angle - ARROW_HEAD_SPREAD),
      y: annotation.y2 - ARROW_HEAD_LENGTH * Math.sin(angle - ARROW_HEAD_SPREAD),
    },
    right: {
      x: annotation.x2 - ARROW_HEAD_LENGTH * Math.cos(angle + ARROW_HEAD_SPREAD),
      y: annotation.y2 - ARROW_HEAD_LENGTH * Math.sin(angle + ARROW_HEAD_SPREAD),
    },
  }
}

function drawArrowAnnotation(
  ctx: CanvasRenderingContext2D,
  annotation: Extract<EditorAnnotation, { kind: 'arrow' }>,
): void {
  const paint = shapePaint(annotation.style)
  const headWidth = Math.max(2, Math.round(paint.width / 2))
  const head = arrowHeadPoints(annotation)
  const traceHead = (): void => {
    ctx.beginPath()
    ctx.moveTo(head.tip.x, head.tip.y)
    ctx.lineTo(head.left.x, head.left.y)
    ctx.lineTo(head.right.x, head.right.y)
    ctx.closePath()
  }
  const traceShaft = (): void => {
    ctx.beginPath()
    ctx.moveTo(annotation.x1, annotation.y1)
    ctx.lineTo(annotation.x2, annotation.y2)
  }
  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  // White underlay so the chosen color reads on any screenshot.
  ctx.strokeStyle = OUTLINE
  ctx.fillStyle = OUTLINE
  ctx.lineWidth = paint.underlay
  traceShaft()
  ctx.stroke()
  ctx.lineWidth = headWidth + 4
  traceHead()
  ctx.fill()
  ctx.stroke()
  ctx.strokeStyle = paint.color
  ctx.fillStyle = paint.color
  ctx.lineWidth = paint.width
  traceShaft()
  ctx.stroke()
  ctx.lineWidth = headWidth
  traceHead()
  ctx.fill()
  ctx.stroke()
  ctx.restore()
}

function drawRectAnnotation(
  ctx: CanvasRenderingContext2D,
  annotation: Extract<EditorAnnotation, { kind: 'rect' }>,
  canvas: { width: number; height: number },
): void {
  const rect = normalizeRect(
    annotation.x,
    annotation.y,
    annotation.x + annotation.width,
    annotation.y + annotation.height,
    canvas,
  )
  const paint = shapePaint(annotation.style)
  ctx.save()
  ctx.lineJoin = 'round'
  ctx.fillStyle = paint.color
  ctx.globalAlpha = 0.14
  ctx.fillRect(rect.x, rect.y, rect.width, rect.height)
  ctx.globalAlpha = 1
  ctx.strokeStyle = OUTLINE
  ctx.lineWidth = paint.underlay
  ctx.strokeRect(rect.x, rect.y, rect.width, rect.height)
  ctx.strokeStyle = paint.color
  ctx.lineWidth = paint.width
  ctx.strokeRect(rect.x, rect.y, rect.width, rect.height)
  ctx.restore()
}

function drawEllipseAnnotation(
  ctx: CanvasRenderingContext2D,
  annotation: Extract<EditorAnnotation, { kind: 'ellipse' }>,
  canvas: { width: number; height: number },
): void {
  const rect = normalizeRect(
    annotation.x,
    annotation.y,
    annotation.x + annotation.width,
    annotation.y + annotation.height,
    canvas,
  )
  const rx = rect.width / 2
  const ry = rect.height / 2
  if (rx <= 0 || ry <= 0) return
  const cx = rect.x + rx
  const cy = rect.y + ry
  const paint = shapePaint(annotation.style)
  ctx.save()
  ctx.lineJoin = 'round'
  ctx.beginPath()
  ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2)
  ctx.fillStyle = paint.color
  ctx.globalAlpha = 0.14
  ctx.fill()
  ctx.globalAlpha = 1
  ctx.strokeStyle = OUTLINE
  ctx.lineWidth = paint.underlay
  ctx.stroke()
  ctx.strokeStyle = paint.color
  ctx.lineWidth = paint.width
  ctx.stroke()
  ctx.restore()
}

function drawPenAnnotation(
  ctx: CanvasRenderingContext2D,
  annotation: Extract<EditorAnnotation, { kind: 'pen' }>,
  canvas: { width: number; height: number },
): void {
  const paint = shapePaint(annotation.style)
  const points = annotation.points.map((point) => ({
    x: clamp(point.x, 0, canvas.width),
    y: clamp(point.y, 0, canvas.height),
  }))
  const first = points[0]
  if (!first) return
  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  if (points.length === 1) {
    const outerRadius = paint.width + 2
    const innerRadius = Math.max(1.5, paint.width * 0.75)
    ctx.beginPath()
    ctx.arc(first.x, first.y, outerRadius, 0, Math.PI * 2)
    ctx.fillStyle = OUTLINE
    ctx.fill()
    ctx.beginPath()
    ctx.arc(first.x, first.y, innerRadius, 0, Math.PI * 2)
    ctx.fillStyle = paint.color
    ctx.fill()
    ctx.restore()
    return
  }
  const trace = (): void => {
    ctx.beginPath()
    ctx.moveTo(first.x, first.y)
    for (let index = 1; index < points.length; index += 1) {
      const point = points[index]
      if (point) ctx.lineTo(point.x, point.y)
    }
  }
  ctx.strokeStyle = OUTLINE
  ctx.lineWidth = paint.underlay
  trace()
  ctx.stroke()
  ctx.strokeStyle = paint.color
  ctx.lineWidth = paint.width
  trace()
  ctx.stroke()
  ctx.restore()
}

function drawSelectionRing(ctx: CanvasRenderingContext2D, bounds: PickedBounds): void {
  const ring = expandBounds(bounds, 6)
  ctx.save()
  ctx.setLineDash([7, 5])
  ctx.lineWidth = 5
  ctx.strokeStyle = SHADOW_INK
  ctx.strokeRect(ring.x, ring.y, ring.width, ring.height)
  ctx.lineWidth = 2.5
  ctx.strokeStyle = OUTLINE
  ctx.strokeRect(ring.x, ring.y, ring.width, ring.height)
  ctx.restore()
}

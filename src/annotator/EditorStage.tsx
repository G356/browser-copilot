/**
 * Full-screen Feishu-style screenshot stage.
 *
 * The whole viewport capture is fitted to the window. Selection phase: drag to
 * frame an area (outside dimmed, live border + dimensions badge); a click
 * without dragging selects the full page. Releasing immediately locks the crop
 * and enters annotation: the screenshot stays in place, the crop stays clear,
 * the outside stays dimmed, and a floating icon toolbar appears under the
 * selection (flipping above, then sticking to the viewport bottom). Element
 * boxes, element-note callouts and user annotations are drawn inside the crop
 * with the same renderer the export uses.
 *
 * After release the frame can still be dragged from empty space inside the
 * selection in select mode, or from the dimmed area outside it in any tool, and
 * resized from eight handles. Any existing annotation (pen, text, shape) can
 * be dragged to a new position with every tool; the text tool distinguishes a
 * click (edit) from a drag (move). Crop coordinates stay in image pixels while
 * annotations live in crop-relative pixels, matching `model.ts` and `render.ts`;
 * moving the crop origin rebases every annotation (and undo/redo snapshot) so
 * free annotations stay fixed on the screenshot.
 *
 * @module annotator/EditorStage
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  Dispatch,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from 'react'
import type { Messages } from '../lib/i18n'
import type { PickedBounds, PickedElement, PickedScreenshotDraft } from '../lib/messages'
import {
  MAX_ANNOTATION_CHARS,
  MAX_SCREENSHOT_EDITS,
  MAX_SCREENSHOT_TEXT_CHARS,
  normalizeAnnotation,
} from '../lib/picked-context'
import type { RasterImage } from './image'
import {
  buildElementCallouts,
  calloutWrapWidth,
  clamp,
  clampTextPosition,
  createArrow,
  createEllipse,
  createPen,
  createRect,
  createTextAnnotation,
  DEFAULT_SHAPE_STYLE,
  DEFAULT_TEXT_STYLE,
  distance,
  draftShapeFromDrag,
  estimateTextWidth,
  fullImageCrop,
  hitTestAnnotation,
  hitTestElementCallout,
  layoutText,
  moveCrop,
  nextAnnotationId,
  resizeCrop,
  textWrapWidth,
  translateAnnotation,
  cropFromDrag,
  TEXT_FONT_SIZE,
  TEXT_LINE_HEIGHT,
  TEXT_PADDING,
  type AnnotationAction,
  type AnnotationColor,
  type AnnotationState,
  type CropHandle,
  type EditorAnnotation,
  type ElementCallout,
  type ElementOverlay,
  type Point,
  type ShapeStyle,
  type Size,
  type TextAnnotation,
  type TextMeasurer,
} from './model'
import {
  DRAG_THRESHOLD_PX,
  cropDisplayRect,
  fitImageToViewport,
  isUsableCrop,
  pageDimensions,
  placeBadge,
  placeToolbar,
} from './layout'
import { canvasPointFromClient, capturePointer, releasePointer } from './pointer'
import { createMeasurer, renderAnnotationScene, renderCropScene } from './render'
import { Toolbar, type DrawingTool } from './Toolbar'
import { useMeasuredSize } from './use-measured-size'

export interface EditorStageProps {
  t: Messages
  draft: PickedScreenshotDraft
  image: RasterImage
  phase: 'select' | 'annotate'
  crop: PickedBounds
  overlays: readonly ElementOverlay[]
  elements: readonly PickedElement[]
  onElementsChange: (elements: PickedElement[]) => void
  state: AnnotationState
  dispatch: Dispatch<AnnotationAction>
  onSelectCrop: (crop: PickedBounds) => void
  onConfirm: () => void
  onPin: () => void
  onDownload: () => void
  onCancel: () => void
  confirming: boolean
  pinning: boolean
  downloading: boolean
  saved: boolean
}

interface TextEdit {
  /** Existing free-text annotation being edited, or null. */
  annotationId: string | null
  /** Element whose note callout is being edited, or null. */
  elementIndex: number | null
  x: number
  y: number
  text: string
  /** Increments per editing session so the textarea can refocus. */
  session: number
}

type ShapeTool = 'arrow' | 'rect' | 'ellipse' | 'pen'

type DragState =
  | {
      kind: 'move'
      id: string
      start: Point
      startClient: Point
      original: EditorAnnotation
      preview: EditorAnnotation | null
      moved: boolean
      /** Text tool press on existing text: a plain click opens the editor. */
      editOnClick: boolean
    }
  | { kind: 'draw'; tool: ShapeTool; start: Point; points: Point[] }

interface SelectDrag {
  start: Point
  startClientX: number
  startClientY: number
  pointerId: number
}

interface CropDragState {
  kind: 'move' | 'resize'
  handle: CropHandle | null
  startCrop: PickedBounds
  startImage: Point
  /** Last crop applied during this drag; deltas are measured from it. */
  lastCrop: PickedBounds
  pointerId: number
}

/**
 * Keyboard events from inside the overlay's shadow root are retargeted to the
 * host when they reach the window listener, so inspect the composed path to
 * tell whether the user is typing in a field (Delete/Enter/Ctrl+Z must belong
 * to the field, not to the annotation shortcuts).
 */
function isEditableKeyboardEvent(event: KeyboardEvent): boolean {
  const path = typeof event.composedPath === 'function' ? event.composedPath() : []
  const nodes: (EventTarget | null)[] = path.length > 0 ? path : [event.target]
  return nodes.some((node) => {
    const element = node as HTMLElement | null
    if (!element || typeof element.tagName !== 'string') return false
    return (
      element.tagName === 'INPUT' ||
      element.tagName === 'TEXTAREA' ||
      element.tagName === 'SELECT' ||
      element.isContentEditable === true
    )
  })
}

const HANDLE_SIZE = 10
/** Annotation hit width in screen pixels, converted to crop pixels by the fit scale. */
const HIT_SLOP_PX = 8
const HANDLE_CURSORS: Record<CropHandle, string> = {
  n: 'cursor-ns-resize',
  s: 'cursor-ns-resize',
  e: 'cursor-ew-resize',
  w: 'cursor-ew-resize',
  nw: 'cursor-nwse-resize',
  se: 'cursor-nwse-resize',
  ne: 'cursor-nesw-resize',
  sw: 'cursor-nesw-resize',
}

const FALLBACK_BADGE: Size = { width: 76, height: 24 }
const FALLBACK_TOOLBAR_WIDTH = 430
const FALLBACK_TOOLBAR_HEIGHT = 42
const FALLBACK_STYLE_HEIGHT = 46
const FALLBACK_HINT_HEIGHT = 26

export function EditorStage({
  t,
  draft,
  image,
  phase,
  crop,
  overlays,
  elements,
  onElementsChange,
  state,
  dispatch,
  onSelectCrop,
  onConfirm,
  onPin,
  onDownload,
  onCancel,
  confirming,
  pinning,
  downloading,
  saved,
}: EditorStageProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const textInputRef = useRef<HTMLTextAreaElement | null>(null)
  const toolbarRef = useRef<HTMLDivElement | null>(null)
  const badgeRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<DragState | null>(null)
  const selectDragRef = useRef<SelectDrag | null>(null)
  const cropDragRef = useRef<CropDragState | null>(null)
  const editSessionRef = useRef(0)
  const cancelBlurRef = useRef(false)

  const [editing, setEditing] = useState<TextEdit | null>(null)
  const [draftShape, setDraftShape] = useState<EditorAnnotation | null>(null)
  const [movePreview, setMovePreview] = useState<EditorAnnotation | null>(null)
  const [liveRect, setLiveRect] = useState<PickedBounds | null>(null)
  const [shapeStyle, setShapeStyle] = useState<ShapeStyle>(() => ({ ...DEFAULT_SHAPE_STYLE }))
  const [textColor, setTextColor] = useState<AnnotationColor>(DEFAULT_TEXT_STYLE.color)
  const [isHoveringAnnotation, setIsHoveringAnnotation] = useState(false)
  const [viewport, setViewport] = useState<Size>(() => ({
    width: typeof window === 'undefined' ? 1280 : window.innerWidth,
    height: typeof window === 'undefined' ? 800 : window.innerHeight,
  }))

  const busy = confirming || pinning || downloading
  const editingDisabled = saved || busy
  const atEditLimit = state.annotations.length >= MAX_SCREENSHOT_EDITS
  const imageSize = useMemo<Size>(() => ({ width: image.width, height: image.height }), [image])
  const canvasSize = useMemo<Size>(
    () => ({ width: crop.width, height: crop.height }),
    [crop.width, crop.height],
  )
  const fit = useMemo(() => fitImageToViewport(imageSize, viewport), [imageSize, viewport])
  const cropDisplay = useMemo(() => cropDisplayRect(fit, crop), [fit, crop])

  useEffect(() => {
    const update = (): void => {
      setViewport((previous) => {
        const next = { width: window.innerWidth, height: window.innerHeight }
        return previous.width === next.width && previous.height === next.height ? previous : next
      })
    }
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [])

  const getMeasurer = useCallback((): TextMeasurer => {
    const ctx = canvasRef.current?.getContext('2d')
    return ctx ? createMeasurer(ctx) : estimateTextWidth
  }, [])

  const previewAnnotations = useMemo(() => {
    let list = state.annotations
    if (movePreview) {
      list = list.map((annotation) => (annotation.id === movePreview.id ? movePreview : annotation))
    }
    if (draftShape) list = [...list, draftShape]
    return list
  }, [state.annotations, movePreview, draftShape])

  // --- Drawing -------------------------------------------------------------
  // Selection phase paints the full screenshot + live dim mask. Annotation
  // phase paints the same full backdrop and composites the crop region through
  // the shared annotation renderer (identical geometry and wrapping as export).
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    if (phase === 'select') {
      const rect = liveRect ?? fullImageCrop(imageSize)
      renderCropScene(
        ctx,
        { image, rect, dragging: liveRect !== null },
        { border: false, handles: false },
      )
      return
    }
    renderCropScene(ctx, { image, rect: crop, dragging: false }, { border: false, handles: false })
    const cropCanvas = document.createElement('canvas')
    cropCanvas.width = Math.max(1, Math.round(crop.width))
    cropCanvas.height = Math.max(1, Math.round(crop.height))
    const cropCtx = cropCanvas.getContext('2d')
    if (!cropCtx) return
    renderAnnotationScene(
      cropCtx,
      {
        image,
        crop,
        overlays,
        annotations: previewAnnotations,
        boxesShown: state.boxesShown,
      },
      {
        scaleX: cropCanvas.width / Math.max(1, crop.width),
        scaleY: cropCanvas.height / Math.max(1, crop.height),
        hiddenAnnotationId: editing?.annotationId ?? null,
        hiddenElementIndex: editing?.elementIndex ?? null,
      },
    )
    ctx.drawImage(cropCanvas, crop.x, crop.y, crop.width, crop.height)
  }, [
    image,
    imageSize,
    phase,
    liveRect,
    crop,
    overlays,
    previewAnnotations,
    state.boxesShown,
    editing?.annotationId,
    editing?.elementIndex,
  ])

  // --- Toolbar / badge placement --------------------------------------------
  const styleToolActive = state.tool !== 'select' && state.tool !== 'move'
  const fallbackToolbarSize = useMemo<Size>(
    () => ({
      width: FALLBACK_TOOLBAR_WIDTH,
      height:
        FALLBACK_TOOLBAR_HEIGHT +
        (styleToolActive ? FALLBACK_STYLE_HEIGHT : 0) +
        FALLBACK_HINT_HEIGHT,
    }),
    [styleToolActive],
  )
  const toolbarSize = useMeasuredSize(toolbarRef, fallbackToolbarSize)
  const toolbarPlacement = placeToolbar({ crop: cropDisplay, viewport, toolbar: toolbarSize })
  const selectionRect = phase === 'select' ? liveRect : crop
  const selectionDisplay = selectionRect ? cropDisplayRect(fit, selectionRect) : null
  const showSelectionChrome = phase === 'annotate' || liveRect !== null
  const selectionDimensions = selectionRect
    ? pageDimensions(selectionRect, imageSize, draft.viewport)
    : null
  const badgeSize = useMeasuredSize(badgeRef, FALLBACK_BADGE)
  const badgePlacement =
    selectionDisplay && selectionDimensions
      ? placeBadge({ crop: selectionDisplay, viewport, badge: badgeSize })
      : null

  useEffect(() => {
    if (!editing) return
    const input = textInputRef.current
    if (!input) return
    input.focus()
    if (editing.annotationId || editing.elementIndex !== null) input.select()
    else input.setSelectionRange(input.value.length, input.value.length)
    // Only on a new editing session; typing must not steal the selection.
  }, [editing?.session])

  // --- Text editing ----------------------------------------------------------
  const commitEditing = useCallback((): void => {
    const current = editing
    if (!current) return
    setEditing(null)
    if (current.elementIndex !== null) {
      if (!elements[current.elementIndex]) return
      const annotation = normalizeAnnotation(current.text, MAX_ANNOTATION_CHARS)
      onElementsChange(
        elements.map((element, index) =>
          index === current.elementIndex ? { ...element, annotation } : element,
        ),
      )
      return
    }
    const normalized = normalizeAnnotation(current.text, MAX_SCREENSHOT_TEXT_CHARS)
    const measure = getMeasurer()
    if (normalized.length === 0) {
      if (current.annotationId) dispatch({ type: 'delete', id: current.annotationId })
      return
    }
    if (current.annotationId) {
      const existing = state.annotations.find(
        (annotation) => annotation.id === current.annotationId,
      )
      if (!existing || existing.kind !== 'text') return
      const position = clampTextPosition(
        { x: current.x, y: current.y },
        normalized,
        canvasSize,
        measure,
      )
      dispatch({
        type: 'replace',
        annotation: { ...existing, x: position.x, y: position.y, text: normalized },
      })
      return
    }
    if (state.annotations.length >= MAX_SCREENSHOT_EDITS) return
    const annotation = createTextAnnotation(
      nextAnnotationId(),
      { x: current.x, y: current.y },
      normalized,
      canvasSize,
      measure,
      { color: textColor },
    )
    if (annotation) dispatch({ type: 'add', annotation })
  }, [
    editing,
    elements,
    onElementsChange,
    canvasSize,
    getMeasurer,
    dispatch,
    state.annotations,
    textColor,
  ])

  const cancelEditing = useCallback((): void => {
    cancelBlurRef.current = true
    setEditing(null)
  }, [])

  const beginNewText = useCallback(
    (point: Point): void => {
      editSessionRef.current += 1
      cancelBlurRef.current = false
      const maxX = Math.max(0, crop.width - 120)
      const maxY = Math.max(0, crop.height - (TEXT_LINE_HEIGHT + TEXT_PADDING * 2))
      setEditing({
        annotationId: null,
        elementIndex: null,
        x: clamp(point.x, 0, maxX),
        y: clamp(point.y, 0, maxY),
        text: '',
        session: editSessionRef.current,
      })
    },
    [crop.width, crop.height],
  )

  const beginEditingText = useCallback(
    (annotation: TextAnnotation): void => {
      editSessionRef.current += 1
      cancelBlurRef.current = false
      setEditing({
        annotationId: annotation.id,
        elementIndex: null,
        x: annotation.x,
        y: annotation.y,
        text: annotation.text,
        session: editSessionRef.current,
      })
      dispatch({ type: 'select', id: annotation.id })
    },
    [dispatch],
  )

  const beginEditingElementCallout = useCallback((callout: ElementCallout): void => {
    editSessionRef.current += 1
    cancelBlurRef.current = false
    // Align the field's text column with the callout's text column so the note
    // does not jump when the badge reappears after committing.
    setEditing({
      annotationId: null,
      elementIndex: callout.elementIndex,
      x: callout.textX - TEXT_PADDING,
      y: callout.textY - TEXT_PADDING,
      text: callout.text,
      session: editSessionRef.current,
    })
  }, [])

  // --- Toolbar actions -------------------------------------------------------
  const handleSelectTool = useCallback(
    (tool: DrawingTool): void => {
      if (editingDisabled) return
      dispatch({ type: 'setTool', tool: state.tool === tool ? 'select' : tool })
    },
    [editingDisabled, dispatch, state.tool],
  )

  const handleUndo = useCallback((): void => {
    if (!editingDisabled) dispatch({ type: 'undo' })
  }, [editingDisabled, dispatch])

  // --- Keyboard --------------------------------------------------------------
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (isEditableKeyboardEvent(event)) return
      if (confirming || pinning || downloading) return
      if (saved) {
        if (event.key === 'Escape') {
          event.preventDefault()
          onCancel()
        }
        return
      }
      if (event.key === 'Escape') {
        if (selectDragRef.current) {
          event.preventDefault()
          selectDragRef.current = null
          setLiveRect(null)
          return
        }
        if (dragRef.current) {
          event.preventDefault()
          dragRef.current = null
          setDraftShape(null)
          setMovePreview(null)
          return
        }
        if (cropDragRef.current) {
          // Cancel a live frame drag/resize: restore the crop it started from and
          // undo any rebase applied during the drag.
          event.preventDefault()
          const drag = cropDragRef.current
          cropDragRef.current = null
          const rebaseDx = drag.lastCrop.x - drag.startCrop.x
          const rebaseDy = drag.lastCrop.y - drag.startCrop.y
          if (rebaseDx !== 0 || rebaseDy !== 0) {
            dispatch({ type: 'rebase', dx: rebaseDx, dy: rebaseDy })
          }
          onSelectCrop(drag.startCrop)
          return
        }
        if (state.selectedId) {
          event.preventDefault()
          dispatch({ type: 'select', id: null })
          return
        }
        event.preventDefault()
        onCancel()
        return
      }
      const modifier = event.ctrlKey || event.metaKey
      const key = event.key.toLowerCase()
      if (modifier && (key === 'z' || key === 'y')) {
        event.preventDefault()
        if (key === 'y' || event.shiftKey) dispatch({ type: 'redo' })
        else dispatch({ type: 'undo' })
        return
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        if (state.selectedId) {
          event.preventDefault()
          dispatch({ type: 'delete', id: state.selectedId })
        }
        return
      }
      if (event.key === 'Enter' && state.selectedId) {
        const selected = state.annotations.find((annotation) => annotation.id === state.selectedId)
        if (selected?.kind === 'text') {
          event.preventDefault()
          beginEditingText(selected)
        }
        return
      }
      if (state.selectedId && event.key.startsWith('Arrow')) {
        const selected = state.annotations.find((annotation) => annotation.id === state.selectedId)
        if (!selected) return
        event.preventDefault()
        const step = event.shiftKey ? 10 : 1
        const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0
        const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0
        const moved = translateAnnotation(selected, dx, dy, canvasSize, getMeasurer())
        dispatch({ type: 'replace', annotation: moved })
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [
    confirming,
    pinning,
    downloading,
    saved,
    dispatch,
    state.selectedId,
    state.annotations,
    canvasSize,
    getMeasurer,
    beginEditingText,
    onSelectCrop,
    onCancel,
  ])

  // --- Pointer mapping -------------------------------------------------------
  const imagePointFromEvent = (event: { clientX: number; clientY: number }): Point => {
    const canvas = canvasRef.current
    if (!canvas) return { x: 0, y: 0 }
    return canvasPointFromClient(canvas, imageSize, event.clientX, event.clientY)
  }

  const cropPointFromEvent = (event: {
    clientX: number
    clientY: number
  }): { point: Point; inside: boolean } => {
    const imagePoint = imagePointFromEvent(event)
    const rawX = imagePoint.x - crop.x
    const rawY = imagePoint.y - crop.y
    const inside =
      rawX >= -0.5 && rawY >= -0.5 && rawX <= crop.width + 0.5 && rawY <= crop.height + 0.5
    return {
      point: { x: clamp(rawX, 0, crop.width), y: clamp(rawY, 0, crop.height) },
      inside,
    }
  }

  // --- Crop frame drag/resize ------------------------------------------------
  /**
   * Applies a frame change live. Whenever the crop origin moves, annotations
   * (and their undo/redo snapshots) are rebased by the opposite delta so they
   * stay fixed on the screenshot. Frame changes never enter the undo stack.
   */
  const updateCropDrag = (next: PickedBounds): void => {
    const drag = cropDragRef.current
    if (!drag) return
    const previous = drag.lastCrop
    if (
      next.x === previous.x &&
      next.y === previous.y &&
      next.width === previous.width &&
      next.height === previous.height
    ) {
      return
    }
    const rebaseDx = previous.x - next.x
    const rebaseDy = previous.y - next.y
    if (rebaseDx !== 0 || rebaseDy !== 0) {
      dispatch({ type: 'rebase', dx: rebaseDx, dy: rebaseDy })
    }
    drag.lastCrop = next
    onSelectCrop(next)
  }

  const beginCropDrag = (
    event: { clientX: number; clientY: number; pointerId: number },
    kind: 'move' | 'resize',
    handle: CropHandle | null,
  ): void => {
    const canvas = canvasRef.current
    if (!canvas) return
    cropDragRef.current = {
      kind,
      handle,
      startCrop: { ...crop },
      startImage: imagePointFromEvent(event),
      lastCrop: { ...crop },
      pointerId: event.pointerId,
    }
    capturePointer(canvas, event.pointerId)
  }

  const handleCropHandlePointerDown = (
    event: ReactPointerEvent<HTMLElement>,
    handle: CropHandle,
  ): void => {
    if (event.button !== 0 || phase !== 'annotate' || editingDisabled) return
    if (editing) {
      // Commit an open text edit first; the next drag resizes the frame.
      commitEditing()
      return
    }
    event.preventDefault()
    event.stopPropagation()
    beginCropDrag(event, 'resize', handle)
  }

  // --- Pointer handlers ------------------------------------------------------
  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (event.button !== 0) return
    const canvas = canvasRef.current
    if (!canvas) return
    if (phase === 'select') {
      selectDragRef.current = {
        start: imagePointFromEvent(event),
        startClientX: event.clientX,
        startClientY: event.clientY,
        pointerId: event.pointerId,
      }
      setLiveRect(null)
      capturePointer(canvas, event.pointerId)
      return
    }
    if (editingDisabled) return
    if (editing) {
      // Commit the open text field; the next click can then target the canvas.
      commitEditing()
      return
    }
    if (state.tool === 'move') {
      // The move tool exists to reposition the crop frame only: it ignores
      // annotations and the dimmed backdrop and never draws or selects.
      beginCropDrag(event, 'move', null)
      return
    }
    const { point, inside } = cropPointFromEvent(event)
    const measure = getMeasurer()
    if (!inside) {
      if (state.tool === 'select' || state.tool === 'text') {
        dispatch({ type: 'select', id: null })
      }
      // Grabbing the dimmed area outside the selection drags the frame in any
      // tool; a plain click never moves it because no pointermove applies.
      beginCropDrag(event, 'move', null)
      return
    }
    // Existing annotations are movable with every tool: a press on one starts
    // a move drag instead of drawing or placing new content on top of it.
    const hitTolerance = Math.max(8, HIT_SLOP_PX / fit.scale)
    const hit = hitTestAnnotation(state.annotations, point, {
      canvas: canvasSize,
      measure,
      tolerance: hitTolerance,
    })
    if (hit) {
      dispatch({ type: 'select', id: hit.id })
      dragRef.current = {
        kind: 'move',
        id: hit.id,
        start: point,
        startClient: { x: event.clientX, y: event.clientY },
        original: hit,
        preview: null,
        moved: false,
        editOnClick: state.tool === 'text' && hit.kind === 'text',
      }
      capturePointer(canvas, event.pointerId)
      return
    }
    if (state.tool === 'select') {
      dispatch({ type: 'select', id: null })
      // Empty space inside the selection: select mode drags the whole frame.
      beginCropDrag(event, 'move', null)
      return
    }
    if (state.tool === 'text') {
      const callout = hitTestElementCallout(
        buildElementCallouts(overlays, canvasSize, measure),
        point,
      )
      if (callout) {
        beginEditingElementCallout(callout)
        return
      }
      dispatch({ type: 'select', id: null })
      beginNewText(point)
      return
    }
    if (atEditLimit) return
    dragRef.current = { kind: 'draw', tool: state.tool, start: point, points: [point] }
    capturePointer(canvas, event.pointerId)
  }

  const handlePointerMove = (event: ReactPointerEvent<HTMLElement>): void => {
    const canvas = canvasRef.current
    if (!canvas) return
    const cropDrag = cropDragRef.current
    if (cropDrag) {
      const point = imagePointFromEvent(event)
      const dx = point.x - cropDrag.startImage.x
      const dy = point.y - cropDrag.startImage.y
      if (cropDrag.kind === 'move') {
        updateCropDrag(moveCrop(cropDrag.startCrop, imageSize, dx, dy))
      } else if (cropDrag.handle) {
        updateCropDrag(resizeCrop(cropDrag.startCrop, imageSize, cropDrag.handle, dx, dy))
      }
      return
    }
    if (phase === 'select') {
      const drag = selectDragRef.current
      if (!drag) return
      const clientDistance = Math.hypot(
        event.clientX - drag.startClientX,
        event.clientY - drag.startClientY,
      )
      if (clientDistance < DRAG_THRESHOLD_PX) return
      setLiveRect(cropFromDrag(drag.start, imagePointFromEvent(event), imageSize))
      return
    }
    const drag = dragRef.current
    if (!drag) {
      // Hovering an annotation that a press would start dragging shows the
      // move cursor, using the same hit test the press uses.
      const { point, inside } = cropPointFromEvent(event)
      let isOverAnnotation = false
      if (inside && !editingDisabled && !editing && state.tool !== 'move') {
        const hitTolerance = Math.max(8, HIT_SLOP_PX / fit.scale)
        isOverAnnotation =
          hitTestAnnotation(state.annotations, point, {
            canvas: canvasSize,
            measure: getMeasurer(),
            tolerance: hitTolerance,
          }) !== null
      }
      setIsHoveringAnnotation((previous) =>
        previous === isOverAnnotation ? previous : isOverAnnotation,
      )
      return
    }
    if (drag.kind === 'move') {
      if (
        !drag.moved &&
        Math.hypot(event.clientX - drag.startClient.x, event.clientY - drag.startClient.y) <
          DRAG_THRESHOLD_PX
      ) {
        return
      }
      drag.moved = true
      const point = cropPointFromEvent(event).point
      const dx = point.x - drag.start.x
      const dy = point.y - drag.start.y
      const moved = translateAnnotation(drag.original, dx, dy, canvasSize, getMeasurer())
      drag.preview = moved
      setMovePreview(moved)
      return
    }
    const point = cropPointFromEvent(event).point
    if (drag.tool === 'pen') {
      const last = drag.points[drag.points.length - 1]
      if (!last || distance(last, point) >= 2) drag.points.push(point)
    }
    setDraftShape(
      draftShapeFromDrag(drag.tool, drag.start, point, drag.points, canvasSize, shapeStyle),
    )
  }

  const handlePointerUp = (event: ReactPointerEvent<HTMLElement>): void => {
    const canvas = canvasRef.current
    if (!canvas) return
    releasePointer(canvas, event.pointerId)
    if (cropDragRef.current) {
      // Crop updates were applied live; finishing only drops the drag state.
      cropDragRef.current = null
      return
    }
    const selectDrag = selectDragRef.current
    if (selectDrag) {
      selectDragRef.current = null
      const finalPoint = imagePointFromEvent(event)
      const clientDistance = Math.hypot(
        event.clientX - selectDrag.startClientX,
        event.clientY - selectDrag.startClientY,
      )
      setLiveRect(null)
      if (clientDistance < DRAG_THRESHOLD_PX) {
        onSelectCrop(fullImageCrop(imageSize))
        return
      }
      const nextCrop = cropFromDrag(selectDrag.start, finalPoint, imageSize)
      onSelectCrop(isUsableCrop(nextCrop) ? nextCrop : fullImageCrop(imageSize))
      return
    }
    const drag = dragRef.current
    if (!drag) return
    dragRef.current = null
    if (drag.kind === 'move') {
      setMovePreview(null)
      if (!drag.moved) {
        if (drag.editOnClick && drag.original.kind === 'text') {
          beginEditingText(drag.original)
        }
        return
      }
      if (drag.preview && JSON.stringify(drag.preview) !== JSON.stringify(drag.original)) {
        dispatch({ type: 'replace', annotation: drag.preview })
      }
      return
    }
    setDraftShape(null)
    const point = cropPointFromEvent(event).point
    let annotation: EditorAnnotation | null = null
    if (drag.tool === 'arrow') {
      annotation = createArrow(nextAnnotationId(), drag.start, point, canvasSize, shapeStyle)
    } else if (drag.tool === 'rect') {
      annotation = createRect(nextAnnotationId(), drag.start, point, canvasSize, shapeStyle)
    } else if (drag.tool === 'ellipse') {
      annotation = createEllipse(nextAnnotationId(), drag.start, point, canvasSize, shapeStyle)
    } else {
      const last = drag.points[drag.points.length - 1]
      if (!last || distance(last, point) >= 1) drag.points.push(point)
      annotation = createPen(nextAnnotationId(), drag.points, canvasSize, shapeStyle)
    }
    if (annotation) dispatch({ type: 'add', annotation })
  }

  const handlePointerCancel = (event: ReactPointerEvent<HTMLElement>): void => {
    const canvas = canvasRef.current
    if (canvas) releasePointer(canvas, event.pointerId)
    selectDragRef.current = null
    dragRef.current = null
    cropDragRef.current = null
    setLiveRect(null)
    setDraftShape(null)
    setMovePreview(null)
  }

  const handlePointerLeave = (): void => {
    setIsHoveringAnnotation(false)
  }

  const handleMouseDown = (event: ReactMouseEvent<HTMLCanvasElement>): void => {
    // The text tool focuses its inline field during pointerdown; preventing the
    // mousedown default keeps the canvas from stealing that focus. Selection and
    // drawing also suppress native text selection / focus jumps.
    if (phase === 'select' || state.tool === 'text' || state.tool === 'move' || editing) {
      event.preventDefault()
    }
  }

  const handleDoubleClick = (event: ReactMouseEvent<HTMLCanvasElement>): void => {
    if (phase !== 'annotate' || editingDisabled || editing) return
    if (state.tool === 'move') return
    const { point, inside } = cropPointFromEvent(event)
    if (!inside) return
    const measure = getMeasurer()
    const hit = hitTestAnnotation(state.annotations, point, { canvas: canvasSize, measure })
    if (hit && hit.kind === 'text') {
      beginEditingText(hit)
      return
    }
    const callout = hitTestElementCallout(
      buildElementCallouts(overlays, canvasSize, measure),
      point,
    )
    if (callout) beginEditingElementCallout(callout)
  }

  const handleTextChange = (event: React.ChangeEvent<HTMLTextAreaElement>): void => {
    const value = event.target.value
    setEditing((current) => (current ? { ...current, text: value } : current))
  }

  const handleTextKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    const native = event.nativeEvent
    if (native.isComposing || native.keyCode === 229) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      cancelEditing()
      return
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      commitEditing()
    }
  }

  const handleTextBlur = (): void => {
    if (cancelBlurRef.current) {
      cancelBlurRef.current = false
      return
    }
    commitEditing()
  }

  // --- Inline text field sizing ---------------------------------------------
  const editingWrapWidth =
    editing && editing.elementIndex !== null
      ? calloutWrapWidth(canvasSize)
      : textWrapWidth(canvasSize)
  const editingLayout = editing
    ? layoutText(editing.text.length > 0 ? editing.text : 'M', editingWrapWidth, getMeasurer())
    : null
  const editingOuterWidth = editingLayout
    ? Math.min(editingWrapWidth, editingLayout.width) + TEXT_PADDING * 2 + 2
    : 0
  const editingWidth = editing
    ? Math.min(Math.max(160, editingOuterWidth), Math.max(160, crop.width - editing.x)) * fit.scale
    : 0
  const editingRows = editing ? Math.min(10, Math.max(1, editing.text.split('\n').length)) : 1

  const handleInset = HANDLE_SIZE / 2
  const cropHandles: { handle: CropHandle; left: number; top: number }[] = []
  if (phase === 'annotate' && !editingDisabled) {
    // Keep the handles fully on-screen even when the crop touches a viewport edge
    // (e.g. the full-page selection), so every handle stays grabbable.
    const left = clamp(
      cropDisplay.left,
      handleInset,
      Math.max(handleInset, viewport.width - handleInset),
    )
    const right = clamp(
      cropDisplay.left + cropDisplay.width,
      handleInset,
      Math.max(handleInset, viewport.width - handleInset),
    )
    const top = clamp(
      cropDisplay.top,
      handleInset,
      Math.max(handleInset, viewport.height - handleInset),
    )
    const bottom = clamp(
      cropDisplay.top + cropDisplay.height,
      handleInset,
      Math.max(handleInset, viewport.height - handleInset),
    )
    const midX = (left + right) / 2
    const midY = (top + bottom) / 2
    cropHandles.push(
      { handle: 'nw', left, top },
      { handle: 'n', left: midX, top },
      { handle: 'ne', left: right, top },
      { handle: 'e', left: right, top: midY },
      { handle: 'se', left: right, top: bottom },
      { handle: 's', left: midX, top: bottom },
      { handle: 'sw', left, top: bottom },
      { handle: 'w', left, top: midY },
    )
  }

  const cursorClass =
    phase === 'select'
      ? 'cursor-crosshair'
      : state.tool === 'move' || isHoveringAnnotation
        ? 'cursor-move'
        : state.tool === 'select'
          ? 'cursor-default'
          : state.tool === 'text'
            ? 'cursor-text'
            : 'cursor-crosshair'

  return (
    <div className="fixed inset-0 overflow-hidden bg-bg font-sans text-ink select-none">
      <canvas
        ref={canvasRef}
        width={Math.max(1, Math.round(image.width))}
        height={Math.max(1, Math.round(image.height))}
        role="img"
        aria-label={t.annotatorCanvasLabel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onPointerLeave={handlePointerLeave}
        onMouseDown={handleMouseDown}
        onDoubleClick={handleDoubleClick}
        className={`absolute z-0 block touch-none ${cursorClass}`}
        style={{
          left: fit.rect.left,
          top: fit.rect.top,
          width: fit.rect.width,
          height: fit.rect.height,
        }}
      />

      {selectionDisplay && selectionDimensions && showSelectionChrome ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute z-10 border-2 border-accent"
          style={{
            left: selectionDisplay.left,
            top: selectionDisplay.top,
            width: selectionDisplay.width,
            height: selectionDisplay.height,
          }}
        />
      ) : null}

      {badgePlacement && selectionDimensions && showSelectionChrome ? (
        <div
          ref={badgeRef}
          className="pointer-events-none absolute z-20 rounded-md border border-border bg-panel/95 px-1.5 py-0.5 text-[11px] leading-4 font-medium tabular-nums text-ink shadow-menu"
          style={{ left: badgePlacement.left, top: badgePlacement.top }}
        >
          {selectionDimensions.width} × {selectionDimensions.height}
        </div>
      ) : null}

      {phase === 'select' ? (
        <div className="pointer-events-none absolute left-1/2 top-4 z-20 -translate-x-1/2 rounded-lg border border-border bg-panel/95 px-3 py-1.5 text-xs text-muted shadow-menu">
          {t.annotatorSelectHint}
        </div>
      ) : null}

      {phase === 'annotate' ? (
        <div
          ref={toolbarRef}
          className="pointer-events-auto absolute z-20 flex flex-col items-center gap-2"
          style={{ left: toolbarPlacement.left, top: toolbarPlacement.top }}
        >
          <Toolbar
            t={t}
            tool={state.tool}
            editingDisabled={editingDisabled}
            onSelectTool={handleSelectTool}
            canUndo={state.past.length > 0}
            onUndo={handleUndo}
            shapeStyle={shapeStyle}
            onShapeStyleChange={setShapeStyle}
            textColor={textColor}
            onTextColorChange={setTextColor}
            confirming={confirming}
            pinning={pinning}
            downloading={downloading}
            saved={saved}
            onPin={onPin}
            onDownload={onDownload}
            onCancel={onCancel}
            onConfirm={onConfirm}
          />
          {/* The hint slot keeps its size even while hidden so committing an
              open text field never shifts the toolbar under the pointer (which
              would swallow the Confirm click on a bottom-anchored toolbar). */}
          <div
            aria-hidden={!editing}
            className={`pointer-events-none rounded-md border px-2 py-1 text-[11px] shadow-menu ${
              editing ? 'border-border bg-panel/95 text-muted' : 'invisible border-transparent'
            }`}
          >
            {t.annotatorTextInputHint}
          </div>
        </div>
      ) : null}

      {cropHandles.map(({ handle, left, top }) => (
        <div
          key={handle}
          data-crop-handle={handle}
          aria-hidden="true"
          onPointerDown={(event) => handleCropHandlePointerDown(event, handle)}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          className={`absolute z-30 touch-none rounded-[2px] border-2 border-accent bg-panel shadow-sm ${HANDLE_CURSORS[handle]}`}
          style={{
            left,
            top,
            width: HANDLE_SIZE,
            height: HANDLE_SIZE,
            transform: 'translate(-50%, -50%)',
          }}
        />
      ))}

      {editing ? (
        <textarea
          ref={textInputRef}
          value={editing.text}
          onChange={handleTextChange}
          onKeyDown={handleTextKeyDown}
          onBlur={handleTextBlur}
          rows={editingRows}
          maxLength={
            editing.elementIndex !== null ? MAX_ANNOTATION_CHARS : MAX_SCREENSHOT_TEXT_CHARS
          }
          placeholder={t.annotatorTextInputPlaceholder}
          aria-label={t.annotatorToolText}
          spellCheck
          className="absolute z-30 resize-none overflow-hidden rounded-lg border border-accent bg-panel font-semibold text-ink shadow-menu outline-none placeholder:text-faint"
          style={{
            left: fit.rect.left + (crop.x + editing.x) * fit.scale,
            top: fit.rect.top + (crop.y + editing.y) * fit.scale,
            width: editingWidth,
            fontSize: TEXT_FONT_SIZE * fit.scale,
            lineHeight: `${TEXT_LINE_HEIGHT * fit.scale}px`,
            padding: TEXT_PADDING * fit.scale,
          }}
        />
      ) : null}
    </div>
  )
}

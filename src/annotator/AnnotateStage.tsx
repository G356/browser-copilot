/**
 * Second step of the screenshot editor: draw annotations over the cropped
 * image, move/delete them, undo/redo, toggle element boxes and edit element
 * notes. The canvas preview and the saved image share the renderer, so what is
 * shown here is what the MCP assistant receives.
 *
 * @module annotator/AnnotateStage
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  Dispatch,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from 'react'
import {
  ArrowUpRight,
  Check,
  CircleAlert,
  Eye,
  EyeOff,
  MousePointer2,
  Pencil,
  Redo2,
  Square,
  Trash2,
  Type,
  Undo2,
} from 'lucide-react'
import type { Messages } from '../lib/i18n'
import type { PickedBounds, PickedElement } from '../lib/messages'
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
  createPen,
  createRect,
  createTextAnnotation,
  distance,
  draftShapeFromDrag,
  estimateTextWidth,
  hitTestAnnotation,
  hitTestElementCallout,
  layoutText,
  nextAnnotationId,
  textWrapWidth,
  translateAnnotation,
  TEXT_FONT_SIZE,
  TEXT_LINE_HEIGHT,
  TEXT_PADDING,
  type AnnotationAction,
  type AnnotationState,
  type AnnotationTool,
  type EditorAnnotation,
  type ElementCallout,
  type ElementOverlay,
  type Point,
  type TextAnnotation,
  type TextMeasurer,
} from './model'
import { NotesPanel } from './NotesPanel'
import { canvasPointFromClient, capturePointer, releasePointer } from './pointer'
import { createMeasurer, renderAnnotationScene } from './render'
import { TOOL_BUTTON_ACTIVE, TOOL_BUTTON_BASE, TOOL_BUTTON_IDLE } from './ui'

export interface AnnotateStageProps {
  t: Messages
  image: RasterImage
  crop: PickedBounds
  overlays: readonly ElementOverlay[]
  state: AnnotationState
  dispatch: Dispatch<AnnotationAction>
  elements: readonly PickedElement[]
  onElementsChange: (elements: PickedElement[]) => void
  saving: boolean
  saved: boolean
  saveError: { detail?: string } | null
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

type DragState =
  | {
      kind: 'move'
      id: string
      start: Point
      original: EditorAnnotation
      preview: EditorAnnotation | null
    }
  | { kind: 'draw'; tool: 'arrow' | 'rect' | 'pen'; start: Point; points: Point[] }

type ToolLabelKey =
  | 'annotatorToolSelect'
  | 'annotatorToolText'
  | 'annotatorToolArrow'
  | 'annotatorToolRect'
  | 'annotatorToolPen'

const TOOL_ITEMS: { tool: AnnotationTool; Icon: typeof MousePointer2; labelKey: ToolLabelKey }[] = [
  { tool: 'select', Icon: MousePointer2, labelKey: 'annotatorToolSelect' },
  { tool: 'text', Icon: Type, labelKey: 'annotatorToolText' },
  { tool: 'arrow', Icon: ArrowUpRight, labelKey: 'annotatorToolArrow' },
  { tool: 'rect', Icon: Square, labelKey: 'annotatorToolRect' },
  { tool: 'pen', Icon: Pencil, labelKey: 'annotatorToolPen' },
]

export function AnnotateStage({
  t,
  image,
  crop,
  overlays,
  state,
  dispatch,
  elements,
  onElementsChange,
  saving,
  saved,
  saveError,
}: AnnotateStageProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const textInputRef = useRef<HTMLTextAreaElement | null>(null)
  const dragRef = useRef<DragState | null>(null)
  const editSessionRef = useRef(0)
  const cancelBlurRef = useRef(false)
  const [editing, setEditing] = useState<TextEdit | null>(null)
  const [draftShape, setDraftShape] = useState<EditorAnnotation | null>(null)
  const [movePreview, setMovePreview] = useState<EditorAnnotation | null>(null)
  const [stageScale, setStageScale] = useState(1)

  const canvasSize = useMemo(
    () => ({ width: crop.width, height: crop.height }),
    [crop.width, crop.height],
  )
  const canvasWidth = Math.max(1, Math.round(crop.width))
  const canvasHeight = Math.max(1, Math.round(crop.height))
  const interactionDisabled = saving || saved
  const atEditLimit = state.annotations.length >= MAX_SCREENSHOT_EDITS
  const drawingDisabled = interactionDisabled || atEditLimit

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

  // Live preview: same renderer and geometry as the export, at 1:1 crop pixels.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    renderAnnotationScene(
      ctx,
      {
        image,
        crop,
        overlays,
        annotations: previewAnnotations,
        boxesShown: state.boxesShown,
      },
      {
        scaleX: 1,
        scaleY: 1,
        interactive: true,
        selectedId: state.selectedId,
        hiddenAnnotationId: editing?.annotationId ?? null,
        hiddenElementIndex: editing?.elementIndex ?? null,
      },
    )
  }, [
    image,
    crop,
    overlays,
    previewAnnotations,
    state.boxesShown,
    state.selectedId,
    editing?.annotationId,
    editing?.elementIndex,
  ])

  // The inline text field is positioned in CSS pixels; track the canvas scale.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const update = (): void => {
      const rect = canvas.getBoundingClientRect()
      if (rect.width > 0 && crop.width > 0) setStageScale(rect.width / crop.width)
    }
    update()
    window.addEventListener('resize', update)
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null
    observer?.observe(canvas)
    return () => {
      window.removeEventListener('resize', update)
      observer?.disconnect()
    }
  }, [crop.width, crop.height])

  useEffect(() => {
    if (!editing) return
    const input = textInputRef.current
    if (!input) return
    input.focus()
    if (editing.annotationId || editing.elementIndex !== null) input.select()
    else input.setSelectionRange(input.value.length, input.value.length)
    // Only on a new editing session; typing must not steal the selection.
  }, [editing?.session])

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
    )
    if (annotation) dispatch({ type: 'add', annotation })
  }, [editing, elements, onElementsChange, canvasSize, getMeasurer, dispatch, state.annotations])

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
    // Align the field's text column with the callout's text column so the
    // note does not jump when the badge reappears after committing.
    setEditing({
      annotationId: null,
      elementIndex: callout.elementIndex,
      x: callout.textX - TEXT_PADDING,
      y: callout.textY - TEXT_PADDING,
      text: callout.text,
      session: editSessionRef.current,
    })
  }, [])

  // Keyboard: Delete/Backspace, Ctrl/Cmd+Z, Shift+Z/Ctrl+Y, arrows nudge, Esc.
  useEffect(() => {
    if (saving || saved) return
    const handleKeyDown = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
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
      if (event.key === 'Escape') {
        if (dragRef.current) {
          dragRef.current = null
          setDraftShape(null)
          setMovePreview(null)
          return
        }
        if (state.selectedId) dispatch({ type: 'select', id: null })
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
    saving,
    saved,
    dispatch,
    state.selectedId,
    state.annotations,
    canvasSize,
    getMeasurer,
    beginEditingText,
  ])

  const pointFromEvent = (
    event: { clientX: number; clientY: number },
    canvas: HTMLCanvasElement,
  ): Point => canvasPointFromClient(canvas, canvasSize, event.clientX, event.clientY)

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (interactionDisabled || event.button !== 0) return
    const canvas = event.currentTarget
    if (editing) {
      // Commit the open text field; the next click can then target the canvas.
      commitEditing()
      return
    }
    const point = pointFromEvent(event, canvas)
    const measure = getMeasurer()
    if (state.tool === 'select') {
      const hit = hitTestAnnotation(state.annotations, point, { canvas: canvasSize, measure })
      if (!hit) {
        dispatch({ type: 'select', id: null })
        return
      }
      dispatch({ type: 'select', id: hit.id })
      dragRef.current = { kind: 'move', id: hit.id, start: point, original: hit, preview: null }
      capturePointer(canvas, event.pointerId)
      return
    }
    if (state.tool === 'text') {
      const hit = hitTestAnnotation(state.annotations, point, { canvas: canvasSize, measure })
      if (hit && hit.kind === 'text') {
        beginEditingText(hit)
        return
      }
      const callout = state.boxesShown
        ? hitTestElementCallout(buildElementCallouts(overlays, canvasSize, measure), point)
        : null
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

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    const drag = dragRef.current
    if (!drag) return
    const point = pointFromEvent(event, event.currentTarget)
    if (drag.kind === 'move') {
      const dx = point.x - drag.start.x
      const dy = point.y - drag.start.y
      if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) return
      const moved = translateAnnotation(drag.original, dx, dy, canvasSize, getMeasurer())
      drag.preview = moved
      setMovePreview(moved)
      return
    }
    if (drag.tool === 'pen') {
      const last = drag.points[drag.points.length - 1]
      if (!last || distance(last, point) >= 2) drag.points.push(point)
    }
    setDraftShape(draftShapeFromDrag(drag.tool, drag.start, point, drag.points, canvasSize))
  }

  const finishDrag = (event: ReactPointerEvent<HTMLCanvasElement>, cancelled: boolean): void => {
    const drag = dragRef.current
    if (!drag) return
    dragRef.current = null
    releasePointer(event.currentTarget, event.pointerId)
    if (drag.kind === 'move') {
      setMovePreview(null)
      if (
        !cancelled &&
        drag.preview &&
        JSON.stringify(drag.preview) !== JSON.stringify(drag.original)
      ) {
        dispatch({ type: 'replace', annotation: drag.preview })
      }
      return
    }
    setDraftShape(null)
    if (cancelled) return
    const point = pointFromEvent(event, event.currentTarget)
    let annotation: EditorAnnotation | null = null
    if (drag.tool === 'arrow') {
      annotation = createArrow(nextAnnotationId(), drag.start, point, canvasSize)
    } else if (drag.tool === 'rect') {
      annotation = createRect(nextAnnotationId(), drag.start, point, canvasSize)
    } else {
      const last = drag.points[drag.points.length - 1]
      if (!last || distance(last, point) >= 1) drag.points.push(point)
      annotation = createPen(nextAnnotationId(), drag.points, canvasSize)
    }
    if (annotation) dispatch({ type: 'add', annotation })
  }

  const handleMouseDown = (event: ReactMouseEvent<HTMLCanvasElement>): void => {
    // The text tool focuses its inline field during pointerdown; the canvas is
    // focusable for keyboard shortcuts, so stop mousedown from stealing focus
    // (which would blur and immediately commit the empty field).
    if (state.tool === 'text' || editing) event.preventDefault()
  }

  const handleDoubleClick = (event: ReactMouseEvent<HTMLCanvasElement>): void => {
    if (interactionDisabled || editing) return
    const point = pointFromEvent(event, event.currentTarget)
    const measure = getMeasurer()
    const hit = hitTestAnnotation(state.annotations, point, { canvas: canvasSize, measure })
    if (hit && hit.kind === 'text') {
      beginEditingText(hit)
      return
    }
    if (!state.boxesShown) return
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

  const cursorClass =
    state.tool === 'select'
      ? 'cursor-default'
      : state.tool === 'text'
        ? 'cursor-text'
        : 'cursor-crosshair'

  // Size the inline field to the current text so it grows while typing. The
  // wrap width matches the renderer: callouts reserve a badge column.
  const editingWrapWidth =
    editing && editing.elementIndex !== null ? calloutWrapWidth(crop) : textWrapWidth(crop)
  const editingLayout = editing
    ? layoutText(editing.text.length > 0 ? editing.text : 'M', editingWrapWidth, getMeasurer())
    : null
  const editingOuterWidth = editingLayout
    ? Math.min(editingWrapWidth, editingLayout.width) + TEXT_PADDING * 2 + 2
    : 0
  const editingWidth = editing
    ? Math.min(Math.max(160, editingOuterWidth), Math.max(160, crop.width - editing.x)) * stageScale
    : 0
  const editingRows = editing ? Math.min(10, Math.max(1, editing.text.split('\n').length)) : 1

  return (
    <main className="mx-auto flex w-full max-w-[1600px] flex-1 flex-col gap-3 px-4 py-4 lg:flex-row lg:items-start">
      <section className="flex min-w-0 flex-1 flex-col gap-3">
        {saved ? (
          <div
            role="status"
            className="flex items-center gap-2 rounded-lg border border-ok/30 bg-ok-surface px-3 py-2 text-[13px] text-ok"
          >
            <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{t.annotatorSaved}</span>
          </div>
        ) : null}
        {saveError ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-err bg-err-surface px-3 py-2 text-[13px] text-err"
          >
            <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <p>{t.annotatorSaveFailed}</p>
              {saveError.detail ? (
                <p className="mt-0.5 text-xs break-words opacity-90">{saveError.detail}</p>
              ) : null}
            </div>
          </div>
        ) : null}

        <div
          role="toolbar"
          aria-label={t.annotatorAnnotateTitle}
          className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-panel p-1.5"
        >
          {TOOL_ITEMS.map(({ tool, Icon, labelKey }) => {
            const label = t[labelKey]
            const active = state.tool === tool
            const disabled = tool === 'select' ? interactionDisabled : drawingDisabled
            return (
              <button
                key={tool}
                type="button"
                aria-label={label}
                aria-pressed={active}
                title={label}
                disabled={disabled}
                onClick={() => dispatch({ type: 'setTool', tool })}
                className={`${TOOL_BUTTON_BASE} ${active ? TOOL_BUTTON_ACTIVE : TOOL_BUTTON_IDLE}`}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                <span className="hidden sm:inline">{label}</span>
              </button>
            )
          })}
          <span aria-hidden="true" className="mx-1 h-5 w-px bg-border" />
          <button
            type="button"
            aria-label={t.annotatorUndo}
            title={t.annotatorUndo}
            disabled={interactionDisabled || state.past.length === 0}
            onClick={() => dispatch({ type: 'undo' })}
            className={`${TOOL_BUTTON_BASE} ${TOOL_BUTTON_IDLE}`}
          >
            <Undo2 className="h-4 w-4" aria-hidden="true" />
            <span className="hidden 2xl:inline">{t.annotatorUndo}</span>
          </button>
          <button
            type="button"
            aria-label={t.annotatorRedo}
            title={t.annotatorRedo}
            disabled={interactionDisabled || state.future.length === 0}
            onClick={() => dispatch({ type: 'redo' })}
            className={`${TOOL_BUTTON_BASE} ${TOOL_BUTTON_IDLE}`}
          >
            <Redo2 className="h-4 w-4" aria-hidden="true" />
            <span className="hidden 2xl:inline">{t.annotatorRedo}</span>
          </button>
          <button
            type="button"
            aria-label={t.annotatorDelete}
            title={t.annotatorDelete}
            disabled={interactionDisabled || state.selectedId === null}
            onClick={() => {
              if (state.selectedId) dispatch({ type: 'delete', id: state.selectedId })
            }}
            className={`${TOOL_BUTTON_BASE} ${TOOL_BUTTON_IDLE}`}
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            <span className="hidden 2xl:inline">{t.annotatorDelete}</span>
          </button>
          <span aria-hidden="true" className="mx-1 h-5 w-px bg-border" />
          <button
            type="button"
            aria-label={state.boxesShown ? t.annotatorHideBoxes : t.annotatorShowBoxes}
            title={state.boxesShown ? t.annotatorHideBoxes : t.annotatorShowBoxes}
            aria-pressed={state.boxesShown}
            disabled={interactionDisabled}
            onClick={() => dispatch({ type: 'toggleBoxes' })}
            className={`${TOOL_BUTTON_BASE} ${state.boxesShown ? TOOL_BUTTON_ACTIVE : TOOL_BUTTON_IDLE}`}
          >
            {state.boxesShown ? (
              <Eye className="h-4 w-4" aria-hidden="true" />
            ) : (
              <EyeOff className="h-4 w-4" aria-hidden="true" />
            )}
            <span className="hidden 2xl:inline">
              {state.boxesShown ? t.annotatorHideBoxes : t.annotatorShowBoxes}
            </span>
          </button>
        </div>

        <div className="flex justify-center rounded-lg border border-border bg-sunken p-3">
          <div className="relative inline-block max-w-full align-top">
            <canvas
              ref={canvasRef}
              width={canvasWidth}
              height={canvasHeight}
              role="img"
              tabIndex={0}
              aria-label={t.annotatorCanvasLabel}
              aria-describedby="annotator-shortcut-hint"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={(event) => finishDrag(event, false)}
              onPointerCancel={(event) => finishDrag(event, true)}
              onMouseDown={handleMouseDown}
              onDoubleClick={handleDoubleClick}
              className={`block h-auto max-h-[calc(100vh-16rem)] w-auto max-w-full touch-none rounded-md bg-sunken select-none ${cursorClass}`}
            />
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
                aria-describedby="annotator-text-input-hint"
                spellCheck
                className="absolute z-10 resize-none overflow-hidden rounded-lg border border-accent bg-panel font-semibold text-ink shadow-menu outline-none placeholder:text-faint"
                style={{
                  left: editing.x * stageScale,
                  top: editing.y * stageScale,
                  width: editingWidth,
                  fontSize: TEXT_FONT_SIZE * stageScale,
                  lineHeight: `${TEXT_LINE_HEIGHT * stageScale}px`,
                  padding: TEXT_PADDING * stageScale,
                }}
              />
            ) : null}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
          {editing ? (
            <p id="annotator-text-input-hint" className="text-muted">
              {t.annotatorTextInputHint}
            </p>
          ) : null}
          <p id="annotator-shortcut-hint" className="text-faint">
            {t.annotatorShortcutHint}
          </p>
        </div>
      </section>

      <NotesPanel
        t={t}
        elements={elements}
        disabled={interactionDisabled}
        onElementsChange={onElementsChange}
      />
    </main>
  )
}

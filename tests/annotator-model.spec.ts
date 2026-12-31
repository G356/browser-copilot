/**
 * Pure logic of the screenshot annotator: crop bounds, element-box
 * mapping, shared text layout, annotation hit testing/translation, undo/redo
 * history, the save payload and the image-budget fallback ladder.
 */
import { describe, expect, it } from 'vitest'
import type {
  PickedBounds,
  PickedElement,
  PickedScreenshotDraft,
  PickedScreenshotSave,
} from '../src/lib/messages'
import {
  MAX_ANNOTATION_CHARS,
  MAX_SCREENSHOT_BYTES,
  MAX_SCREENSHOT_EDITS,
  MAX_SCREENSHOT_TEXT_CHARS,
} from '../src/lib/picked-context'
import {
  annotationBounds,
  annotationReducer,
  buildElementCallout,
  buildElementCallouts,
  buildElementOverlays,
  buildSavePayload,
  calloutWrapWidth,
  clampTextPosition,
  createAnnotationState,
  annotationColorValue,
  createArrow,
  createEllipse,
  createPen,
  createRect,
  createTextAnnotation,
  cropFromDrag,
  DEFAULT_SHAPE_STYLE,
  draftShapeFromDrag,
  elementLabel,
  estimateTextWidth,
  fullImageCrop,
  hasAnnotationEdits,
  hitTestAnnotation,
  hitTestElementCallout,
  isCropValid,
  isFullImageCrop,
  layoutText,
  MIN_CROP_SIZE,
  moveCrop,
  nextAnnotationId,
  normalizeRect,
  penPathLength,
  resizeCrop,
  shiftAnnotation,
  textBlockSize,
  textWrapWidth,
  translateAnnotation,
  visibleLabels,
  wrapText,
  type AnnotationState,
  type ArrowAnnotation,
  type EditorAnnotation,
  type EllipseAnnotation,
  type RectAnnotation,
  type TextAnnotation,
  type TextMeasurer,
} from '../src/annotator/model'
import {
  buildEncodingSteps,
  chooseWithinBudget,
  fitWithinMaxDimension,
} from '../src/annotator/encode'
import { parseAckResponse, parseDraftResponse, readDraftId } from '../src/annotator/bridge'

const IMAGE = { width: 800, height: 600 }
const VIEWPORT = { width: 400, height: 300 }
const CROP: PickedBounds = { x: 100, y: 100, width: 400, height: 300 }

/** Every character measures 10 px; independent of font size for readable math. */
const charMeasure: TextMeasurer = (text) => Array.from(text).length * 10

function makeElement(overrides: Partial<PickedElement> & { selector: string }): PickedElement {
  return {
    tag: 'div',
    text: '',
    html: '',
    url: 'https://example.com/page',
    title: 'Example',
    pickedAt: 1,
    ...overrides,
  }
}

function makeDraft(overrides: Partial<PickedScreenshotDraft> = {}): PickedScreenshotDraft {
  return {
    id: 'draft-1',
    batchId: 'batch-1',
    sourceTabId: 7,
    sourceWindowId: 3,
    sourceUrl: 'https://example.com/page',
    sourceTitle: 'Example page',
    locale: 'en',
    createdAt: 1000,
    image: {
      dataUrl: 'data:image/png;base64,AAAA',
      width: IMAGE.width,
      height: IMAGE.height,
      mimeType: 'image/png',
    },
    viewport: { ...VIEWPORT },
    elements: [],
    ...overrides,
  }
}

function baseState(): AnnotationState {
  return createAnnotationState()
}

const rect = (id: string, x = 10, y = 10, width = 50, height = 40): RectAnnotation => ({
  id,
  kind: 'rect',
  x,
  y,
  width,
  height,
})

const textAnnotation = (id: string, text: string, x = 10, y = 10): TextAnnotation => ({
  id,
  kind: 'text',
  x,
  y,
  text,
})

const arrow = (id: string, x1 = 10, y1 = 10, x2 = 100, y2 = 10): ArrowAnnotation => ({
  id,
  kind: 'arrow',
  x1,
  y1,
  x2,
  y2,
})

function withAnnotations(...annotations: EditorAnnotation[]): AnnotationState {
  let state = baseState()
  for (const annotation of annotations)
    state = annotationReducer(state, { type: 'add', annotation })
  return state
}

// --- Crop -------------------------------------------------------------------

describe('crop geometry', () => {
  it('defaults to the whole image and recognizes the full viewport crop', () => {
    expect(fullImageCrop(IMAGE)).toEqual({ x: 0, y: 0, width: 800, height: 600 })
    expect(isFullImageCrop(fullImageCrop(IMAGE), IMAGE)).toBe(true)
    expect(isFullImageCrop({ x: 0, y: 0, width: 800, height: 598 }, IMAGE)).toBe(false)
    expect(isFullImageCrop({ x: 2, y: 0, width: 798, height: 600 }, IMAGE)).toBe(false)
    expect(isFullImageCrop({ x: 0, y: 0, width: 801, height: 600 }, IMAGE)).toBe(true)
  })

  it('normalizes and clamps a drag regardless of direction', () => {
    expect(cropFromDrag({ x: 700, y: 500 }, { x: 900, y: 700 }, IMAGE)).toEqual({
      x: 700,
      y: 500,
      width: 100,
      height: 100,
    })
    expect(cropFromDrag({ x: 300.4, y: 100.6 }, { x: 100.2, y: 200.2 }, IMAGE)).toEqual({
      x: 100,
      y: 101,
      width: 200,
      height: 99,
    })
    expect(cropFromDrag({ x: -50, y: -20 }, { x: 50, y: 40 }, IMAGE)).toEqual({
      x: 0,
      y: 0,
      width: 50,
      height: 40,
    })
  })

  it('requires 32×32 unless the whole image is smaller', () => {
    expect(isCropValid({ x: 0, y: 0, width: 32, height: 32 }, IMAGE)).toBe(true)
    expect(isCropValid({ x: 0, y: 0, width: 31, height: 40 }, IMAGE)).toBe(false)
    expect(isCropValid({ x: 0, y: 0, width: 40, height: 31 }, IMAGE)).toBe(false)
    expect(isCropValid({ x: 780, y: 0, width: 40, height: 40 }, IMAGE)).toBe(false)
    expect(isCropValid({ x: -2, y: 0, width: 40, height: 40 }, IMAGE)).toBe(false)
    expect(isCropValid({ x: Number.NaN, y: 0, width: 40, height: 40 }, IMAGE)).toBe(false)
    expect(isCropValid({ x: 0, y: 0, width: 20, height: 20 }, { width: 20, height: 20 })).toBe(true)
  })
})

// --- Element boxes ----------------------------------------------------------

describe('element overlays', () => {
  const elements: PickedElement[] = [
    makeElement({
      selector: '#save',
      label: 1,
      bounds: { x: 50, y: 50, width: 100, height: 100 },
    }),
    makeElement({
      selector: '#outside',
      label: 2,
      bounds: { x: 0, y: 0, width: 20, height: 20 },
    }),
    makeElement({
      selector: '#partial',
      label: 7,
      bounds: { x: 150, y: 150, width: 100, height: 100 },
    }),
    makeElement({ selector: '#legacy' }),
    makeElement({
      selector: '#unlabeled',
      bounds: { x: 200, y: 150, width: 40, height: 40 },
    }),
  ]

  it('maps viewport CSS bounds to image pixels and clips to the crop', () => {
    // DPR 2: viewport 400×300 → image 800×600; crop is 100..500 × 100..400.
    const overlays = buildElementOverlays(elements, VIEWPORT, IMAGE, CROP)
    expect(overlays.map((overlay) => overlay.label)).toEqual([1, 7, 5])
    expect(overlays[0]?.box).toEqual({ x: 0, y: 0, width: 200, height: 200 })
    expect(overlays[1]?.box).toEqual({ x: 200, y: 200, width: 200, height: 100 })
    expect(overlays[2]?.box).toEqual({ x: 300, y: 200, width: 80, height: 80 })
    expect(overlays[0]?.elementIndex).toBe(0)
    expect(overlays[1]?.elementIndex).toBe(2)
  })

  it('computes sorted unique visible labels from the intersecting overlays', () => {
    const overlays = buildElementOverlays(elements, VIEWPORT, IMAGE, CROP)
    expect(visibleLabels(overlays)).toEqual([1, 5, 7])
    expect(visibleLabels([])).toEqual([])
  })

  it('returns no overlays when the viewport or crop is degenerate', () => {
    expect(buildElementOverlays(elements, { width: 0, height: 300 }, IMAGE, CROP)).toEqual([])
    expect(
      buildElementOverlays(elements, VIEWPORT, IMAGE, { x: 0, y: 0, width: 0, height: 0 }),
    ).toEqual([])
  })

  it('falls back to 1-based indexes for legacy elements without a label', () => {
    expect(elementLabel(makeElement({ selector: '#x' }), 2)).toBe(3)
    expect(elementLabel(makeElement({ selector: '#x', label: 9 }), 2)).toBe(9)
  })
})

// --- Text layout ------------------------------------------------------------

describe('text layout', () => {
  it('wraps at word boundaries and preserves explicit newlines', () => {
    expect(wrapText('hello world', 60, charMeasure)).toEqual(['hello', 'world'])
    expect(wrapText('a\n\nb', 100, charMeasure)).toEqual(['a', '', 'b'])
    expect(wrapText('ab cd ef', 50, charMeasure)).toEqual(['ab cd', 'ef'])
    expect(wrapText('abc ', 100, charMeasure)).toEqual(['abc'])
  })

  it('breaks CJK glyphs anywhere and hard-breaks over-wide words', () => {
    expect(wrapText('你好世界', 20, charMeasure)).toEqual(['你好', '世界'])
    expect(wrapText('abcdefghij', 50, charMeasure)).toEqual(['abcde', 'fghij'])
    expect(wrapText('ab cdefghij', 50, charMeasure)).toEqual(['ab', 'cdefg', 'hij'])
  })

  it('computes layout width/height and the outer block size', () => {
    const layout = layoutText('a\nbb', 100, charMeasure)
    expect(layout.lines).toEqual(['a', 'bb'])
    expect(layout.width).toBe(20)
    expect(layout.height).toBe(60)
    expect(textBlockSize('hi', { width: 800, height: 600 }, charMeasure)).toEqual({
      width: 38,
      height: 48,
    })
  })

  it('caps the wrap width for narrow crops and estimates fallback widths', () => {
    expect(textWrapWidth({ width: 800, height: 600 })).toBe(420)
    expect(textWrapWidth({ width: 100, height: 100 })).toBe(82)
    expect(textWrapWidth({ width: 40, height: 40 })).toBe(80)
    expect(estimateTextWidth('abc', 10)).toBeCloseTo(17.4)
    expect(estimateTextWidth('中文', 10)).toBe(20)
  })

  it('clamps text so its block stays inside the crop', () => {
    expect(clampTextPosition({ x: 790, y: 590 }, 'hi', IMAGE, charMeasure)).toEqual({
      x: 762,
      y: 552,
    })
    expect(clampTextPosition({ x: -5, y: -5 }, 'hi', IMAGE, charMeasure)).toEqual({ x: 0, y: 0 })
  })
})

// --- Annotation geometry ----------------------------------------------------

describe('annotation creation and translation', () => {
  it('drops shapes below the minimum size and clamps to the canvas', () => {
    expect(createArrow('a', { x: 10, y: 10 }, { x: 12, y: 12 }, IMAGE)).toBeNull()
    expect(createArrow('a', { x: -20, y: 10 }, { x: 40, y: 10 }, IMAGE)).toEqual({
      id: 'a',
      kind: 'arrow',
      x1: 0,
      y1: 10,
      x2: 40,
      y2: 10,
    })
    expect(createRect('r', { x: 50, y: 50 }, { x: 52, y: 100 }, IMAGE)).toBeNull()
    expect(createRect('r', { x: 100, y: 80 }, { x: 40, y: 20 }, IMAGE)).toEqual({
      id: 'r',
      kind: 'rect',
      x: 40,
      y: 20,
      width: 60,
      height: 60,
    })
    expect(createPen('p', [{ x: 10, y: 10 }], IMAGE)).toBeNull()
    expect(
      createPen(
        'p',
        [
          { x: 10, y: 10 },
          { x: 11, y: 11 },
        ],
        IMAGE,
      ),
    ).toBeNull()
    expect(
      createPen(
        'p',
        [
          { x: 10, y: 10 },
          { x: 10, y: 30 },
        ],
        IMAGE,
      ),
    ).toEqual({
      id: 'p',
      kind: 'pen',
      points: [
        { x: 10, y: 10 },
        { x: 10, y: 30 },
      ],
    })
  })

  it('normalizes rectangles and measures pen paths', () => {
    expect(normalizeRect(90, 70, 10, 20, IMAGE)).toEqual({ x: 10, y: 20, width: 80, height: 50 })
    expect(
      penPathLength([
        { x: 0, y: 0 },
        { x: 3, y: 4 },
      ]),
    ).toBe(5)
    expect(penPathLength([])).toBe(0)
  })

  it('creates normalized, capped text annotations and rejects empty text', () => {
    expect(createTextAnnotation('t', { x: 10, y: 10 }, '   ', IMAGE, charMeasure)).toBeNull()
    const created = createTextAnnotation('t', { x: 999, y: 999 }, '  hello  ', IMAGE, charMeasure)
    expect(created).toEqual({ id: 't', kind: 'text', x: 732, y: 552, text: 'hello' })
    const long = createTextAnnotation(
      't',
      { x: 0, y: 0 },
      'x'.repeat(MAX_SCREENSHOT_TEXT_CHARS + 50),
      IMAGE,
      charMeasure,
    )
    expect(long?.kind).toBe('text')
    if (long?.kind === 'text') expect(long.text.length).toBe(MAX_SCREENSHOT_TEXT_CHARS)
  })

  it('keeps whole shapes inside the canvas while translating', () => {
    expect(
      translateAnnotation(rect('r', 0, 0, 60, 40), -20, -20, IMAGE, charMeasure),
    ).toMatchObject({ x: 0, y: 0, width: 60, height: 40 })
    expect(
      translateAnnotation(rect('r', 700, 0, 60, 40), 100, 0, IMAGE, charMeasure),
    ).toMatchObject({ x: 740, y: 0 })
    expect(translateAnnotation(arrow('a'), 1000, -1000, IMAGE, charMeasure)).toEqual({
      id: 'a',
      kind: 'arrow',
      x1: 710,
      y1: 0,
      x2: 800,
      y2: 0,
    })
    const pen: EditorAnnotation = {
      id: 'p',
      kind: 'pen',
      points: [
        { x: 5, y: 5 },
        { x: 15, y: 15 },
      ],
    }
    expect(translateAnnotation(pen, -50, -50, IMAGE, charMeasure)).toEqual({
      id: 'p',
      kind: 'pen',
      points: [
        { x: 0, y: 0 },
        { x: 10, y: 10 },
      ],
    })
    expect(
      translateAnnotation(textAnnotation('t', 'hi', 10, 10), 5000, 5000, IMAGE, charMeasure),
    ).toMatchObject({ x: 762, y: 552 })
  })

  it('creates ellipses and attaches optional shape/text styles', () => {
    expect(createEllipse('e', { x: 10, y: 10 }, { x: 12, y: 12 }, IMAGE)).toBeNull()
    const ellipse = createEllipse(
      'e',
      { x: 100, y: 80 },
      { x: 40, y: 20 },
      IMAGE,
      DEFAULT_SHAPE_STYLE,
    )
    expect(ellipse).toEqual({
      id: 'e',
      kind: 'ellipse',
      x: 40,
      y: 20,
      width: 60,
      height: 60,
      style: DEFAULT_SHAPE_STYLE,
    })
    expect(annotationBounds(ellipse!, IMAGE, charMeasure)).toEqual({
      x: 40,
      y: 20,
      width: 60,
      height: 60,
    })
    expect(
      createRect('r', { x: 10, y: 10 }, { x: 50, y: 40 }, IMAGE, {
        color: 'blue',
        strokeWidth: 'thick',
      })?.style,
    ).toEqual({ color: 'blue', strokeWidth: 'thick' })
    expect(
      createArrow('a', { x: 10, y: 10 }, { x: 80, y: 10 }, IMAGE, {
        color: 'green',
        strokeWidth: 'thin',
      })?.style,
    ).toEqual({ color: 'green', strokeWidth: 'thin' })
    expect(
      createPen(
        'p',
        [
          { x: 0, y: 10 },
          { x: 30, y: 30 },
        ],
        IMAGE,
        { color: 'orange', strokeWidth: 'medium' },
      )?.style,
    ).toEqual({ color: 'orange', strokeWidth: 'medium' })
    expect(
      createTextAnnotation('t', { x: 0, y: 0 }, 'note', IMAGE, charMeasure, { color: 'yellow' })
        ?.style,
    ).toEqual({ color: 'yellow' })
    expect(annotationColorValue('blue')).toBe('#3b82f6')
  })

  it('creates styled ellipse drafts and translates them with their style', () => {
    const style = { color: 'blue', strokeWidth: 'thin' } as const
    expect(
      draftShapeFromDrag('ellipse', { x: 30, y: 40 }, { x: 10, y: 20 }, [], IMAGE, style),
    ).toEqual({
      id: 'draft',
      kind: 'ellipse',
      x: 10,
      y: 20,
      width: 20,
      height: 20,
      style,
    })
    expect(
      translateAnnotation(
        { id: 'e', kind: 'ellipse', x: 700, y: 0, width: 60, height: 40, style },
        100,
        0,
        IMAGE,
        charMeasure,
      ),
    ).toEqual({
      id: 'e',
      kind: 'ellipse',
      x: 740,
      y: 0,
      width: 60,
      height: 40,
      style,
    })
    const ellipse: EditorAnnotation = {
      id: 'e',
      kind: 'ellipse',
      x: 100,
      y: 100,
      width: 80,
      height: 60,
    }
    // Only the outline is draggable: a border point hits, the hollow center misses.
    expect(
      hitTestAnnotation([ellipse], { x: 140, y: 100 }, { canvas: IMAGE, measure: charMeasure })?.id,
    ).toBe('e')
    expect(
      hitTestAnnotation([ellipse], { x: 140, y: 130 }, { canvas: IMAGE, measure: charMeasure }),
    ).toBeNull()
  })

  it('builds live draft shapes that match the final creation helpers', () => {
    expect(draftShapeFromDrag('arrow', { x: 1, y: 2 }, { x: 30, y: 40 }, [], IMAGE)).toEqual({
      id: 'draft',
      kind: 'arrow',
      x1: 1,
      y1: 2,
      x2: 30,
      y2: 40,
    })
    expect(draftShapeFromDrag('rect', { x: 30, y: 40 }, { x: 10, y: 20 }, [], IMAGE)).toEqual({
      id: 'draft',
      kind: 'rect',
      x: 10,
      y: 20,
      width: 20,
      height: 20,
    })
    expect(
      draftShapeFromDrag('pen', { x: 0, y: 0 }, { x: 5, y: 6 }, [{ x: 1, y: 1 }], IMAGE),
    ).toEqual({ id: 'draft', kind: 'pen', points: [{ x: 1, y: 1 }] })
  })
})

describe('hit testing and bounds', () => {
  it('returns the topmost annotation under a point with tolerance', () => {
    const lower = rect('lower', 100, 100, 80, 60)
    const upper = rect('upper', 120, 110, 40, 30)
    expect(
      hitTestAnnotation([lower, upper], { x: 120, y: 120 }, { canvas: IMAGE, measure: charMeasure })
        ?.id,
    ).toBe('upper')
    expect(
      hitTestAnnotation([lower, upper], { x: 105, y: 105 }, { canvas: IMAGE, measure: charMeasure })
        ?.id,
    ).toBe('lower')
    // 6 px outside the lower rect is inside the 8 px tolerance.
    expect(
      hitTestAnnotation([lower], { x: 94, y: 130 }, { canvas: IMAGE, measure: charMeasure })?.id,
    ).toBe('lower')
    expect(
      hitTestAnnotation([lower], { x: 80, y: 130 }, { canvas: IMAGE, measure: charMeasure }),
    ).toBeNull()
    // The hollow interior of a rectangle is not a drag target.
    expect(
      hitTestAnnotation([lower], { x: 140, y: 130 }, { canvas: IMAGE, measure: charMeasure }),
    ).toBeNull()
  })

  it('hits arrows and pens near their strokes only', () => {
    const a = arrow('a', 0, 0, 100, 0)
    expect(
      hitTestAnnotation([a], { x: 50, y: 4 }, { canvas: IMAGE, measure: charMeasure })?.id,
    ).toBe('a')
    expect(
      hitTestAnnotation([a], { x: 50, y: 30 }, { canvas: IMAGE, measure: charMeasure }),
    ).toBeNull()
    const p: EditorAnnotation = {
      id: 'p',
      kind: 'pen',
      points: [
        { x: 0, y: 0 },
        { x: 0, y: 80 },
      ],
    }
    expect(
      hitTestAnnotation([p], { x: 5, y: 40 }, { canvas: IMAGE, measure: charMeasure })?.id,
    ).toBe('p')
    expect(
      hitTestAnnotation([p], { x: 40, y: 40 }, { canvas: IMAGE, measure: charMeasure }),
    ).toBeNull()
  })

  it('hits text across its padded block and computes matching bounds', () => {
    const t = textAnnotation('t', 'hello', 20, 30)
    const bounds = annotationBounds(t, IMAGE, charMeasure)
    expect(bounds).toEqual({ x: 20, y: 30, width: 68, height: 48 })
    expect(
      hitTestAnnotation([t], { x: 25, y: 35 }, { canvas: IMAGE, measure: charMeasure })?.id,
    ).toBe('t')
    expect(
      hitTestAnnotation([t], { x: 120, y: 35 }, { canvas: IMAGE, measure: charMeasure }),
    ).toBeNull()
  })

  it('computes bounds for arrows and pens', () => {
    expect(annotationBounds(arrow('a', 100, 80, 20, 10), IMAGE, charMeasure)).toEqual({
      x: 20,
      y: 10,
      width: 80,
      height: 70,
    })
    expect(
      annotationBounds(
        {
          id: 'p',
          kind: 'pen',
          points: [
            { x: 10, y: 20 },
            { x: 30, y: 5 },
          ],
        },
        IMAGE,
        charMeasure,
      ),
    ).toEqual({ x: 10, y: 5, width: 20, height: 15 })
  })
})

describe('crop frame manipulation', () => {
  it('moves a selection inside the image while preserving its size', () => {
    const start = { x: 100, y: 100, width: 200, height: 150 }
    expect(moveCrop(start, IMAGE, 50, -30)).toEqual({ x: 150, y: 70, width: 200, height: 150 })
    expect(moveCrop(start, IMAGE, 1000, 1000)).toEqual({ x: 600, y: 450, width: 200, height: 150 })
    expect(moveCrop(start, IMAGE, -1000, -1000)).toEqual({ x: 0, y: 0, width: 200, height: 150 })
  })

  it('resizes from a handle within the image and never below the minimum', () => {
    const start = { x: 100, y: 100, width: 200, height: 150 }
    expect(resizeCrop(start, IMAGE, 'se', 50, 40)).toEqual({
      x: 100,
      y: 100,
      width: 250,
      height: 190,
    })
    expect(resizeCrop(start, IMAGE, 'nw', 30, 20)).toEqual({
      x: 130,
      y: 120,
      width: 170,
      height: 130,
    })
    expect(resizeCrop(start, IMAGE, 'n', 0, 20)).toEqual({
      x: 100,
      y: 120,
      width: 200,
      height: 130,
    })
    expect(resizeCrop(start, IMAGE, 'w', 20, 0)).toEqual({
      x: 120,
      y: 100,
      width: 180,
      height: 150,
    })
    expect(resizeCrop(start, IMAGE, 'se', 1000, 1000)).toEqual({
      x: 100,
      y: 100,
      width: 700,
      height: 500,
    })
    expect(resizeCrop(start, IMAGE, 'e', -1000, 0)).toEqual({
      x: 100,
      y: 100,
      width: MIN_CROP_SIZE,
      height: 150,
    })
    expect(resizeCrop(start, IMAGE, 'nw', 1000, 1000)).toEqual({
      x: 268,
      y: 218,
      width: MIN_CROP_SIZE,
      height: MIN_CROP_SIZE,
    })
    // A selection that started smaller than 32px may not shrink further.
    expect(resizeCrop({ x: 10, y: 10, width: 20, height: 16 }, IMAGE, 'se', 100, 100)).toEqual({
      x: 10,
      y: 10,
      width: 120,
      height: 116,
    })
    expect(resizeCrop({ x: 10, y: 10, width: 20, height: 16 }, IMAGE, 'e', -100, 0)).toEqual({
      x: 10,
      y: 10,
      width: 20,
      height: 16,
    })
  })

  it('shifts annotations without clamping and rebases both current and history coordinates', () => {
    const style = { color: 'blue', strokeWidth: 'thick' } as const
    const ellipse: EllipseAnnotation = {
      id: 'e',
      kind: 'ellipse',
      x: 10,
      y: 10,
      width: 20,
      height: 20,
      style,
    }
    expect(shiftAnnotation(ellipse, -100, 30)).toEqual({
      ...ellipse,
      x: -90,
      y: 40,
    })
    expect(shiftAnnotation(arrow('a', 10, 20, 30, 40), 5, -5)).toEqual({
      id: 'a',
      kind: 'arrow',
      x1: 15,
      y1: 15,
      x2: 35,
      y2: 35,
    })
    expect(
      shiftAnnotation(
        {
          id: 'p',
          kind: 'pen',
          points: [
            { x: 1, y: 2 },
            { x: 3, y: 4 },
          ],
          style,
        },
        10,
        20,
      ),
    ).toMatchObject({
      points: [
        { x: 11, y: 22 },
        { x: 13, y: 24 },
      ],
      style,
    })
    expect(shiftAnnotation(textAnnotation('t', 'hi', 10, 10), 7, 8)).toMatchObject({ x: 17, y: 18 })

    let state = withAnnotations(rect('a'), rect('b', 100))
    state = annotationReducer(state, { type: 'rebase', dx: -40, dy: 25 })
    expect(state.annotations).toMatchObject([
      { id: 'a', x: -30, y: 35 },
      { id: 'b', x: 60, y: 35 },
    ])
    expect(state.past[1]).toMatchObject([{ id: 'a', x: -30, y: 35 }])
    expect(annotationReducer(state, { type: 'rebase', dx: 0, dy: 0 })).toBe(state)
    state = annotationReducer(state, { type: 'undo' })
    expect(state.annotations).toMatchObject([{ id: 'a', x: -30, y: 35 }])
    state = annotationReducer(state, { type: 'redo' })
    expect(state.annotations).toMatchObject([
      { id: 'a', x: -30, y: 35 },
      { id: 'b', x: 60, y: 35 },
    ])
  })
})

// --- Element note callouts --------------------------------------------------

describe('element note callouts', () => {
  const overlayFor = (
    annotation: string,
    box: PickedBounds = { x: 100, y: 100, width: 200, height: 80 },
    label = 2,
    elementIndex = 1,
  ) => ({
    label,
    elementIndex,
    element: makeElement({ selector: '#note', label, annotation }),
    box,
  })

  it('places a note below its box, right of the badge column', () => {
    const callout = buildElementCallout(overlayFor('  hello  '), IMAGE, charMeasure)
    expect(callout).toMatchObject({
      elementIndex: 1,
      label: 2,
      text: 'hello',
      x: 100,
      y: 188,
      width: 28 + 50 + 18,
      height: 48,
      textX: 100 + 9 + 28,
      textY: 188 + 9,
    })
    expect(callout?.layout.lines).toEqual(['hello'])
  })

  it('clamps the pill horizontally inside the crop', () => {
    const callout = buildElementCallout(
      overlayFor('hello', { x: 700, y: 100, width: 200, height: 80 }),
      IMAGE,
      charMeasure,
    )
    // Width 96 → max x = 800 - 96 = 704; the box starts at 700, so it stays put.
    expect(callout?.x).toBe(700)
    const tight = buildElementCallout(
      overlayFor('hello', { x: 760, y: 100, width: 40, height: 80 }),
      IMAGE,
      charMeasure,
    )
    expect(tight?.x).toBe(704)
  })

  it('flips above the box when there is no room below, and clamps vertically', () => {
    const above = buildElementCallout(
      overlayFor('hello', { x: 100, y: 500, width: 200, height: 90 }),
      IMAGE,
      charMeasure,
    )
    expect(above?.y).toBe(500 - 8 - 48)
    const clamped = buildElementCallout(
      overlayFor('hello', { x: 100, y: 10, width: 200, height: 590 }),
      IMAGE,
      charMeasure,
    )
    // Neither below nor above fits: clamp inside the bottom edge.
    expect(clamped?.y).toBe(600 - 48)
  })

  it('skips elements without a note', () => {
    expect(buildElementCallout(overlayFor(''), IMAGE, charMeasure)).toBeNull()
    expect(buildElementCallout(overlayFor('   '), IMAGE, charMeasure)).toBeNull()
    expect(
      buildElementCallouts([overlayFor(''), overlayFor('note')], IMAGE, charMeasure).map(
        (callout) => callout.label,
      ),
    ).toEqual([2])
  })

  it('wraps callout text within the space left by the badge column', () => {
    expect(calloutWrapWidth({ width: 800, height: 600 })).toBe(420)
    expect(calloutWrapWidth({ width: 300, height: 300 })).toBe(254)
    expect(calloutWrapWidth({ width: 60, height: 60 })).toBe(80)
    const callout = buildElementCallout(
      overlayFor('a'.repeat(20), { x: 10, y: 10, width: 100, height: 40 }),
      { width: 200, height: 300 },
      charMeasure,
    )
    expect(callout?.layout.lines).toEqual(['a'.repeat(15), 'a'.repeat(5)])
    expect(callout?.width).toBe(28 + 150 + 18)
  })

  it('hit-tests the pill and returns the topmost callout', () => {
    const first = overlayFor('first', { x: 100, y: 100, width: 200, height: 80 }, 1, 0)
    const second = overlayFor('second note', { x: 100, y: 100, width: 200, height: 80 }, 2, 1)
    const callouts = buildElementCallouts([first, second], IMAGE, charMeasure)
    expect(hitTestElementCallout(callouts, { x: 120, y: 200 })?.elementIndex).toBe(1)
    expect(hitTestElementCallout(callouts, { x: 20, y: 20 })).toBeNull()
    const only = buildElementCallout(first, IMAGE, charMeasure)
    if (!only) throw new Error('callout missing')
    expect(hitTestElementCallout([only], { x: only.x + 1, y: only.y + 1 })?.elementIndex).toBe(0)
    expect(hitTestElementCallout([only], { x: only.x + only.width + 1, y: only.y })).toBeNull()
  })
})

// --- History ----------------------------------------------------------------

describe('annotation history', () => {
  it('adds, selects, replaces and deletes with one history entry per action', () => {
    let state = baseState()
    expect(state.selectedId).toBeNull()
    state = annotationReducer(state, { type: 'add', annotation: rect('a') })
    expect(state.selectedId).toBe('a')
    expect(state.past).toHaveLength(1)
    state = annotationReducer(state, { type: 'add', annotation: rect('b', 100) })
    expect(state.selectedId).toBe('b')
    expect(state.annotations.map((entry) => entry.id)).toEqual(['a', 'b'])
    state = annotationReducer(state, {
      type: 'replace',
      annotation: { ...rect('a', 50), x: 50 },
    })
    expect(state.selectedId).toBe('a')
    expect(state.annotations[0]).toMatchObject({ id: 'a', x: 50 })
    expect(state.past).toHaveLength(3)
    state = annotationReducer(state, { type: 'delete', id: 'a' })
    expect(state.annotations.map((entry) => entry.id)).toEqual(['b'])
    expect(state.selectedId).toBeNull()
    expect(state.past).toHaveLength(4)
  })

  it('ignores unknown ids and caps the annotation count', () => {
    expect(annotationReducer(baseState(), { type: 'delete', id: 'missing' }).annotations).toEqual(
      [],
    )
    let state = baseState()
    for (let index = 0; index < MAX_SCREENSHOT_EDITS; index += 1) {
      state = annotationReducer(state, { type: 'add', annotation: rect(`r${index}`) })
    }
    expect(state.annotations).toHaveLength(MAX_SCREENSHOT_EDITS)
    const atCap = annotationReducer(state, { type: 'add', annotation: rect('overflow') })
    expect(atCap).toBe(state)
    expect(atCap.annotations).toHaveLength(MAX_SCREENSHOT_EDITS)
    const unknownReplace = annotationReducer(state, { type: 'replace', annotation: rect('other') })
    expect(unknownReplace).toBe(state)
  })

  it('undoes/redoes annotations and clears redo once a new edit happens', () => {
    let state = withAnnotations(rect('a'), rect('b', 100))
    state = annotationReducer(state, { type: 'undo' })
    expect(state.annotations.map((entry) => entry.id)).toEqual(['a'])
    expect(state.selectedId).toBeNull()
    expect(state.future).toHaveLength(1)
    state = annotationReducer(state, { type: 'redo' })
    expect(state.annotations.map((entry) => entry.id)).toEqual(['a', 'b'])
    expect(state.future).toHaveLength(0)
    state = annotationReducer(state, { type: 'undo' })
    state = annotationReducer(state, { type: 'add', annotation: rect('c', 200) })
    expect(state.annotations.map((entry) => entry.id)).toEqual(['a', 'c'])
    expect(state.future).toEqual([])
    expect(annotationReducer(state, { type: 'redo' })).toBe(state)
    state = annotationReducer(state, { type: 'undo' })
    state = annotationReducer(state, { type: 'undo' })
    expect(state.annotations).toEqual([])
    expect(annotationReducer(state, { type: 'undo' })).toBe(state)
  })

  it('keeps selection across undo only when the annotation still exists', () => {
    let state = withAnnotations(rect('a'), rect('b', 100))
    state = annotationReducer(state, { type: 'select', id: 'a' })
    state = annotationReducer(state, { type: 'undo' })
    expect(state.selectedId).toBe('a')
    state = annotationReducer(state, { type: 'redo' })
    state = annotationReducer(state, { type: 'select', id: 'a' })
    state = annotationReducer(state, { type: 'delete', id: 'a' })
    expect(state.selectedId).toBeNull()
    state = annotationReducer(state, { type: 'undo' })
    // Undo restores both annotations but does not resurrect the deleted selection.
    expect(state.selectedId).toBeNull()
    expect(state.annotations.map((entry) => entry.id)).toEqual(['a', 'b'])
  })

  it('tracks tool and dirty state', () => {
    let state = baseState()
    expect(state.tool).toBe('select')
    expect(state.boxesShown).toBe(true)
    expect(hasAnnotationEdits(state)).toBe(false)
    state = annotationReducer(state, { type: 'setTool', tool: 'pen' })
    expect(state.tool).toBe('pen')
    expect(annotationReducer(state, { type: 'setTool', tool: 'pen' })).toBe(state)
    state = annotationReducer(state, { type: 'add', annotation: rect('a') })
    expect(hasAnnotationEdits(state)).toBe(true)
  })

  it('generates unique annotation ids', () => {
    expect(nextAnnotationId()).not.toBe(nextAnnotationId())
  })
})

// --- Save payload -----------------------------------------------------------

function samplePayload(
  overrides: Partial<Parameters<typeof buildSavePayload>[0]> = {},
): PickedScreenshotSave {
  const elements: PickedElement[] = [
    makeElement({
      selector: '#a',
      label: 1,
      annotation: '  keep me  ',
      bounds: { x: 0, y: 0, width: 10, height: 10 },
    }),
    makeElement({
      selector: '#b',
      label: 2,
      annotation: '   ',
      bounds: { x: 0, y: 0, width: 10, height: 10 },
    }),
    makeElement({
      selector: '#c',
      label: 3,
      annotation: 'x'.repeat(MAX_ANNOTATION_CHARS + 25),
      bounds: { x: 0, y: 0, width: 10, height: 10 },
    }),
  ]
  const overlays = buildElementOverlays(
    elements,
    { width: 400, height: 300 },
    { width: 800, height: 600 },
    { x: 0, y: 0, width: 800, height: 600 },
  )
  return buildSavePayload({
    draft: makeDraft({ elements }),
    crop: { x: 10.4, y: 20.6, width: 200, height: 100 },
    elements,
    overlays,
    annotations: [
      textAnnotation('t1', '  hello  '),
      arrow('a1'),
      textAnnotation('t2', '   '),
      textAnnotation('t3', 'y'.repeat(MAX_SCREENSHOT_TEXT_CHARS + 30)),
    ],
    boxesShown: false,
    encoded: {
      dataUrl: 'data:image/png;base64,AAAA',
      mimeType: 'image/png',
      width: 200,
      height: 100,
    },
    ...overrides,
  })
}

describe('save payload', () => {
  it('normalizes element notes, free-text labels and crop metadata', () => {
    const save = samplePayload()
    expect(save.elements.map((element) => element.annotation)).toEqual([
      'keep me',
      '',
      'x'.repeat(MAX_ANNOTATION_CHARS),
    ])
    expect(save.screenshot).toEqual({
      dataUrl: 'data:image/png;base64,AAAA',
      mimeType: 'image/png',
      width: 200,
      height: 100,
      viewport: { width: 400, height: 300 },
      crop: { x: 10, y: 21, width: 200, height: 100 },
      texts: ['hello', 'y'.repeat(MAX_SCREENSHOT_TEXT_CHARS)],
      boxesShown: false,
      visibleLabels: [1, 2, 3],
    })
  })

  it('keeps original element fields and records visible labels independent of boxesShown', () => {
    const save = samplePayload({ boxesShown: true })
    expect(save.screenshot.boxesShown).toBe(true)
    expect(save.screenshot.visibleLabels).toEqual([1, 2, 3])
    expect(save.elements[0]).toMatchObject({ selector: '#a', label: 1, tag: 'div' })
    expect(save.elements[0]?.annotation).toBe('keep me')
  })

  it('records zero visible labels when no element intersects the crop', () => {
    const save = samplePayload({
      crop: { x: 0, y: 0, width: 20, height: 20 },
      overlays: [],
    })
    expect(save.screenshot.visibleLabels).toEqual([])
    expect(save.screenshot.crop).toEqual({ x: 0, y: 0, width: 20, height: 20 })
  })
})

// --- Encoding budget --------------------------------------------------------

function fakeDataUrl(mime: 'png' | 'jpeg', bytes: number): string {
  const total = 4 * Math.ceil(bytes / 3)
  const padding = (3 - (bytes % 3)) % 3
  const chars = total - padding
  return `data:image/${mime};base64,${'A'.repeat(chars)}${'='.repeat(padding)}`
}

describe('image encoding ladder', () => {
  it('fits the longest edge to 1920 without changing smaller images', () => {
    expect(fitWithinMaxDimension(1000, 500)).toEqual({ width: 1000, height: 500 })
    expect(fitWithinMaxDimension(3840, 2160)).toEqual({ width: 1920, height: 1080 })
    expect(fitWithinMaxDimension(500, 2000)).toEqual({ width: 480, height: 1920 })
    expect(fitWithinMaxDimension(0, 0)).toEqual({ width: 1, height: 1 })
  })

  it('tries PNG first, then JPEG q0.92, then smaller JPEGs', () => {
    const steps = buildEncodingSteps(1000, 500)
    expect(steps[0]).toEqual({ mimeType: 'image/png', width: 1000, height: 500 })
    expect(steps[1]).toEqual({ mimeType: 'image/jpeg', quality: 0.92, width: 1000, height: 500 })
    expect(steps[2]).toMatchObject({
      mimeType: 'image/jpeg',
      quality: 0.85,
      width: 1000,
      height: 500,
    })
    const last = steps[steps.length - 1]
    expect(last).toEqual({ mimeType: 'image/jpeg', quality: 0.8, width: 450, height: 225 })
    expect(steps).toHaveLength(9)
  })

  it('scales oversized sources before encoding', () => {
    const steps = buildEncodingSteps(3840, 2160)
    expect(steps[0]).toEqual({ mimeType: 'image/png', width: 1920, height: 1080 })
    expect(steps[steps.length - 1]).toEqual({
      mimeType: 'image/jpeg',
      quality: 0.8,
      width: 864,
      height: 486,
    })
  })

  it('selects the first attempt within budget and respects the MIME', () => {
    const steps = buildEncodingSteps(100, 100)
    const png = fakeDataUrl('png', 50)
    expect(chooseWithinBudget(steps, () => png, 100)?.step.mimeType).toBe('image/png')

    const oversized = fakeDataUrl('png', 150)
    const jpeg = fakeDataUrl('jpeg', 80)
    const picked = chooseWithinBudget(
      steps,
      (step) => (step.mimeType === 'image/png' ? oversized : jpeg),
      100,
    )
    expect(picked?.step.mimeType).toBe('image/jpeg')
    expect(picked?.step.quality).toBe(0.92)
    expect(picked?.bytes).toBe(80)
    expect(picked?.dataUrl).toBe(jpeg)
  })

  it('skips failed or mismatched attempts and returns null when nothing fits', () => {
    const steps = buildEncodingSteps(100, 100)
    const mismatch = fakeDataUrl('jpeg', 10)
    const picked = chooseWithinBudget(steps, () => mismatch, 100)
    expect(picked?.step.mimeType).toBe('image/jpeg')
    let calls = 0
    const result = chooseWithinBudget(
      steps,
      (step) => {
        calls += 1
        if (step.mimeType === 'image/png') throw new Error('tainted')
        return fakeDataUrl('jpeg', 50)
      },
      100,
    )
    expect(calls).toBe(2)
    expect(result?.step.mimeType).toBe('image/jpeg')
    expect(chooseWithinBudget(steps, () => fakeDataUrl('png', 10), 5)).toBeNull()
    expect(MAX_SCREENSHOT_BYTES).toBe(2 * 1024 * 1024)
  })
})

// --- Bridge response parsing ------------------------------------------------

describe('bridge contract', () => {
  it('reads the draft id from the ?draftId= query and rejects empty values', () => {
    expect(readDraftId('?draftId=draft-42')).toBe('draft-42')
    expect(readDraftId('?draftId=draft-42&x=1')).toBe('draft-42')
    expect(readDraftId('?draftId=%20draft-42%20')).toBe('draft-42')
    expect(readDraftId('')).toBeNull()
    expect(readDraftId('?draftId=')).toBeNull()
    expect(readDraftId('?draftId=%20%20')).toBeNull()
    expect(readDraftId('?draft=draft-42')).toBeNull()
  })

  it('validates getDraft replies', () => {
    const valid = parseDraftResponse({ ok: true, draft: makeDraft() })
    expect(valid.ok).toBe(true)
    if (valid.ok) expect(valid.draft.id).toBe('draft-1')
    expect(parseDraftResponse({ ok: false, error: '  gone  ' })).toEqual({
      ok: false,
      error: 'gone',
    })
    expect(parseDraftResponse({ ok: false, error: '   ' })).toEqual({ ok: false })
    expect(parseDraftResponse({ ok: false })).toEqual({ ok: false })
    expect(parseDraftResponse(null)).toEqual({ ok: false })
    expect(parseDraftResponse({ ok: true, draft: { id: 'd1' } })).toEqual({ ok: false })
    expect(
      parseDraftResponse({
        ok: true,
        draft: makeDraft({
          image: {
            dataUrl: 'blob:not-allowed',
            width: 800,
            height: 600,
            mimeType: 'image/png',
          },
        }),
      }),
    ).toEqual({ ok: false })
    expect(
      parseDraftResponse({
        ok: true,
        draft: makeDraft({
          image: {
            dataUrl: 'data:image/png;base64,AAAA',
            width: 0,
            height: 600,
            mimeType: 'image/png',
          },
        }),
      }),
    ).toEqual({ ok: false })
  })

  it('validates save/cancel acknowledgements', () => {
    expect(parseAckResponse({ ok: true })).toEqual({ ok: true })
    expect(parseAckResponse({ ok: false, error: 'quota' })).toEqual({ ok: false, error: 'quota' })
    expect(parseAckResponse({ ok: false })).toEqual({ ok: false })
    expect(parseAckResponse('ok')).toEqual({ ok: false })
    expect(parseAckResponse(undefined)).toEqual({ ok: false })
  })
})

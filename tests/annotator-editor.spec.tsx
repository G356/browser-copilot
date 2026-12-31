// @vitest-environment jsdom
/**
 * Interaction tests for the Feishu-style in-page screenshot editor.
 *
 * jsdom has no canvas rasterizer, so the 2D context is a recording stub and
 * `toDataURL` returns a small fake PNG. The tests exercise the real app wiring:
 * full-page select → automatic annotate, floating icon toolbar + style row,
 * tool toggles, shape/pen/text styles, undo/redo/delete/nudge keys, inline text
 * editing (Enter/Escape/IME), element callouts and box toggle, Download, the
 * concurrent Confirm (save + clipboard copy), save/copy failures, and immediate
 * Cancel/Esc behaviour.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type {
  PickedElement,
  PickedScreenshotDraft,
  PickedScreenshotSave,
} from '../src/lib/messages'
import { messagesFor } from '../src/lib/i18n'
import { AnnotatorApp } from '../src/annotator/App'
import type { AnnotatorAck, AnnotatorBridge, AnnotatorDraftResult } from '../src/annotator/bridge'
import type { ImageLoader } from '../src/annotator/image'
import type { CropHandle } from '../src/annotator/model'
import {
  DRAG_THRESHOLD_PX,
  cropDisplayRect,
  fitImageToViewport,
  isUsableCrop,
  pageDimensions,
  placeBadge,
  placeToolbar,
} from '../src/annotator/layout'

const t = messagesFor('en')
const zh = messagesFor('zh-CN')

const IMAGE_WIDTH = 800
const IMAGE_HEIGHT = 600

const fakeLoadImage: ImageLoader = async (_dataUrl, expected) => ({
  source: {} as CanvasImageSource,
  width: expected.width,
  height: expected.height,
})

/** A base64 data URL whose decoded payload is exactly `bytes` bytes. */
function dataUrlOfSize(mime: 'png' | 'jpeg', bytes: number): string {
  const total = 4 * Math.ceil(bytes / 3)
  const padding = (3 - (bytes % 3)) % 3
  const chars = total - padding
  return `data:image/${mime};base64,${'A'.repeat(chars)}${'='.repeat(padding)}`
}

const SAVED_PNG = dataUrlOfSize('png', 64)

interface RecordedWrite {
  prop: string
  value: unknown
}

interface FakeCanvas {
  context: CanvasRenderingContext2D
  recorded: RecordedWrite[]
  calls: string[]
  rects: number[][]
  texts: { text: string; x: number; y: number }[]
  pathPoints: { x: number; y: number }[]
}

function makeFakeCanvas(): FakeCanvas {
  const recorded: RecordedWrite[] = []
  const calls: string[] = []
  const rects: number[][] = []
  const texts: { text: string; x: number; y: number }[] = []
  const pathPoints: { x: number; y: number }[] = []
  const context: Record<string, unknown> = {}
  for (const name of [
    'save',
    'restore',
    'setTransform',
    'clearRect',
    'drawImage',
    'fillRect',
    'strokeRect',
    'beginPath',
    'arc',
    'ellipse',
    'fill',
    'stroke',
    'fillText',
    'moveTo',
    'lineTo',
    'closePath',
    'quadraticCurveTo',
    'setLineDash',
  ]) {
    context[name] = () => {
      calls.push(name)
    }
  }
  context.strokeRect = (...args: unknown[]) => {
    calls.push('strokeRect')
    rects.push(args as number[])
  }
  context.fillText = (...args: unknown[]) => {
    calls.push('fillText')
    texts.push({ text: String(args[0]), x: Number(args[1]), y: Number(args[2]) })
  }
  context.moveTo = (...args: unknown[]) => {
    calls.push('moveTo')
    pathPoints.push({ x: Number(args[0]), y: Number(args[1]) })
  }
  context.lineTo = (...args: unknown[]) => {
    calls.push('lineTo')
    pathPoints.push({ x: Number(args[0]), y: Number(args[1]) })
  }
  context.measureText = (text: string) => ({ width: Array.from(text).length * 10 })
  for (const prop of [
    'strokeStyle',
    'fillStyle',
    'lineWidth',
    'globalAlpha',
    'lineCap',
    'lineJoin',
    'font',
    'textAlign',
    'textBaseline',
  ]) {
    let value: unknown
    Object.defineProperty(context, prop, {
      get: () => value,
      set: (next: unknown) => {
        value = next
        recorded.push({ prop, value: next })
      },
      enumerable: true,
      configurable: true,
    })
  }
  return {
    context: context as unknown as CanvasRenderingContext2D,
    recorded,
    calls,
    rects,
    texts,
    pathPoints,
  }
}

function makeRect(width: number, height: number): DOMRect {
  return {
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: width,
    bottom: height,
    width,
    height,
    toJSON: () => ({}),
  } as DOMRect
}

function makeElements(): PickedElement[] {
  return [
    {
      selector: '#save',
      tag: 'button',
      text: 'Save changes',
      html: '<button id="save">Save changes</button>',
      url: 'https://example.com/page',
      title: 'Example page',
      pickedAt: 1,
      markId: 'm1',
      label: 1,
      annotation: '',
      bounds: { x: 100, y: 100, width: 200, height: 80 },
    },
    {
      selector: '.card',
      tag: 'div',
      text: 'Card',
      html: '<div class="card">Card</div>',
      url: 'https://example.com/page',
      title: 'Example page',
      pickedAt: 2,
      markId: 'm2',
      label: 2,
      annotation: 'Existing note',
      bounds: { x: 400, y: 200, width: 200, height: 150 },
    },
    {
      selector: '#offscreen',
      tag: 'div',
      text: 'Offscreen',
      html: '<div id="offscreen">Offscreen</div>',
      url: 'https://example.com/page',
      title: 'Example page',
      pickedAt: 3,
      markId: 'm3',
      label: 3,
      annotation: '',
      bounds: { x: 900, y: 700, width: 100, height: 100 },
    },
  ]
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
      width: IMAGE_WIDTH,
      height: IMAGE_HEIGHT,
      mimeType: 'image/png',
    },
    viewport: { width: IMAGE_WIDTH, height: IMAGE_HEIGHT },
    elements: makeElements(),
    ...overrides,
  }
}

const roots: Root[] = []
let fakeCanvas: FakeCanvas
let toDataUrlMock: ReturnType<typeof vi.fn>
let confirmMock: ReturnType<typeof vi.fn>
let anchorClicks: { download: string; href: string }[]

beforeAll(() => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  fakeCanvas = makeFakeCanvas()
  HTMLCanvasElement.prototype.getContext = vi.fn(
    () => fakeCanvas.context,
  ) as unknown as typeof HTMLCanvasElement.prototype.getContext
  toDataUrlMock = vi.fn((type?: string) =>
    type === 'image/jpeg' ? dataUrlOfSize('jpeg', 40) : SAVED_PNG,
  )
  HTMLCanvasElement.prototype.toDataURL =
    toDataUrlMock as unknown as typeof HTMLCanvasElement.prototype.toDataURL
  HTMLCanvasElement.prototype.getBoundingClientRect = () => makeRect(IMAGE_WIDTH, IMAGE_HEIGHT)
  anchorClicks = []
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    anchorClicks.push({ download: this.download, href: this.href })
  })
  confirmMock = vi.fn(() => true)
  Object.defineProperty(window, 'confirm', {
    value: confirmMock,
    writable: true,
    configurable: true,
  })
})

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => {
      root.unmount()
    })
  }
  document.body.innerHTML = ''
  document.documentElement.lang = ''
  vi.restoreAllMocks()
})

interface Harness {
  bridge: AnnotatorBridge
  getDraft: ReturnType<typeof vi.fn>
  save: ReturnType<typeof vi.fn>
  cancel: ReturnType<typeof vi.fn>
  copyImage: ReturnType<typeof vi.fn>
  onClose: ReturnType<typeof vi.fn>
  onPinned: ReturnType<typeof vi.fn>
  container: HTMLDivElement
  root: Root
}

interface MountOptions {
  draft?: PickedScreenshotDraft
  getDraftResult?: AnnotatorDraftResult | 'reject'
  saveResult?: AnnotatorAck
  cancelResult?: AnnotatorAck
  copyResult?: AnnotatorAck
  search?: string
  syncDocumentLang?: boolean
  guardUnload?: boolean
  /** Mount inside an open shadow root (mirrors the real overlay host). */
  shadow?: boolean
}

async function flushAsync(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function mount(options: MountOptions = {}): Promise<Harness> {
  const draft = options.draft ?? makeDraft()
  const getDraft = vi.fn(async (): Promise<AnnotatorDraftResult> => {
    if (options.getDraftResult === 'reject') throw new Error('worker unreachable')
    return options.getDraftResult ?? { ok: true, draft }
  })
  const save = vi.fn(async (): Promise<AnnotatorAck> => options.saveResult ?? { ok: true })
  const cancel = vi.fn(async (): Promise<AnnotatorAck> => options.cancelResult ?? { ok: true })
  const copyImage = vi.fn(async (): Promise<AnnotatorAck> => options.copyResult ?? { ok: true })
  const bridge: AnnotatorBridge = { getDraft, save, cancel, copyImage }
  const onClose = vi.fn()
  const onPinned = vi.fn((_dataUrl: string) => {})
  const host = document.createElement('div')
  document.body.appendChild(host)
  let container: HTMLDivElement
  if (options.shadow) {
    const shadow = host.attachShadow({ mode: 'open' })
    container = document.createElement('div')
    shadow.appendChild(container)
  } else {
    container = host
  }
  const root = createRoot(container)
  roots.push(root)
  await act(async () => {
    root.render(
      createElement(AnnotatorApp, {
        bridge,
        loadImage: fakeLoadImage,
        search: options.search ?? '?draftId=draft-1',
        onClose,
        onPinned,
        syncDocumentLang: options.syncDocumentLang,
        guardUnload: options.guardUnload,
      }),
    )
  })
  await flushAsync()
  return { bridge, getDraft, save, cancel, copyImage, onClose, onPinned, container, root }
}

function buttonByLabel(container: HTMLElement, label: string): HTMLButtonElement {
  const button = [...container.querySelectorAll('button')].find(
    (candidate) => candidate.getAttribute('aria-label') === label,
  )
  if (!button) throw new Error(`No button labelled "${label}"`)
  return button
}

function buttonByText(container: HTMLElement, text: string): HTMLButtonElement {
  const button = [...container.querySelectorAll('button')].find(
    (candidate) => candidate.textContent?.trim() === text,
  )
  if (!button) throw new Error(`No button with text "${text}"`)
  return button
}

function groupByLabel(container: HTMLElement, label: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[role="group"][aria-label="${label}"]`)
}

function toolbar(container: HTMLElement): HTMLElement | null {
  return container.querySelector<HTMLElement>('[role="toolbar"]')
}

function mainCanvas(container: HTMLElement): HTMLCanvasElement {
  const canvas = container.querySelector<HTMLCanvasElement>('canvas')
  if (!canvas) throw new Error('No editor canvas')
  return canvas
}

function inlineTextEditor(container: HTMLElement): HTMLTextAreaElement | null {
  return container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Text"]')
}

function cropHandles(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('[data-crop-handle]')]
}

function cropHandle(container: HTMLElement, handle: CropHandle): HTMLElement {
  const element = container.querySelector<HTMLElement>(`[data-crop-handle="${handle}"]`)
  if (!element) throw new Error(`No crop handle "${handle}"`)
  return element
}

async function click(element: HTMLElement): Promise<void> {
  await act(async () => {
    element.click()
  })
}

async function clickTool(harness: Harness, label: string): Promise<void> {
  await click(buttonByLabel(harness.container, label))
}

function firePointer(
  canvas: HTMLCanvasElement,
  type: 'pointerdown' | 'pointermove' | 'pointerup',
  x: number,
  y: number,
): void {
  canvas.dispatchEvent(
    new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: y,
      button: 0,
      buttons: type === 'pointerup' ? 0 : 1,
    }),
  )
}

async function dragOn(
  canvas: HTMLCanvasElement,
  from: { x: number; y: number },
  to: { x: number; y: number },
): Promise<void> {
  await act(async () => {
    firePointer(canvas, 'pointerdown', from.x, from.y)
    firePointer(canvas, 'pointermove', to.x, to.y)
    firePointer(canvas, 'pointerup', to.x, to.y)
  })
}

async function clickCanvas(canvas: HTMLCanvasElement, x: number, y: number): Promise<void> {
  await act(async () => {
    firePointer(canvas, 'pointerdown', x, y)
    firePointer(canvas, 'pointerup', x, y)
  })
}

/** Press a crop handle, then move/release on the canvas (the pointer is captured there). */
async function dragHandle(
  harness: Harness,
  handle: CropHandle,
  from: { x: number; y: number },
  to: { x: number; y: number },
): Promise<void> {
  const element = cropHandle(harness.container, handle)
  const canvas = mainCanvas(harness.container)
  await act(async () => {
    element.dispatchEvent(
      new MouseEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        clientX: from.x,
        clientY: from.y,
        button: 0,
        buttons: 1,
      }),
    )
    firePointer(canvas, 'pointermove', to.x, to.y)
    firePointer(canvas, 'pointerup', to.x, to.y)
  })
}

/** Drag a selection and wait for the automatic switch to annotation. */
async function selectArea(
  harness: Harness,
  from: { x: number; y: number },
  to: { x: number; y: number },
): Promise<void> {
  await dragOn(mainCanvas(harness.container), from, to)
  await flushAsync()
}

async function selectFullPage(harness: Harness): Promise<void> {
  await clickCanvas(mainCanvas(harness.container), 400, 300)
  await flushAsync()
}

async function typeInto(textarea: HTMLTextAreaElement, value: string): Promise<void> {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
    setter?.call(textarea, value)
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function pressKey(textarea: HTMLTextAreaElement, key: string): Promise<void> {
  await act(async () => {
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
}

function dispatchWindowKey(init: KeyboardEventInit): void {
  window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, composed: true, ...init }))
}

async function confirmClick(harness: Harness): Promise<void> {
  await click(buttonByLabel(harness.container, t.annotatorConfirm))
  await flushAsync()
}

async function downloadClick(harness: Harness): Promise<void> {
  await click(buttonByLabel(harness.container, t.annotatorDownload))
  await flushAsync()
}

function lastSave(harness: Harness): PickedScreenshotSave {
  const call = harness.save.mock.calls[0] as [string, PickedScreenshotSave] | undefined
  if (!call) throw new Error('save was never called')
  expect(call[0]).toBe('draft-1')
  return call[1]
}

function recordedColor(fake: FakeCanvas, prop: string, value: unknown): number {
  return fake.recorded.findIndex((entry) => entry.prop === prop && entry.value === value)
}

// --- Pure layout ------------------------------------------------------------

describe('layout helpers', () => {
  it('fits the capture into the viewport and centers it', () => {
    expect(fitImageToViewport({ width: 800, height: 600 }, { width: 1024, height: 768 })).toEqual({
      scale: 1.28,
      rect: { left: 0, top: 0, width: 1024, height: 768 },
    })
    const letterboxed = fitImageToViewport(
      { width: 800, height: 600 },
      { width: 1000, height: 1000 },
    )
    expect(letterboxed.scale).toBeCloseTo(1.25)
    expect(letterboxed.rect).toEqual({ left: 0, top: 125, width: 1000, height: 750 })
  })

  it('maps crop rectangles and shows page CSS dimensions in the badge', () => {
    const fit = fitImageToViewport({ width: 800, height: 600 }, { width: 800, height: 600 })
    expect(cropDisplayRect(fit, { x: 100, y: 50, width: 200, height: 150 })).toEqual({
      left: 100,
      top: 50,
      width: 200,
      height: 150,
    })
    // Retina capture (1600×1200 image for an 800×600 page): badge uses CSS px.
    expect(
      pageDimensions(
        { x: 0, y: 0, width: 400, height: 300 },
        { width: 1600, height: 1200 },
        { width: 800, height: 600 },
      ),
    ).toEqual({ width: 200, height: 150 })
  })

  it('places the toolbar below, flips above, then sticks to the viewport bottom', () => {
    const viewport = { width: 1000, height: 800 }
    const toolbarSize = { width: 200, height: 40 }
    expect(
      placeToolbar({
        crop: { left: 400, top: 100, width: 200, height: 100 },
        viewport,
        toolbar: toolbarSize,
      }),
    ).toEqual({ left: 400, top: 208 })
    expect(
      placeToolbar({
        crop: { left: 400, top: 700, width: 200, height: 80 },
        viewport,
        toolbar: toolbarSize,
      }),
    ).toEqual({ left: 400, top: 652 })
    expect(
      placeToolbar({
        crop: { left: 400, top: 20, width: 200, height: 760 },
        viewport,
        toolbar: toolbarSize,
      }),
    ).toEqual({ left: 400, top: 752 })
    expect(
      placeToolbar({
        crop: { left: 0, top: 0, width: 100, height: 100 },
        viewport,
        toolbar: toolbarSize,
      }).left,
    ).toBe(8)
    expect(
      placeToolbar({
        crop: { left: 900, top: 0, width: 100, height: 100 },
        viewport,
        toolbar: toolbarSize,
      }).left,
    ).toBe(792)
  })

  it('places the badge above the selection or tucks it inside at the top edge', () => {
    const viewport = { width: 1000, height: 800 }
    const badge = { width: 80, height: 20 }
    expect(
      placeBadge({
        crop: { left: 100, top: 100, width: 200, height: 100 },
        viewport,
        badge,
      }),
    ).toEqual({ left: 100, top: 72 })
    expect(
      placeBadge({ crop: { left: 100, top: 10, width: 200, height: 100 }, viewport, badge }),
    ).toEqual({ left: 100, top: 18 })
    expect(
      placeBadge({ crop: { left: 950, top: 100, width: 50, height: 100 }, viewport, badge }).left,
    ).toBe(912)
  })

  it('treats only a whole-pixel rectangle as a usable drag crop', () => {
    expect(DRAG_THRESHOLD_PX).toBe(4)
    expect(isUsableCrop({ x: 0, y: 0, width: 1, height: 1 })).toBe(true)
    expect(isUsableCrop({ x: 0, y: 0, width: 0.5, height: 10 })).toBe(false)
    expect(isUsableCrop({ x: 0, y: 0, width: Number.NaN, height: 10 })).toBe(false)
  })
})

// --- Loading -----------------------------------------------------------------

describe('loading and failure states', () => {
  it('shows the full-screenshot selection stage with no header, toolbar or sidebar', async () => {
    const harness = await mount()
    expect(harness.getDraft).toHaveBeenCalledWith('draft-1')
    const text = harness.container.textContent ?? ''
    expect(text).toContain(t.annotatorSelectHint)
    expect(harness.container.querySelector('h1, h2, aside')).toBeNull()
    expect(toolbar(harness.container)).toBeNull()
    expect(harness.container.querySelectorAll('textarea')).toHaveLength(0)
    expect(mainCanvas(harness.container).getAttribute('aria-label')).toBe(t.annotatorCanvasLabel)
    expect(document.documentElement.lang).toBe('en')
  })

  it('shows the worker detail when the draft is gone and closes on Close', async () => {
    const harness = await mount({ getDraftResult: { ok: false, error: 'Draft expired' } })
    const alert = harness.container.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain(t.annotatorLoadFailed)
    expect(alert?.textContent).toContain('Draft expired')
    await click(buttonByText(harness.container, t.annotatorClose))
    await flushAsync()
    expect(harness.cancel).toHaveBeenCalledWith('draft-1')
    expect(harness.onClose).toHaveBeenCalledTimes(1)
  })

  it('fails clearly when the URL has no draftId and when the worker is unreachable', async () => {
    const missing = await mount({ search: '' })
    expect(missing.getDraft).not.toHaveBeenCalled()
    expect(missing.container.querySelector('[role="alert"]')?.textContent).toContain(
      t.annotatorLoadFailed,
    )
    const unreachable = await mount({ getDraftResult: 'reject' })
    const alert = unreachable.container.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain(t.annotatorLoadFailed)
    expect(alert?.textContent).toContain('worker unreachable')
  })

  it('uses the draft locale and keeps the page lang when mounted as an overlay', async () => {
    const harness = await mount({
      draft: makeDraft({ locale: 'zh' }),
      syncDocumentLang: false,
    })
    expect(harness.container.textContent).toContain(zh.annotatorSelectHint)
    expect(mainCanvas(harness.container).getAttribute('aria-label')).toBe(zh.annotatorCanvasLabel)
    expect(document.documentElement.lang).toBe('')
    await selectFullPage(harness)
    expect(toolbar(harness.container)).not.toBeNull()
    expect(buttonByLabel(harness.container, zh.annotatorToolEllipse)).toBeTruthy()
    expect(buttonByLabel(harness.container, zh.annotatorConfirm)).toBeTruthy()
  })
})

// --- Selection → annotate ----------------------------------------------------

describe('selection to annotation flow', () => {
  it('releases a dragged selection straight into annotation with toolbar and badge', async () => {
    const harness = await mount()
    await selectArea(harness, { x: 100, y: 100 }, { x: 300, y: 250 })
    expect(toolbar(harness.container)).not.toBeNull()
    expect(harness.container.textContent).not.toContain(t.annotatorSelectHint)
    expect(harness.container.textContent).toContain('200 × 150')
    // No "continue" step or page chrome.
    expect(harness.container.textContent).not.toContain('Continue')
    expect(harness.container.querySelector('h1, h2, aside')).toBeNull()
    expect(harness.container.querySelectorAll('textarea')).toHaveLength(0)
    // All expected toolbar buttons exist.
    for (const label of [
      t.annotatorToolRect,
      t.annotatorToolEllipse,
      t.annotatorToolArrow,
      t.annotatorToolPen,
      t.annotatorToolText,
      t.annotatorUndo,
      t.annotatorDownload,
      t.annotatorCancel,
      t.annotatorConfirm,
    ]) {
      expect(buttonByLabel(harness.container, label)).toBeTruthy()
    }
    // The show/hide element-boxes toggle was removed from the toolbar.
    expect(harness.container.querySelector('button[aria-label*="element box" i]')).toBeNull()
    expect(harness.container.querySelector('button[aria-label*="元素框"]')).toBeNull()
  })

  it('treats a click without dragging as selecting the full page', async () => {
    const harness = await mount()
    await selectFullPage(harness)
    expect(toolbar(harness.container)).not.toBeNull()
    expect(harness.container.textContent).toContain('800 × 600')
  })

  it('treats a sub-threshold wiggle as a click and normalizes reverse drags', async () => {
    const wiggle = await mount()
    await dragOn(mainCanvas(wiggle.container), { x: 200, y: 200 }, { x: 202, y: 201 })
    await flushAsync()
    expect(wiggle.container.textContent).toContain('800 × 600')

    const reverse = await mount()
    await selectArea(reverse, { x: 300, y: 250 }, { x: 100, y: 100 })
    expect(reverse.container.textContent).toContain('200 × 150')
  })

  it('shows the dimensions badge in page CSS pixels for Retina captures', async () => {
    const harness = await mount({
      draft: makeDraft({
        image: {
          dataUrl: 'data:image/png;base64,AAAA',
          width: 1600,
          height: 1200,
          mimeType: 'image/png',
        },
        viewport: { width: 800, height: 600 },
      }),
    })
    const canvas = mainCanvas(harness.container)
    // Mock rect is 800×600 CSS for a 1600×1200 image → x2 image pixels per CSS px.
    await dragOn(canvas, { x: 50, y: 50 }, { x: 150, y: 100 })
    await flushAsync()
    // 100×50 CSS selection → 200×100 image pixels → badge reports 100 × 50.
    expect(harness.container.textContent).toContain('100 × 50')
  })
})

// --- Tools, styles, history --------------------------------------------------

describe('tools, styles and history', () => {
  it('toggles drawing tools and applies the chosen stroke width and color', async () => {
    const harness = await mount()
    await selectFullPage(harness)
    const canvas = mainCanvas(harness.container)

    // No drawing tool selected initially → no style row.
    expect(groupByLabel(harness.container, t.annotatorColorGroup)).toBeNull()
    expect(buttonByLabel(harness.container, t.annotatorToolRect).getAttribute('aria-pressed')).toBe(
      'false',
    )

    await clickTool(harness, t.annotatorToolRect)
    expect(buttonByLabel(harness.container, t.annotatorToolRect).getAttribute('aria-pressed')).toBe(
      'true',
    )
    expect(groupByLabel(harness.container, t.annotatorStrokeGroup)).not.toBeNull()
    expect(groupByLabel(harness.container, t.annotatorColorGroup)).not.toBeNull()
    expect(buttonByLabel(harness.container, t.annotatorColorRed).getAttribute('aria-pressed')).toBe(
      'true',
    )
    expect(
      buttonByLabel(harness.container, t.annotatorStrokeMedium).getAttribute('aria-pressed'),
    ).toBe('true')

    await clickTool(harness, t.annotatorColorBlue)
    await clickTool(harness, t.annotatorStrokeThick)
    expect(
      buttonByLabel(harness.container, t.annotatorColorBlue).getAttribute('aria-pressed'),
    ).toBe('true')
    expect(
      buttonByLabel(harness.container, t.annotatorStrokeThick).getAttribute('aria-pressed'),
    ).toBe('true')

    fakeCanvas.recorded.length = 0
    await dragOn(canvas, { x: 100, y: 100 }, { x: 300, y: 200 })
    const blueAt = recordedColor(fakeCanvas, 'strokeStyle', '#3b82f6')
    expect(blueAt).toBeGreaterThanOrEqual(0)
    // The blue stroke is painted with the thick width (7), not the medium default.
    expect(
      fakeCanvas.recorded.some(
        (entry, index) => index > blueAt && entry.prop === 'lineWidth' && entry.value === 7,
      ),
    ).toBe(true)

    // Clicking the active tool returns to select/move and hides the style row.
    await clickTool(harness, t.annotatorToolRect)
    expect(buttonByLabel(harness.container, t.annotatorToolRect).getAttribute('aria-pressed')).toBe(
      'false',
    )
    expect(groupByLabel(harness.container, t.annotatorColorGroup)).toBeNull()
    expect(buttonByLabel(harness.container, t.annotatorUndo).disabled).toBe(false)
    expect(buttonByLabel(harness.container, t.annotatorUndo).getAttribute('aria-label')).toBe(
      t.annotatorUndo,
    )
  })

  it('draws ellipses, arrows and pen strokes, and supports undo/redo/delete/nudge', async () => {
    const harness = await mount()
    await selectFullPage(harness)
    const canvas = mainCanvas(harness.container)
    const undo = () => buttonByLabel(harness.container, t.annotatorUndo)

    // Ellipse
    await clickTool(harness, t.annotatorToolEllipse)
    fakeCanvas.calls.length = 0
    await dragOn(canvas, { x: 100, y: 100 }, { x: 220, y: 180 })
    expect(fakeCanvas.calls).toContain('ellipse')
    expect(undo().disabled).toBe(false)

    // Arrow
    await clickTool(harness, t.annotatorToolArrow)
    await dragOn(canvas, { x: 300, y: 100 }, { x: 420, y: 160 })
    // Pen
    await clickTool(harness, t.annotatorToolPen)
    await act(async () => {
      firePointer(canvas, 'pointerdown', 100, 300)
      firePointer(canvas, 'pointermove', 160, 320)
      firePointer(canvas, 'pointermove', 240, 300)
      firePointer(canvas, 'pointerup', 300, 330)
    })
    // Undo the pen stroke, then redo it with the keyboard shortcut.
    await click(undo())
    expect(undo().disabled).toBe(false)
    await act(async () => {
      dispatchWindowKey({ key: 'z', ctrlKey: true, shiftKey: true })
    })
    expect(undo().disabled).toBe(false)

    // Undo everything: undo becomes disabled; Ctrl/Cmd+Z then redo restores.
    for (let index = 0; index < 6; index += 1) {
      if (undo().disabled) break
      await click(undo())
    }
    expect(undo().disabled).toBe(true)
    // Redo shortcut restores one step; Ctrl+Y redoes another.
    await act(async () => {
      dispatchWindowKey({ key: 'z', metaKey: true, shiftKey: true })
    })
    expect(undo().disabled).toBe(false)
    await act(async () => {
      dispatchWindowKey({ key: 'y', ctrlKey: true })
    })
    expect(undo().disabled).toBe(false)

    // Select the ellipse/arrow and delete it with Delete; redo/undo still work.
    await clickTool(harness, t.annotatorToolEllipse) // toggle off → select
    await act(async () => {
      firePointer(canvas, 'pointerdown', 160, 140)
      firePointer(canvas, 'pointerup', 160, 140)
    })
    const markerBefore = fakeCanvas.recorded.length
    await act(async () => {
      dispatchWindowKey({ key: 'Delete' })
      dispatchWindowKey({ key: 'ArrowRight' })
    })
    expect(fakeCanvas.recorded.length).toBeGreaterThanOrEqual(markerBefore)
    expect(undo().disabled).toBe(false)
    await act(async () => {
      dispatchWindowKey({ key: 'z', ctrlKey: true })
    })
    expect(undo().disabled).toBe(false)
  })

  it('edits a text label with the text tool, supports IME and Escape, and applies text color', async () => {
    const harness = await mount()
    await selectFullPage(harness)
    const canvas = mainCanvas(harness.container)

    await clickTool(harness, t.annotatorToolText)
    // Text shows colors only, no stroke-width group.
    expect(groupByLabel(harness.container, t.annotatorColorGroup)).not.toBeNull()
    expect(groupByLabel(harness.container, t.annotatorStrokeGroup)).toBeNull()
    expect(
      buttonByLabel(harness.container, t.annotatorColorWhite).getAttribute('aria-pressed'),
    ).toBe('true')
    await clickTool(harness, t.annotatorColorRed)

    await act(async () => {
      firePointer(canvas, 'pointerdown', 50, 60)
    })
    let editor = inlineTextEditor(harness.container)
    expect(editor?.placeholder).toBe(t.annotatorTextInputPlaceholder)
    expect(harness.container.textContent).toContain(t.annotatorTextInputHint)

    // IME composition Enter must not commit.
    await typeInto(editor!, '你好')
    await act(async () => {
      const composing = new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
        composed: true,
      })
      Object.defineProperty(composing, 'isComposing', { value: true })
      editor!.dispatchEvent(composing)
    })
    expect(inlineTextEditor(harness.container)).toBe(editor)

    // Esc cancels this edit without closing the overlay.
    await pressKey(editor!, 'Escape')
    expect(inlineTextEditor(harness.container)).toBeNull()
    expect(harness.onClose).not.toHaveBeenCalled()
    expect(harness.cancel).not.toHaveBeenCalled()

    // Red text color is applied to a new label.
    fakeCanvas.recorded.length = 0
    await act(async () => {
      firePointer(canvas, 'pointerdown', 50, 60)
    })
    editor = inlineTextEditor(harness.container)!
    await typeInto(editor, '  Hello  ')
    await pressKey(editor, 'Enter')
    expect(inlineTextEditor(harness.container)).toBeNull()
    expect(recordedColor(fakeCanvas, 'fillStyle', '#ef4444')).toBeGreaterThanOrEqual(0)

    // Double-click edits the existing label in place.
    await clickTool(harness, t.annotatorToolText) // toggle off → select
    await act(async () => {
      canvas.dispatchEvent(
        new MouseEvent('dblclick', {
          bubbles: true,
          cancelable: true,
          clientX: 60,
          clientY: 70,
        }),
      )
    })
    editor = inlineTextEditor(harness.container)
    expect(editor?.value).toBe('Hello')
    await typeInto(editor!, 'Second')
    await pressKey(editor!, 'Enter')
    await confirmClick(harness)
    expect(lastSave(harness).screenshot.texts).toEqual(['Second'])
    expect(harness.onClose).toHaveBeenCalledTimes(1)
  })

  it('commits an open text field on blur', async () => {
    const harness = await mount()
    await selectFullPage(harness)
    const canvas = mainCanvas(harness.container)
    await clickTool(harness, t.annotatorToolText)
    await act(async () => {
      firePointer(canvas, 'pointerdown', 80, 90)
    })
    const editor = inlineTextEditor(harness.container)!
    await typeInto(editor, 'Blur commit')
    await act(async () => {
      editor.blur()
    })
    expect(inlineTextEditor(harness.container)).toBeNull()
    await confirmClick(harness)
    expect(lastSave(harness).screenshot.texts).toEqual(['Blur commit'])
  })

  it('commits an open text field when the user clicks the canvas again', async () => {
    const harness = await mount()
    await selectFullPage(harness)
    const canvas = mainCanvas(harness.container)
    await clickTool(harness, t.annotatorToolText)
    await act(async () => {
      firePointer(canvas, 'pointerdown', 80, 90)
    })
    const editor = inlineTextEditor(harness.container)!
    await typeInto(editor, 'Click away')
    // First click commits the field; the next click starts a new one.
    await act(async () => {
      firePointer(canvas, 'pointerdown', 300, 300)
    })
    expect(inlineTextEditor(harness.container)).toBeNull()
    await act(async () => {
      firePointer(canvas, 'pointermove', 300, 300)
      firePointer(canvas, 'pointerup', 300, 300)
    })
    await clickTool(harness, t.annotatorToolText) // back to select
    await confirmClick(harness)
    expect(lastSave(harness).screenshot.texts).toEqual(['Click away'])
  })
})

// --- Element boxes and callouts ---------------------------------------------

describe('element boxes and callouts', () => {
  it('edits an element note by double-clicking its callout and saves it on the element', async () => {
    const harness = await mount()
    await selectFullPage(harness)
    const canvas = mainCanvas(harness.container)
    // Element 2: box (400,200 200×150), note "Existing note" → callout at
    // (400,358) sized 176×48 with the fake 10px/char measurer.
    await act(async () => {
      canvas.dispatchEvent(
        new MouseEvent('dblclick', {
          bubbles: true,
          cancelable: true,
          clientX: 450,
          clientY: 372,
        }),
      )
    })
    const editor = inlineTextEditor(harness.container)
    expect(editor?.value).toBe('Existing note')
    await typeInto(editor!, '  Edited callout  ')
    await pressKey(editor!, 'Enter')
    expect(inlineTextEditor(harness.container)).toBeNull()
    await confirmClick(harness)
    const save = lastSave(harness)
    expect(save.elements[1]?.annotation).toBe('Edited callout')
    expect(save.elements[0]?.annotation).toBe('')
    // Element notes are not duplicated into the free-text list.
    expect(save.screenshot.texts).toEqual([])
  })

  it('opens a callout with the text tool and clears the note when emptied', async () => {
    const harness = await mount()
    await selectFullPage(harness)
    const canvas = mainCanvas(harness.container)
    await clickTool(harness, t.annotatorToolText)
    await act(async () => {
      firePointer(canvas, 'pointerdown', 450, 372)
    })
    const editor = inlineTextEditor(harness.container)
    expect(editor?.value).toBe('Existing note')
    await typeInto(editor!, '   ')
    await pressKey(editor!, 'Enter')
    await confirmClick(harness)
    expect(lastSave(harness).elements[1]?.annotation).toBe('')
  })

  it('always draws element boxes and records intersecting labels in the payload', async () => {
    const harness = await mount()
    await selectArea(harness, { x: 100, y: 100 }, { x: 300, y: 250 })
    await confirmClick(harness)
    const save = lastSave(harness)
    expect(save.screenshot.boxesShown).toBe(true)
    expect(save.screenshot.visibleLabels).toEqual([1])
    expect(save.screenshot.crop).toEqual({ x: 100, y: 100, width: 200, height: 150 })
    expect(save.screenshot.width).toBe(200)
    expect(save.screenshot.height).toBe(150)
    expect(save.screenshot.viewport).toEqual({ width: 800, height: 600 })
    expect(save.elements.map((element) => element.annotation)).toEqual(['', 'Existing note', ''])
  })
})

// --- Confirm: save + clipboard copy -----------------------------------------

describe('confirm action', () => {
  it('flattens once, calls copy and save concurrently, and closes when both succeed', async () => {
    const harness = await mount()
    await selectArea(harness, { x: 100, y: 100 }, { x: 300, y: 250 })
    const canvas = mainCanvas(harness.container)
    await clickTool(harness, t.annotatorToolRect)
    await dragOn(canvas, { x: 140, y: 130 }, { x: 260, y: 210 })

    let resolveSave: (value: AnnotatorAck) => void = () => {}
    const pendingSave = new Promise<AnnotatorAck>((resolve) => {
      resolveSave = resolve
    })
    harness.save.mockImplementationOnce(() => pendingSave)

    await click(buttonByLabel(harness.container, t.annotatorConfirm))
    await flushAsync()

    // Both bridge calls were started before the save resolved (same user click).
    expect(harness.copyImage).toHaveBeenCalledTimes(1)
    expect(harness.save).toHaveBeenCalledTimes(1)
    expect(harness.onClose).not.toHaveBeenCalled()
    expect(toDataUrlMock).toHaveBeenCalledTimes(1)

    const save = lastSave(harness)
    expect(harness.copyImage).toHaveBeenCalledWith(save.screenshot.dataUrl)
    expect(save.screenshot.crop).toEqual({ x: 100, y: 100, width: 200, height: 150 })
    expect(save.screenshot.width).toBe(200)
    expect(save.screenshot.height).toBe(150)
    expect(save.screenshot.texts).toEqual([])
    expect(save.screenshot.boxesShown).toBe(true)
    expect(save.screenshot.visibleLabels).toEqual([1])
    expect(save.screenshot.dataUrl).toBe(SAVED_PNG)

    await act(async () => {
      resolveSave({ ok: true })
    })
    await flushAsync()
    expect(harness.onClose).toHaveBeenCalledTimes(1)
    expect(harness.cancel).not.toHaveBeenCalled()
  })

  it('stays open with a clear error when the save fails, and allows a retry', async () => {
    const harness = await mount({ saveResult: { ok: false, error: 'Draft expired' } })
    await selectFullPage(harness)
    await confirmClick(harness)

    const alert = harness.container.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain(t.annotatorSaveFailed)
    expect(alert?.textContent).toContain('Draft expired')
    expect(harness.onClose).not.toHaveBeenCalled()
    expect(toolbar(harness.container)).not.toBeNull()
    // Editing is still possible and the confirm button is ready for a retry.
    expect(buttonByLabel(harness.container, t.annotatorToolRect).disabled).toBe(false)
    expect(buttonByLabel(harness.container, t.annotatorConfirm).disabled).toBe(false)

    harness.save.mockImplementationOnce(async () => ({ ok: true }))
    await confirmClick(harness)
    expect(harness.onClose).toHaveBeenCalledTimes(1)
  })

  it('keeps the overlay open with a notice when the copy fails after a successful save', async () => {
    const harness = await mount({ copyResult: { ok: false, error: 'Needs HTTPS' } })
    await selectFullPage(harness)
    await confirmClick(harness)

    expect(harness.save).toHaveBeenCalledTimes(1)
    expect(harness.copyImage).toHaveBeenCalledTimes(1)
    expect(harness.onClose).not.toHaveBeenCalled()
    const alert = harness.container.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain(t.annotatorCopyFailedNotice)

    // MCP batch is already saved: editing is locked and confirm cannot run again.
    expect(buttonByLabel(harness.container, t.annotatorConfirm).disabled).toBe(true)
    expect(buttonByLabel(harness.container, t.annotatorToolRect).disabled).toBe(true)
    expect(buttonByLabel(harness.container, t.annotatorUndo).disabled).toBe(true)
    expect(buttonByLabel(harness.container, t.annotatorDownload).disabled).toBe(false)
    expect(buttonByLabel(harness.container, t.annotatorPin).disabled).toBe(true)
    expect(cropHandles(harness.container)).toHaveLength(0)
    // Clicking the disabled confirm must not call save again.
    await click(buttonByLabel(harness.container, t.annotatorConfirm))
    await flushAsync()
    expect(harness.save).toHaveBeenCalledTimes(1)

    // Download remains available for the manual save path.
    await downloadClick(harness)
    expect(anchorClicks).toHaveLength(1)
    expect(anchorClicks[0]?.download).toBe('browser-copilot-screenshot.png')
    expect(harness.save).toHaveBeenCalledTimes(1)
    expect(harness.onClose).not.toHaveBeenCalled()

    // X is now Close and does not cancel the already-saved batch.
    await click(buttonByLabel(harness.container, t.annotatorClose))
    await flushAsync()
    expect(harness.cancel).not.toHaveBeenCalled()
    expect(harness.onClose).toHaveBeenCalledTimes(1)
  })
})

// --- Download ----------------------------------------------------------------

describe('download action', () => {
  it('downloads the flattened PNG locally, keeps the overlay and does not touch the batch', async () => {
    const harness = await mount()
    await selectFullPage(harness)
    const canvas = mainCanvas(harness.container)
    await clickTool(harness, t.annotatorToolText)
    await act(async () => {
      firePointer(canvas, 'pointerdown', 60, 70)
    })
    const editor = inlineTextEditor(harness.container)!
    await typeInto(editor, 'Download me')
    await pressKey(editor, 'Enter')

    await downloadClick(harness)
    expect(anchorClicks).toHaveLength(1)
    expect(anchorClicks[0]?.download).toBe('browser-copilot-screenshot.png')
    expect(anchorClicks[0]?.href.startsWith('data:image/png;base64,')).toBe(true)
    expect(harness.save).not.toHaveBeenCalled()
    expect(harness.copyImage).not.toHaveBeenCalled()
    expect(harness.cancel).not.toHaveBeenCalled()
    expect(harness.onClose).not.toHaveBeenCalled()
    // Editing stays available after a download.
    expect(buttonByLabel(harness.container, t.annotatorToolRect).disabled).toBe(false)
    expect(toDataUrlMock).toHaveBeenCalledTimes(1)
  })

  it('reports a download failure without closing or losing edits', async () => {
    const harness = await mount()
    await selectFullPage(harness)
    toDataUrlMock.mockReturnValue('not-a-data-url')
    await downloadClick(harness)
    const alert = harness.container.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain(t.annotatorDownloadFailed)
    expect(harness.onClose).not.toHaveBeenCalled()
    expect(buttonByLabel(harness.container, t.annotatorToolRect).disabled).toBe(false)
  })
})

// --- Cancel / Esc ------------------------------------------------------------

describe('cancel and Escape behaviour', () => {
  it('X cancels immediately with no confirm dialog and closes', async () => {
    const harness = await mount()
    await selectFullPage(harness)
    await clickTool(harness, t.annotatorToolRect)
    await dragOn(mainCanvas(harness.container), { x: 100, y: 100 }, { x: 200, y: 200 })
    await click(buttonByLabel(harness.container, t.annotatorCancel))
    await flushAsync()
    expect(confirmMock).not.toHaveBeenCalled()
    expect(harness.cancel).toHaveBeenCalledWith('draft-1')
    expect(harness.onClose).toHaveBeenCalledTimes(1)
  })

  it('Escape in the selection stage closes the capture', async () => {
    const harness = await mount()
    await act(async () => {
      dispatchWindowKey({ key: 'Escape' })
    })
    await flushAsync()
    expect(harness.cancel).toHaveBeenCalledWith('draft-1')
    expect(harness.onClose).toHaveBeenCalledTimes(1)
  })

  it('Escape cancels a live selection drag first, then closes on the next press', async () => {
    const harness = await mount()
    const canvas = mainCanvas(harness.container)
    await act(async () => {
      firePointer(canvas, 'pointerdown', 100, 100)
      firePointer(canvas, 'pointermove', 300, 250)
    })
    expect(harness.container.textContent).toContain('200 × 150')
    await act(async () => {
      dispatchWindowKey({ key: 'Escape' })
    })
    expect(harness.onClose).not.toHaveBeenCalled()
    await act(async () => {
      firePointer(canvas, 'pointerup', 300, 250)
    })
    await flushAsync()
    // The canceled drag did not select anything.
    expect(toolbar(harness.container)).toBeNull()
    expect(harness.cancel).not.toHaveBeenCalled()
    await act(async () => {
      dispatchWindowKey({ key: 'Escape' })
    })
    await flushAsync()
    expect(harness.cancel).toHaveBeenCalledWith('draft-1')
    expect(harness.onClose).toHaveBeenCalledTimes(1)
  })

  it('Escape deselects the selected annotation before closing', async () => {
    const harness = await mount()
    await selectFullPage(harness)
    await clickTool(harness, t.annotatorToolRect)
    await dragOn(mainCanvas(harness.container), { x: 100, y: 100 }, { x: 220, y: 180 })
    // The new rect is selected: Esc clears the selection only.
    await act(async () => {
      dispatchWindowKey({ key: 'Escape' })
    })
    await flushAsync()
    expect(harness.onClose).not.toHaveBeenCalled()
    expect(harness.container.querySelector('[role="toolbar"]')).not.toBeNull()
    await act(async () => {
      dispatchWindowKey({ key: 'Escape' })
    })
    await flushAsync()
    expect(harness.cancel).toHaveBeenCalledWith('draft-1')
    expect(harness.onClose).toHaveBeenCalledTimes(1)
  })

  it('Escape during a text edit only cancels the edit', async () => {
    const harness = await mount()
    await selectFullPage(harness)
    const canvas = mainCanvas(harness.container)
    await clickTool(harness, t.annotatorToolText)
    await act(async () => {
      firePointer(canvas, 'pointerdown', 80, 90)
    })
    const editor = inlineTextEditor(harness.container)!
    await typeInto(editor, 'Nope')
    await pressKey(editor, 'Escape')
    expect(inlineTextEditor(harness.container)).toBeNull()
    expect(harness.onClose).not.toHaveBeenCalled()
    expect(harness.cancel).not.toHaveBeenCalled()

    await confirmClick(harness)
    expect(lastSave(harness).screenshot.texts).toEqual([])
  })

  it('guards unload only after edits', async () => {
    const harness = await mount({ guardUnload: true })
    const beforeSelect = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(beforeSelect)
    expect(beforeSelect.defaultPrevented).toBe(false)

    await selectFullPage(harness)
    const freshSelection = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(freshSelection)
    expect(freshSelection.defaultPrevented).toBe(false)

    await clickTool(harness, t.annotatorToolRect)
    await dragOn(mainCanvas(harness.container), { x: 100, y: 100 }, { x: 200, y: 200 })
    const edited = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(edited)
    expect(edited.defaultPrevented).toBe(true)
  })

  it('does not guard unload when mounted as an overlay', async () => {
    const overlay = await mount({ guardUnload: false })
    await selectFullPage(overlay)
    await clickTool(overlay, t.annotatorToolRect)
    await dragOn(mainCanvas(overlay.container), { x: 100, y: 100 }, { x: 200, y: 200 })
    const overlayEvent = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(overlayEvent)
    expect(overlayEvent.defaultPrevented).toBe(false)
  })
})

// --- Shadow DOM overlay specifics -------------------------------------------

describe('shadow DOM overlay keyboard handling', () => {
  it('keeps Enter/Delete/Ctrl+Z owned by the text field inside a shadow root', async () => {
    const harness = await mount({ shadow: true })
    await selectFullPage(harness)
    const canvas = mainCanvas(harness.container)
    await clickTool(harness, t.annotatorToolText)
    await act(async () => {
      firePointer(canvas, 'pointerdown', 80, 90)
    })
    let editor = inlineTextEditor(harness.container)!
    await typeInto(editor, 'Hello')
    // A committed label is selected; pressing Enter must not immediately reopen
    // the field through the window shortcut listener (events from a shadow root
    // are retargeted to the host outside it).
    await pressKey(editor, 'Enter')
    expect(inlineTextEditor(harness.container)).toBeNull()

    // Edit the existing label; Backspace/Ctrl+Z must stay inside the field and
    // keep the annotation alive.
    await clickTool(harness, t.annotatorToolText) // back to select
    await act(async () => {
      canvas.dispatchEvent(
        new MouseEvent('dblclick', {
          bubbles: true,
          cancelable: true,
          composed: true,
          clientX: 90,
          clientY: 100,
        }),
      )
    })
    editor = inlineTextEditor(harness.container)!
    expect(editor.value).toBe('Hello')
    await act(async () => {
      for (const init of [
        { key: 'Backspace' },
        { key: 'z', ctrlKey: true },
        { key: 'ArrowRight' },
        { key: 'Delete' },
      ]) {
        editor.dispatchEvent(
          new KeyboardEvent('keydown', {
            bubbles: true,
            cancelable: true,
            composed: true,
            ...init,
          }),
        )
      }
    })
    expect(inlineTextEditor(harness.container)).toBe(editor)
    expect(editor.value).toBe('Hello')
    await pressKey(editor, 'Enter')
    expect(inlineTextEditor(harness.container)).toBeNull()

    await confirmClick(harness)
    expect(lastSave(harness).screenshot.texts).toEqual(['Hello'])
    expect(harness.onClose).toHaveBeenCalledTimes(1)
  })
})

// --- Moving and nudging ------------------------------------------------------

describe('moving annotations', () => {
  it('moves a selected rectangle by dragging and nudges it with arrow keys', async () => {
    const harness = await mount()
    await selectFullPage(harness)
    const canvas = mainCanvas(harness.container)
    await clickTool(harness, t.annotatorToolRect)
    await dragOn(canvas, { x: 100, y: 100 }, { x: 300, y: 200 })
    await clickTool(harness, t.annotatorToolRect) // toggle off → select

    fakeCanvas.rects.length = 0
    // Grab the left border: only the outline is draggable.
    await dragOn(canvas, { x: 100, y: 150 }, { x: 150, y: 180 })
    expect(
      fakeCanvas.rects.some(
        (rect) => rect[0] === 150 && rect[1] === 130 && rect[2] === 200 && rect[3] === 100,
      ),
    ).toBe(true)

    fakeCanvas.rects.length = 0
    await act(async () => {
      dispatchWindowKey({ key: 'ArrowRight' })
    })
    await act(async () => {
      dispatchWindowKey({ key: 'ArrowDown', shiftKey: true })
    })
    expect(
      fakeCanvas.rects.some(
        (rect) => rect[0] === 151 && rect[1] === 140 && rect[2] === 200 && rect[3] === 100,
      ),
    ).toBe(true)
  })

  it('moves a pen stroke with the pen tool still active instead of drawing a new one', async () => {
    const harness = await mount()
    await selectFullPage(harness)
    const canvas = mainCanvas(harness.container)
    await clickTool(harness, t.annotatorToolPen)
    await dragOn(canvas, { x: 100, y: 100 }, { x: 200, y: 200 })

    // Pen tool stays active: dragging from the stroke moves it (+30,+20).
    fakeCanvas.pathPoints.length = 0
    await dragOn(canvas, { x: 150, y: 150 }, { x: 180, y: 170 })
    expect(fakeCanvas.pathPoints).toContainEqual({ x: 230, y: 220 })

    // The move replaced the existing stroke (one add in history), not added another.
    await act(async () => {
      dispatchWindowKey({ key: 'z', ctrlKey: true })
    })
    fakeCanvas.pathPoints.length = 0
    await act(async () => {
      dispatchWindowKey({ key: 'z', ctrlKey: true, shiftKey: true })
    })
    expect(fakeCanvas.pathPoints).toContainEqual({ x: 230, y: 220 })
  })

  it('moves an existing rectangle with the rectangle tool still active', async () => {
    const harness = await mount()
    await selectFullPage(harness)
    const canvas = mainCanvas(harness.container)
    await clickTool(harness, t.annotatorToolRect)
    await dragOn(canvas, { x: 100, y: 100 }, { x: 300, y: 200 })

    fakeCanvas.rects.length = 0
    await dragOn(canvas, { x: 100, y: 150 }, { x: 150, y: 180 })
    expect(
      fakeCanvas.rects.some(
        (rect) => rect[0] === 150 && rect[1] === 130 && rect[2] === 200 && rect[3] === 100,
      ),
    ).toBe(true)
  })

  it('moves text by dragging and edits it on a plain click with the text tool', async () => {
    const harness = await mount()
    await selectFullPage(harness)
    const canvas = mainCanvas(harness.container)
    await clickTool(harness, t.annotatorToolText)
    await act(async () => {
      firePointer(canvas, 'pointerdown', 80, 90)
    })
    const editor = inlineTextEditor(harness.container)!
    await typeInto(editor, 'Move me')
    await pressKey(editor, 'Enter')

    // Text tool stays active: dragging the text moves it (+40,+30) without
    // reopening the editor.
    fakeCanvas.texts.length = 0
    await dragOn(canvas, { x: 90, y: 100 }, { x: 130, y: 130 })
    expect(inlineTextEditor(harness.container)).toBeNull()
    expect(fakeCanvas.texts).toContainEqual({ text: 'Move me', x: 129, y: 144 })

    // A plain click on the moved text still opens the inline editor.
    await clickCanvas(canvas, 130, 130)
    expect(inlineTextEditor(harness.container)?.value).toBe('Move me')
  })
})

// --- More confirm edge cases -------------------------------------------------

describe('confirm edge cases', () => {
  it('shows a save error and keeps the overlay when flattening fails', async () => {
    const harness = await mount()
    await selectFullPage(harness)
    toDataUrlMock.mockReturnValue('not-a-data-url')
    await confirmClick(harness)
    const alert = harness.container.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain(t.annotatorSaveFailed)
    expect(harness.save).not.toHaveBeenCalled()
    expect(harness.copyImage).not.toHaveBeenCalled()
    expect(harness.onClose).not.toHaveBeenCalled()
    expect(buttonByLabel(harness.container, t.annotatorConfirm).disabled).toBe(false)
  })

  it('Escape after a copy failure closes without calling cancel', async () => {
    const harness = await mount({ copyResult: { ok: false } })
    await selectFullPage(harness)
    await confirmClick(harness)
    expect(harness.onClose).not.toHaveBeenCalled()
    expect(harness.container.querySelector('[role="alert"]')?.textContent).toContain(
      t.annotatorCopyFailedNotice,
    )
    await act(async () => {
      dispatchWindowKey({ key: 'Escape' })
    })
    await flushAsync()
    expect(harness.cancel).not.toHaveBeenCalled()
    expect(harness.onClose).toHaveBeenCalledTimes(1)
  })
})

// --- Crop frame: move + 8 resize handles ------------------------------------

describe('crop frame move and resize', () => {
  it('shows eight handles and moves the frame while annotations stay image-fixed', async () => {
    const harness = await mount()
    await selectArea(harness, { x: 100, y: 100 }, { x: 300, y: 250 })
    expect(cropHandles(harness.container)).toHaveLength(8)
    expect(
      cropHandles(harness.container)
        .map((el) => el.getAttribute('data-crop-handle'))
        .sort(),
    ).toEqual(['e', 'n', 'ne', 'nw', 's', 'se', 'sw', 'w'])

    const canvas = mainCanvas(harness.container)
    // Rect annotation at image (220,200)-(280,240) → crop-relative (120,100)-(180,140).
    await clickTool(harness, t.annotatorToolRect)
    await dragOn(canvas, { x: 220, y: 200 }, { x: 280, y: 240 })
    await clickTool(harness, t.annotatorToolRect) // back to select/move

    // Drag empty space inside the selection: image (140,140) → (190,170) = +50,+30.
    fakeCanvas.rects.length = 0
    await dragOn(canvas, { x: 140, y: 140 }, { x: 190, y: 170 })
    // New crop is (150,130,200,150); the annotation must stay at image
    // (220,200)-(280,240), i.e. crop-relative (70,70)-(130,110).
    expect(
      fakeCanvas.rects.some(
        (rect) => rect[0] === 70 && rect[1] === 70 && rect[2] === 60 && rect[3] === 40,
      ),
    ).toBe(true)
    expect(harness.container.textContent).toContain('200 × 150')

    // Undo/redo history was rebased too: undo removes the rect, redo brings it
    // back at the shifted coordinates.
    await act(async () => {
      dispatchWindowKey({ key: 'z', ctrlKey: true })
    })
    fakeCanvas.rects.length = 0
    await act(async () => {
      dispatchWindowKey({ key: 'z', ctrlKey: true, shiftKey: true })
    })
    expect(
      fakeCanvas.rects.some(
        (rect) => rect[0] === 70 && rect[1] === 70 && rect[2] === 60 && rect[3] === 40,
      ),
    ).toBe(true)

    await confirmClick(harness)
    const save = lastSave(harness)
    expect(save.screenshot.crop).toEqual({ x: 150, y: 130, width: 200, height: 150 })
    expect(save.screenshot.visibleLabels).toEqual([1])
  })

  it('recomputes intersecting element labels after a move and clamps at image edges', async () => {
    const harness = await mount()
    await selectArea(harness, { x: 100, y: 100 }, { x: 300, y: 250 })
    const canvas = mainCanvas(harness.container)
    // Move +200,+100 → crop (300,200,200,150); element 2 (400,200,200,150) now intersects.
    await dragOn(canvas, { x: 200, y: 200 }, { x: 400, y: 300 })
    await confirmClick(harness)
    let save = lastSave(harness)
    expect(save.screenshot.crop).toEqual({ x: 300, y: 200, width: 200, height: 150 })
    expect(save.screenshot.visibleLabels).toEqual([2])

    // Clamp at the image edge: a huge drag stops at x=600, y=450.
    const clamped = await mount()
    await selectArea(clamped, { x: 100, y: 100 }, { x: 300, y: 250 })
    await dragOn(mainCanvas(clamped.container), { x: 200, y: 200 }, { x: 2200, y: 2200 })
    await confirmClick(clamped)
    save = lastSave(clamped)
    expect(save.screenshot.crop).toEqual({ x: 600, y: 450, width: 200, height: 150 })
    expect(save.screenshot.visibleLabels).toEqual([])
  })

  it('moves annotations instead of the frame when the drag starts on one, and a plain click still deselects', async () => {
    const harness = await mount()
    await selectArea(harness, { x: 100, y: 100 }, { x: 300, y: 250 })
    const canvas = mainCanvas(harness.container)
    await clickTool(harness, t.annotatorToolRect)
    await dragOn(canvas, { x: 120, y: 120 }, { x: 200, y: 170 })
    await clickTool(harness, t.annotatorToolRect)

    // Plain click on empty space inside the selection: deselect (Delete no
    // longer removes the rect) and no frame move.
    await clickCanvas(canvas, 260, 220)
    expect(harness.container.textContent).toContain('200 × 150')
    await act(async () => {
      dispatchWindowKey({ key: 'Delete' })
    })

    // Dragging the rectangle's border moves the annotation only (+20,+20);
    // its hollow interior is not a drag target.
    fakeCanvas.rects.length = 0
    await dragOn(canvas, { x: 120, y: 140 }, { x: 140, y: 160 })
    expect(
      fakeCanvas.rects.some(
        (rect) => rect[0] === 40 && rect[1] === 40 && rect[2] === 80 && rect[3] === 50,
      ),
    ).toBe(true)
    await confirmClick(harness)
    expect(lastSave(harness).screenshot.crop).toEqual({ x: 100, y: 100, width: 200, height: 150 })
  })

  it('moves the crop frame from the dimmed area while a drawing tool is active', async () => {
    const harness = await mount()
    await selectArea(harness, { x: 100, y: 100 }, { x: 300, y: 250 })
    const canvas = mainCanvas(harness.container)
    await clickTool(harness, t.annotatorToolPen)

    // Outside the selection the dimmed backdrop drags the frame (+30,+20).
    await dragOn(canvas, { x: 50, y: 50 }, { x: 80, y: 70 })
    expect(harness.container.textContent).toContain('200 × 150')
    await confirmClick(harness)
    expect(lastSave(harness).screenshot.crop).toEqual({ x: 130, y: 120, width: 200, height: 150 })
  })

  it('moves only the crop frame with the move tool, even when dragging over an annotation', async () => {
    const harness = await mount()
    await selectArea(harness, { x: 100, y: 100 }, { x: 300, y: 250 })
    const canvas = mainCanvas(harness.container)
    await clickTool(harness, t.annotatorToolRect)
    await dragOn(canvas, { x: 120, y: 120 }, { x: 200, y: 170 })

    // Switching to the move tool drops any annotation selection and shows no style bar.
    await clickTool(harness, t.annotatorToolMove)
    expect(buttonByLabel(harness.container, t.annotatorToolMove).getAttribute('aria-pressed')).toBe(
      'true',
    )

    // Drag starting on the rectangle: the frame moves (+20,+20) while the
    // annotation stays fixed to image (120,120)-(200,170) → crop-relative (0,0)-(80,50).
    fakeCanvas.rects.length = 0
    await dragOn(canvas, { x: 160, y: 140 }, { x: 180, y: 160 })
    expect(
      fakeCanvas.rects.some(
        (rect) => rect[0] === 0 && rect[1] === 0 && rect[2] === 80 && rect[3] === 50,
      ),
    ).toBe(true)
    expect(harness.container.textContent).toContain('200 × 150')

    // Clicking the active move button again returns to the select tool.
    await clickTool(harness, t.annotatorToolMove)
    expect(buttonByLabel(harness.container, t.annotatorToolMove).getAttribute('aria-pressed')).toBe(
      'false',
    )

    await confirmClick(harness)
    const save = lastSave(harness)
    expect(save.screenshot.crop).toEqual({ x: 120, y: 120, width: 200, height: 150 })
  })

  it('shows the move cursor over existing annotations and drags them from the border', async () => {
    const harness = await mount()
    await selectArea(harness, { x: 100, y: 100 }, { x: 300, y: 250 })
    const canvas = mainCanvas(harness.container)
    // Rectangle at crop-relative (20,20)-(100,70), drawn in image coordinates.
    await clickTool(harness, t.annotatorToolRect)
    await dragOn(canvas, { x: 120, y: 120 }, { x: 200, y: 170 })
    await clickTool(harness, t.annotatorToolRect) // back to select

    // Hovering the rectangle's border shows the move cursor.
    await act(async () => {
      firePointer(canvas, 'pointermove', 120, 140)
    })
    expect(canvas.className).toContain('cursor-move')

    // The hollow interior of the rectangle is not draggable, nor is empty space.
    await act(async () => {
      firePointer(canvas, 'pointermove', 170, 145)
    })
    expect(canvas.className).not.toContain('cursor-move')
    await act(async () => {
      firePointer(canvas, 'pointermove', 260, 220)
    })
    expect(canvas.className).not.toContain('cursor-move')

    // Pressing on the border and dragging moves the rectangle (+20,+20).
    fakeCanvas.rects.length = 0
    await dragOn(canvas, { x: 120, y: 140 }, { x: 140, y: 160 })
    expect(
      fakeCanvas.rects.some(
        (rect) => rect[0] === 40 && rect[1] === 40 && rect[2] === 80 && rect[3] === 50,
      ),
    ).toBe(true)

    // Text is also a movable target: hovering it shows the move cursor.
    await clickTool(harness, t.annotatorToolText)
    await clickCanvas(canvas, 250, 210)
    const editor = inlineTextEditor(harness.container)!
    await typeInto(editor, 'Note')
    await pressKey(editor, 'Enter')
    await act(async () => {
      firePointer(canvas, 'pointermove', 185, 205)
    })
    expect(canvas.className).toContain('cursor-move')
  })

  it('resizes from a handle even while a drawing tool is active and enforces the 32px minimum', async () => {
    const harness = await mount()
    await selectArea(harness, { x: 100, y: 100 }, { x: 300, y: 250 })
    // Drawing tool active: handles still drag (they sit above the canvas).
    await clickTool(harness, t.annotatorToolEllipse)
    expect(cropHandles(harness.container)).toHaveLength(8)

    // East handle +50 → width 250.
    await dragHandle(harness, 'e', { x: 300, y: 175 }, { x: 350, y: 175 })
    expect(harness.container.textContent).toContain('250 × 150')

    // West handle dragged past the east edge: left clamps to right - 32.
    await dragHandle(harness, 'w', { x: 100, y: 175 }, { x: 700, y: 175 })
    expect(harness.container.textContent).toContain('32 × 150')

    await confirmClick(harness)
    const save = lastSave(harness)
    expect(save.screenshot.crop).toEqual({ x: 318, y: 100, width: 32, height: 150 })
  })

  it('rebases annotations when resizing from the west edge (origin changes)', async () => {
    const harness = await mount()
    await selectArea(harness, { x: 100, y: 100 }, { x: 300, y: 250 })
    const canvas = mainCanvas(harness.container)
    await clickTool(harness, t.annotatorToolRect)
    await dragOn(canvas, { x: 120, y: 120 }, { x: 200, y: 170 })
    await clickTool(harness, t.annotatorToolRect)

    fakeCanvas.rects.length = 0
    // West handle -30: crop x 100 → 70, width 200 → 230; annotation shifts +30 → x=50.
    await dragHandle(harness, 'w', { x: 100, y: 175 }, { x: 70, y: 175 })
    expect(
      fakeCanvas.rects.some(
        (rect) => rect[0] === 50 && rect[1] === 20 && rect[2] === 80 && rect[3] === 50,
      ),
    ).toBe(true)
    await confirmClick(harness)
    const save = lastSave(harness)
    expect(save.screenshot.crop).toEqual({ x: 70, y: 100, width: 230, height: 150 })
    expect(save.screenshot.visibleLabels).toEqual([1])
  })

  it('commits an open text edit before a handle drag can start', async () => {
    const harness = await mount()
    await selectArea(harness, { x: 100, y: 100 }, { x: 300, y: 250 })
    const canvas = mainCanvas(harness.container)
    await clickTool(harness, t.annotatorToolText)
    await act(async () => {
      firePointer(canvas, 'pointerdown', 150, 150)
    })
    const editor = inlineTextEditor(harness.container)!
    await typeInto(editor, 'Note')
    // First press on a handle only commits the text; frame stays put.
    await act(async () => {
      cropHandle(harness.container, 'e').dispatchEvent(
        new MouseEvent('pointerdown', {
          bubbles: true,
          cancelable: true,
          clientX: 300,
          clientY: 175,
          button: 0,
          buttons: 1,
        }),
      )
    })
    expect(inlineTextEditor(harness.container)).toBeNull()
    expect(harness.container.textContent).toContain('200 × 150')
    // The next drag resizes.
    await dragHandle(harness, 'e', { x: 300, y: 175 }, { x: 350, y: 175 })
    expect(harness.container.textContent).toContain('250 × 150')
    await confirmClick(harness)
    const save = lastSave(harness)
    expect(save.screenshot.texts).toEqual(['Note'])
    expect(save.screenshot.crop).toEqual({ x: 100, y: 100, width: 250, height: 150 })
  })

  it('cancels a live frame drag on Escape and restores the crop and rebased annotations', async () => {
    const harness = await mount()
    await selectArea(harness, { x: 100, y: 100 }, { x: 300, y: 250 })
    const canvas = mainCanvas(harness.container)
    await clickTool(harness, t.annotatorToolRect)
    await dragOn(canvas, { x: 220, y: 200 }, { x: 280, y: 240 }) // crop-relative (120,100)-(180,140)
    await clickTool(harness, t.annotatorToolRect) // back to select/move

    // Start dragging the west handle -30: crop x 100 → 70, annotation shifts to 150.
    await act(async () => {
      cropHandle(harness.container, 'w').dispatchEvent(
        new MouseEvent('pointerdown', {
          bubbles: true,
          cancelable: true,
          clientX: 100,
          clientY: 175,
          button: 0,
          buttons: 1,
        }),
      )
      firePointer(canvas, 'pointermove', 70, 175)
    })
    expect(harness.container.textContent).toContain('230 × 150')
    expect(
      fakeCanvas.rects.some(
        (rect) => rect[0] === 150 && rect[1] === 100 && rect[2] === 60 && rect[3] === 40,
      ),
    ).toBe(true)

    // Escape cancels the drag: crop and annotation return to the starting state.
    await act(async () => {
      dispatchWindowKey({ key: 'Escape' })
    })
    await act(async () => {
      firePointer(canvas, 'pointerup', 70, 175)
    })
    expect(harness.container.textContent).toContain('200 × 150')
    expect(
      fakeCanvas.rects.some(
        (rect) => rect[0] === 120 && rect[1] === 100 && rect[2] === 60 && rect[3] === 40,
      ),
    ).toBe(true)
    await confirmClick(harness)
    expect(lastSave(harness).screenshot.crop).toEqual({ x: 100, y: 100, width: 200, height: 150 })
  })

  it('hides handles and ignores frame drags once editing is locked after a copy failure', async () => {
    const harness = await mount({ copyResult: { ok: false } })
    await selectArea(harness, { x: 100, y: 100 }, { x: 300, y: 250 })
    const canvas = mainCanvas(harness.container)
    await clickTool(harness, t.annotatorToolRect)
    await dragOn(canvas, { x: 120, y: 120 }, { x: 200, y: 170 })
    await clickTool(harness, t.annotatorToolRect)
    expect(cropHandles(harness.container)).toHaveLength(8)

    await confirmClick(harness)
    expect(cropHandles(harness.container)).toHaveLength(0)

    // A would-be frame move is ignored: the annotation stays at crop-relative
    // (20,20)-(100,70). Had the frame moved by +50,+30 it would have been
    // rebased to (-30,-10) and clipped to (0,0,50,40) when drawn.
    fakeCanvas.rects.length = 0
    await dragOn(canvas, { x: 260, y: 220 }, { x: 310, y: 250 })
    await downloadClick(harness)
    expect(
      fakeCanvas.rects.some(
        (rect) => rect[0] === 20 && rect[1] === 20 && rect[2] === 80 && rect[3] === 50,
      ),
    ).toBe(true)
    expect(
      fakeCanvas.rects.some(
        (rect) => rect[0] === 0 && rect[1] === 0 && rect[2] === 50 && rect[3] === 40,
      ),
    ).toBe(false)
  })
})

// --- Pin to page -------------------------------------------------------------

describe('pin to page', () => {
  it('saves once, never touches the clipboard, calls onPinned with the image, then closes', async () => {
    const harness = await mount()
    await selectFullPage(harness)
    const canvas = mainCanvas(harness.container)
    await clickTool(harness, t.annotatorToolText)
    await act(async () => {
      firePointer(canvas, 'pointerdown', 80, 90)
    })
    const editor = inlineTextEditor(harness.container)!
    await typeInto(editor, 'Pin me')
    await pressKey(editor, 'Enter')

    // Pin sits in the action group directly before Download.
    const labels = [...harness.container.querySelectorAll('[role="toolbar"] button')].map(
      (button) => button.getAttribute('aria-label'),
    )
    expect(labels.indexOf(t.annotatorPin)).toBe(labels.indexOf(t.annotatorDownload) - 1)

    await click(buttonByLabel(harness.container, t.annotatorPin))
    await flushAsync()

    expect(harness.save).toHaveBeenCalledTimes(1)
    expect(harness.copyImage).not.toHaveBeenCalled()
    expect(harness.cancel).not.toHaveBeenCalled()
    expect(harness.onPinned).toHaveBeenCalledTimes(1)
    expect(harness.onClose).toHaveBeenCalledTimes(1)
    const save = lastSave(harness)
    expect(harness.onPinned).toHaveBeenCalledWith(save.screenshot.dataUrl)
    expect(save.screenshot.texts).toEqual(['Pin me'])
    expect(toDataUrlMock).toHaveBeenCalledTimes(1)
    // Save → pin callback → close.
    expect(harness.save.mock.invocationCallOrder[0] ?? 0).toBeLessThan(
      harness.onPinned.mock.invocationCallOrder[0] ?? 0,
    )
    expect(harness.onPinned.mock.invocationCallOrder[0] ?? 0).toBeLessThan(
      harness.onClose.mock.invocationCallOrder[0] ?? 0,
    )
  })

  it('shows the pinning state, blocks other actions and cannot double-save', async () => {
    const harness = await mount()
    await selectFullPage(harness)
    let resolveSave: (value: AnnotatorAck) => void = () => {}
    const pendingSave = new Promise<AnnotatorAck>((resolve) => {
      resolveSave = resolve
    })
    harness.save.mockImplementationOnce(() => pendingSave)

    await click(buttonByLabel(harness.container, t.annotatorPin))
    await flushAsync()

    // While pinning: spinner label, all other actions/editing disabled.
    expect(harness.save).toHaveBeenCalledTimes(1)
    expect(buttonByLabel(harness.container, t.annotatorPinning).disabled).toBe(true)
    expect(buttonByLabel(harness.container, t.annotatorConfirm).disabled).toBe(true)
    expect(buttonByLabel(harness.container, t.annotatorDownload).disabled).toBe(true)
    expect(buttonByLabel(harness.container, t.annotatorCancel).disabled).toBe(true)
    expect(buttonByLabel(harness.container, t.annotatorToolRect).disabled).toBe(true)
    expect(harness.onPinned).not.toHaveBeenCalled()
    expect(harness.onClose).not.toHaveBeenCalled()

    // A second press while the save is in flight must not call save again.
    await click(buttonByLabel(harness.container, t.annotatorPinning))
    await click(buttonByLabel(harness.container, t.annotatorConfirm))
    await flushAsync()
    expect(harness.save).toHaveBeenCalledTimes(1)
    expect(harness.onPinned).not.toHaveBeenCalled()
    expect(harness.onClose).not.toHaveBeenCalled()

    await act(async () => {
      resolveSave({ ok: true })
    })
    await flushAsync()
    expect(harness.save).toHaveBeenCalledTimes(1)
    expect(harness.copyImage).not.toHaveBeenCalled()
    expect(harness.onPinned).toHaveBeenCalledTimes(1)
    expect(harness.onClose).toHaveBeenCalledTimes(1)
  })

  it('stays open with the save error when pinning fails and allows a retry', async () => {
    const harness = await mount({ saveResult: { ok: false, error: 'Draft expired' } })
    await selectFullPage(harness)
    await click(buttonByLabel(harness.container, t.annotatorPin))
    await flushAsync()

    const alert = harness.container.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain(t.annotatorSaveFailed)
    expect(alert?.textContent).toContain('Draft expired')
    expect(harness.onPinned).not.toHaveBeenCalled()
    expect(harness.onClose).not.toHaveBeenCalled()
    expect(harness.copyImage).not.toHaveBeenCalled()
    expect(harness.cancel).not.toHaveBeenCalled()
    // Back to idle: Pin and editing are available for a retry.
    expect(buttonByLabel(harness.container, t.annotatorPin).disabled).toBe(false)
    expect(buttonByLabel(harness.container, t.annotatorToolRect).disabled).toBe(false)

    harness.save.mockImplementationOnce(async () => ({ ok: true }))
    await click(buttonByLabel(harness.container, t.annotatorPin))
    await flushAsync()
    expect(harness.save).toHaveBeenCalledTimes(2)
    expect(harness.copyImage).not.toHaveBeenCalled()
    expect(harness.onPinned).toHaveBeenCalledTimes(1)
    expect(harness.onClose).toHaveBeenCalledTimes(1)
    expect(harness.cancel).not.toHaveBeenCalled()
    const retryCall = harness.save.mock.calls[1] as [string, PickedScreenshotSave]
    expect(harness.onPinned).toHaveBeenCalledWith(retryCall[1].screenshot.dataUrl)
  })

  it('shows a save error and stays open when flattening for Pin fails', async () => {
    const harness = await mount()
    await selectFullPage(harness)
    toDataUrlMock.mockReturnValue('not-a-data-url')
    await click(buttonByLabel(harness.container, t.annotatorPin))
    await flushAsync()
    const alert = harness.container.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain(t.annotatorSaveFailed)
    expect(harness.save).not.toHaveBeenCalled()
    expect(harness.copyImage).not.toHaveBeenCalled()
    expect(harness.onPinned).not.toHaveBeenCalled()
    expect(harness.onClose).not.toHaveBeenCalled()
    expect(buttonByLabel(harness.container, t.annotatorPin).disabled).toBe(false)
  })
})

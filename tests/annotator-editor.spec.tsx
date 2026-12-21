// @vitest-environment jsdom
/**
 * Interaction tests for the screenshot annotator (standalone editor and in-page overlay).
 *
 * jsdom has no canvas rasterizer, so the 2D context and `toDataURL` are
 * stubbed with a recording object; the tests assert the real app wiring
 * instead: draft loading, crop framing, text labels (including IME and Escape),
 * shape drawing, undo/redo/delete keys, the notes panel, the save payload and
 * clear failure states.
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

const t = messagesFor('en')
const zh = messagesFor('zh-CN')

const IMAGE_WIDTH = 800
const IMAGE_HEIGHT = 600

const fakeLoadImage: ImageLoader = async (_dataUrl, expected) => ({
  source: {} as CanvasImageSource,
  width: expected.width,
  height: expected.height,
})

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

/** A base64 PNG data URL whose decoded payload is exactly `bytes` bytes. */
function dataUrlOfSize(mime: 'png' | 'jpeg', bytes: number): string {
  const total = 4 * Math.ceil(bytes / 3)
  const padding = (3 - (bytes % 3)) % 3
  const chars = total - padding
  return `data:image/${mime};base64,${'A'.repeat(chars)}${'='.repeat(padding)}`
}

const SAVED_PNG = dataUrlOfSize('png', 64)

function makeFakeContext(): CanvasRenderingContext2D {
  const context: Record<string, unknown> = {
    save: vi.fn(),
    restore: vi.fn(),
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    drawImage: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillText: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    quadraticCurveTo: vi.fn(),
    setLineDash: vi.fn(),
    measureText: vi.fn((text: string) => ({ width: Array.from(text).length * 10 })),
  }
  return context as unknown as CanvasRenderingContext2D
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
let confirmMock: ReturnType<typeof vi.fn>
let toDataUrlMock: ReturnType<typeof vi.fn>

beforeAll(() => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  const context = makeFakeContext()
  HTMLCanvasElement.prototype.getContext = vi.fn(
    () => context,
  ) as unknown as typeof HTMLCanvasElement.prototype.getContext
  toDataUrlMock = vi.fn((type?: string) =>
    type === 'image/jpeg' ? dataUrlOfSize('jpeg', 40) : SAVED_PNG,
  )
  HTMLCanvasElement.prototype.toDataURL =
    toDataUrlMock as unknown as typeof HTMLCanvasElement.prototype.toDataURL
  HTMLCanvasElement.prototype.getBoundingClientRect = () => makeRect(IMAGE_WIDTH, IMAGE_HEIGHT)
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
  vi.restoreAllMocks()
})

interface Harness {
  bridge: AnnotatorBridge
  getDraft: ReturnType<typeof vi.fn>
  save: ReturnType<typeof vi.fn>
  cancel: ReturnType<typeof vi.fn>
  copyImage: ReturnType<typeof vi.fn>
  onClose: ReturnType<typeof vi.fn>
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
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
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
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => {
    root.render(
      createElement(AnnotatorApp, {
        bridge,
        loadImage: fakeLoadImage,
        search: options.search ?? '?draftId=draft-1',
        onClose,
      }),
    )
  })
  await flush()
  return { bridge, getDraft, save, cancel, copyImage, onClose, container, root }
}

function buttonByText(container: HTMLElement, text: string): HTMLButtonElement {
  const button = [...container.querySelectorAll('button')].find(
    (candidate) => candidate.textContent?.trim() === text,
  )
  if (!button) throw new Error(`No button with text "${text}"`)
  return button
}

function buttonByLabel(container: HTMLElement, label: string): HTMLButtonElement {
  const button = [...container.querySelectorAll('button')].find(
    (candidate) => candidate.getAttribute('aria-label') === label,
  )
  if (!button) throw new Error(`No button labelled "${label}"`)
  return button
}

function canvasByLabel(container: HTMLElement, label: string): HTMLCanvasElement {
  const canvas = container.querySelector<HTMLCanvasElement>(`canvas[aria-label="${label}"]`)
  if (!canvas) throw new Error(`No canvas labelled "${label}"`)
  return canvas
}

async function click(element: HTMLElement): Promise<void> {
  await act(async () => {
    element.click()
  })
}

async function goToAnnotate(harness: Harness, label = t.annotatorCropApply): Promise<void> {
  await click(buttonByText(harness.container, label))
}

async function clickSave(harness: Harness): Promise<void> {
  await click(buttonByText(harness.container, t.annotatorSave))
  await flush()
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

function inlineTextEditor(container: HTMLElement): HTMLTextAreaElement | null {
  return container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Text"]')
}

function noteTextareas(container: HTMLElement): HTMLTextAreaElement[] {
  return [...container.querySelectorAll<HTMLTextAreaElement>('aside textarea')]
}

function lastSave(harness: Harness): PickedScreenshotSave {
  const call = harness.save.mock.calls[0] as [string, PickedScreenshotSave] | undefined
  if (!call) throw new Error('save was never called')
  expect(call[0]).toBe('draft-1')
  return call[1]
}

function dispatchWindowKey(init: KeyboardEventInit): void {
  window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init }))
}

describe('AnnotatorApp loading', () => {
  it('loads the draft from ?draftId= and shows the crop stage', async () => {
    const harness = await mount()
    expect(harness.getDraft).toHaveBeenCalledWith('draft-1')
    expect(harness.container.textContent).toContain(t.annotatorCropTitle)
    expect(harness.container.textContent).toContain(t.annotatorIntro)
    expect(harness.container.textContent).toContain(t.annotatorCropHint)
    expect(harness.container.textContent).toContain('Example page')
    expect(buttonByText(harness.container, t.annotatorCropApply).disabled).toBe(false)
    expect(canvasByLabel(harness.container, t.annotatorCropTitle)).toBeTruthy()
    expect(harness.container.querySelector('[role="alert"]')).toBeNull()
    expect(harness.container.textContent).toContain('800 × 600')
  })

  it('shows the worker error when the draft can no longer be loaded', async () => {
    const harness = await mount({ getDraftResult: { ok: false, error: 'Draft expired' } })
    const alert = harness.container.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain(t.annotatorLoadFailed)
    expect(alert?.textContent).toContain('Draft expired')
    await click(buttonByText(harness.container, t.annotatorCancel))
    await flush()
    // The worker still gets the cancel so it can drop the draft and close the tab.
    expect(harness.cancel).toHaveBeenCalledWith('draft-1')
    expect(harness.onClose).toHaveBeenCalledTimes(1)
  })

  it('fails clearly when the tab URL has no draftId', async () => {
    const harness = await mount({ search: '' })
    expect(harness.getDraft).not.toHaveBeenCalled()
    expect(harness.container.querySelector('[role="alert"]')?.textContent).toContain(
      t.annotatorLoadFailed,
    )
  })

  it('reports an unreachable worker without leaving the spinner up', async () => {
    const harness = await mount({ getDraftResult: 'reject' })
    const alert = harness.container.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain(t.annotatorLoadFailed)
    expect(alert?.textContent).toContain('worker unreachable')
  })

  it('uses the draft locale for its copy', async () => {
    const harness = await mount({ draft: makeDraft({ locale: 'zh' }) })
    expect(harness.container.textContent).toContain(zh.annotatorCropTitle)
    expect(harness.container.textContent).toContain(zh.annotatorCropApply)
    expect(harness.container.querySelector('[role="alert"]')).toBeNull()
    await goToAnnotate(harness, zh.annotatorCropApply)
    expect(buttonByText(harness.container, zh.annotatorSave)).toBeTruthy()
    expect(harness.container.textContent).toContain(zh.annotatorNotesTitle)
    expect(document.documentElement.lang).toBe('zh-CN')
  })
})

describe('crop stage', () => {
  it('frames a crop, rejects a tiny drag, resets to the full viewport and continues', async () => {
    const harness = await mount()
    const canvas = canvasByLabel(harness.container, t.annotatorCropTitle)
    await dragOn(canvas, { x: 100, y: 100 }, { x: 300, y: 250 })
    expect(harness.container.textContent).toContain('200 × 150')
    expect(buttonByText(harness.container, t.annotatorCropApply).disabled).toBe(false)

    await dragOn(canvas, { x: 50, y: 50 }, { x: 60, y: 60 })
    expect(harness.container.querySelector('[role="alert"]')?.textContent).toContain(
      t.annotatorCropTiny,
    )
    expect(buttonByText(harness.container, t.annotatorCropApply).disabled).toBe(true)

    await click(buttonByText(harness.container, t.annotatorUseFullViewport))
    expect(harness.container.querySelector('[role="alert"]')).toBeNull()
    expect(harness.container.textContent).toContain('800 × 600')
    expect(buttonByText(harness.container, t.annotatorCropApply).disabled).toBe(false)

    await goToAnnotate(harness)
    expect(harness.container.querySelector('[role="toolbar"]')).toBeTruthy()
    expect(buttonByText(harness.container, t.annotatorSave)).toBeTruthy()
    expect(harness.container.textContent).toContain(t.annotatorNotesTitle)
    expect(harness.container.textContent).not.toContain(t.annotatorCropTitle)
  })

  it('saves the cropped region and only the boxes intersecting it', async () => {
    const harness = await mount()
    const canvas = canvasByLabel(harness.container, t.annotatorCropTitle)
    await dragOn(canvas, { x: 100, y: 100 }, { x: 300, y: 250 })
    await goToAnnotate(harness)
    await clickSave(harness)
    const save = lastSave(harness)
    expect(save.screenshot.crop).toEqual({ x: 100, y: 100, width: 200, height: 150 })
    expect(save.screenshot.width).toBe(200)
    expect(save.screenshot.height).toBe(150)
    expect(save.screenshot.visibleLabels).toEqual([1])
  })

  it('asks before discarding a changed crop, and cancels without confirming the default', async () => {
    const defaultCrop = await mount()
    await click(buttonByText(defaultCrop.container, t.annotatorCancel))
    await flush()
    expect(confirmMock).not.toHaveBeenCalled()
    expect(defaultCrop.cancel).toHaveBeenCalledWith('draft-1')
    expect(defaultCrop.onClose).toHaveBeenCalledTimes(1)

    const changed = await mount()
    const canvas = canvasByLabel(changed.container, t.annotatorCropTitle)
    await dragOn(canvas, { x: 100, y: 100 }, { x: 300, y: 250 })
    confirmMock.mockReturnValueOnce(false)
    await click(buttonByText(changed.container, t.annotatorCancel))
    await flush()
    expect(confirmMock).toHaveBeenCalledWith(t.annotatorUnsavedConfirm)
    expect(changed.cancel).not.toHaveBeenCalled()
    expect(changed.onClose).not.toHaveBeenCalled()
    confirmMock.mockReturnValueOnce(true)
    await click(buttonByText(changed.container, t.annotatorCancel))
    await flush()
    expect(changed.cancel).toHaveBeenCalledWith('draft-1')
    expect(changed.onClose).toHaveBeenCalledTimes(1)
  })
})

describe('clipboard copy', () => {
  it('copies the current flattened image without closing the editor', async () => {
    const harness = await mount()
    await click(buttonByText(harness.container, t.annotatorCopyImage))
    await flush()

    expect(harness.copyImage).toHaveBeenCalledWith(SAVED_PNG)
    expect(harness.container.textContent).toContain(t.annotatorCopied)
    expect(harness.onClose).not.toHaveBeenCalled()
    expect(harness.save).not.toHaveBeenCalled()
  })

  it('explains the HTTPS requirement when image clipboard writing is unavailable', async () => {
    const original = Object.getOwnPropertyDescriptor(window, 'isSecureContext')
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: false })
    try {
      const harness = await mount()
      await click(buttonByText(harness.container, t.annotatorCopyImage))
      await flush()

      expect(harness.copyImage).not.toHaveBeenCalled()
      expect(harness.container.textContent).toContain(t.annotatorCopyInsecure)
      expect(harness.onClose).not.toHaveBeenCalled()
    } finally {
      if (original) Object.defineProperty(window, 'isSecureContext', original)
      else Reflect.deleteProperty(window, 'isSecureContext')
    }
  })

  it('reports a refused clipboard write without discarding edits', async () => {
    const harness = await mount({ copyResult: { ok: false, error: 'clipboard refused' } })
    await click(buttonByText(harness.container, t.annotatorCopyImage))
    await flush()

    expect(harness.copyImage).toHaveBeenCalledTimes(1)
    expect(harness.container.textContent).toContain(t.annotatorCopyFailed)
    expect(harness.onClose).not.toHaveBeenCalled()
  })
})

describe('annotation stage', () => {
  it('adds a free-text label, edits an element note and saves the screenshot', async () => {
    const harness = await mount()
    await goToAnnotate(harness)
    await click(buttonByLabel(harness.container, t.annotatorToolText))
    const canvas = canvasByLabel(harness.container, t.annotatorCanvasLabel)
    await act(async () => {
      firePointer(canvas, 'pointerdown', 50, 60)
    })
    const editor = inlineTextEditor(harness.container)
    expect(editor).toBeTruthy()
    expect(editor?.placeholder).toBe(t.annotatorTextInputPlaceholder)
    expect(harness.container.textContent).toContain(t.annotatorTextInputHint)

    await typeInto(editor!, '  Check this  ')
    await pressKey(editor!, 'Enter')
    expect(inlineTextEditor(harness.container)).toBeNull()
    expect(harness.container.textContent).not.toContain(t.annotatorTextInputHint)

    const notes = noteTextareas(harness.container)
    expect(notes).toHaveLength(3)
    expect(notes[0]?.value).toBe('')
    expect(notes[1]?.value).toBe('Existing note')
    await typeInto(notes[0]!, '  Updated note  ')

    await clickSave(harness)
    const save = lastSave(harness)
    expect(save.screenshot.dataUrl).toBe(SAVED_PNG)
    expect(save.screenshot.mimeType).toBe('image/png')
    expect(save.screenshot.width).toBe(800)
    expect(save.screenshot.height).toBe(600)
    expect(save.screenshot.viewport).toEqual({ width: 800, height: 600 })
    expect(save.screenshot.crop).toEqual({ x: 0, y: 0, width: 800, height: 600 })
    expect(save.screenshot.texts).toEqual(['Check this'])
    expect(save.screenshot.boxesShown).toBe(true)
    expect(save.screenshot.visibleLabels).toEqual([1, 2])
    expect(save.elements.map((element) => element.annotation)).toEqual([
      'Updated note',
      'Existing note',
      '',
    ])
    expect(save.elements[0]?.bounds).toEqual({ x: 100, y: 100, width: 200, height: 80 })
    expect(harness.container.textContent).toContain(t.annotatorSaved)
    expect(harness.container.querySelector('[role="status"]')?.textContent).toContain(
      t.annotatorSaved,
    )
  })

  it('edits an existing free-text label with double-click', async () => {
    const harness = await mount()
    await goToAnnotate(harness)
    const canvas = canvasByLabel(harness.container, t.annotatorCanvasLabel)
    await click(buttonByLabel(harness.container, t.annotatorToolText))
    await act(async () => {
      firePointer(canvas, 'pointerdown', 50, 60)
    })
    let editor = inlineTextEditor(harness.container)!
    await typeInto(editor, 'First')
    await pressKey(editor, 'Enter')
    expect(inlineTextEditor(harness.container)).toBeNull()

    await click(buttonByLabel(harness.container, t.annotatorToolSelect))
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
    editor = inlineTextEditor(harness.container)!
    expect(editor.value).toBe('First')
    await typeInto(editor, 'Second')
    await pressKey(editor, 'Enter')

    await clickSave(harness)
    expect(lastSave(harness).screenshot.texts).toEqual(['Second'])
  })

  it('prevents the canvas mousedown from stealing focus while the text tool is active', async () => {
    const harness = await mount()
    await goToAnnotate(harness)
    const canvas = canvasByLabel(harness.container, t.annotatorCanvasLabel)
    // Select tool: the canvas may take focus for keyboard nudging.
    const selectMouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    await act(async () => {
      canvas.dispatchEvent(selectMouseDown)
    })
    expect(selectMouseDown.defaultPrevented).toBe(false)

    // Text tool: the inline field is focused during pointerdown; letting
    // mousedown focus the canvas would blur and commit the empty field at once.
    await click(buttonByLabel(harness.container, t.annotatorToolText))
    const textMouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    await act(async () => {
      canvas.dispatchEvent(textMouseDown)
    })
    expect(textMouseDown.defaultPrevented).toBe(true)

    await act(async () => {
      firePointer(canvas, 'pointerdown', 120, 120)
    })
    expect(inlineTextEditor(harness.container)).toBeTruthy()
  })

  it('edits an element note as a callout on the image and clears it when emptied', async () => {
    const harness = await mount()
    await goToAnnotate(harness)
    const canvas = canvasByLabel(harness.container, t.annotatorCanvasLabel)
    // Element 2 (label 2) has bounds 400,200 200x150 and note "Existing note";
    // the callout sits below its box at x=400, y=150+200+8=358 (height 48).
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
    let editor = inlineTextEditor(harness.container)
    expect(editor?.value).toBe('Existing note')
    await pressKey(editor!, 'Escape')
    expect(inlineTextEditor(harness.container)).toBeNull()

    await click(buttonByLabel(harness.container, t.annotatorToolText))
    await act(async () => {
      firePointer(canvas, 'pointerdown', 450, 372)
    })
    editor = inlineTextEditor(harness.container)
    expect(editor?.value).toBe('Existing note')
    await typeInto(editor!, '  Edited callout  ')
    await pressKey(editor!, 'Enter')
    expect(inlineTextEditor(harness.container)).toBeNull()
    await clickSave(harness)
    let save = lastSave(harness)
    expect(save.elements[1]?.annotation).toBe('Edited callout')
    // Element notes stay on the element records, not in the free-text list.
    expect(save.screenshot.texts).toEqual([])

    // Reopen the callout (now wider) and clear it: the note is removed.
    const cleared = await mount()
    await goToAnnotate(cleared)
    const clearedCanvas = canvasByLabel(cleared.container, t.annotatorCanvasLabel)
    await click(buttonByLabel(cleared.container, t.annotatorToolText))
    await act(async () => {
      firePointer(clearedCanvas, 'pointerdown', 450, 372)
    })
    const clearedEditor = inlineTextEditor(cleared.container)!
    expect(clearedEditor.value).toBe('Existing note')
    await typeInto(clearedEditor, '   ')
    await pressKey(clearedEditor, 'Enter')
    await clickSave(cleared)
    save = lastSave(cleared)
    expect(save.elements[1]?.annotation).toBe('')
    expect(save.screenshot.texts).toEqual([])
  })

  it('keeps the text field open during IME composition and cancels with Escape', async () => {
    const harness = await mount()
    await goToAnnotate(harness)
    await click(buttonByLabel(harness.container, t.annotatorToolText))
    const canvas = canvasByLabel(harness.container, t.annotatorCanvasLabel)
    await act(async () => {
      firePointer(canvas, 'pointerdown', 100, 100)
    })
    const editor = inlineTextEditor(harness.container)!
    await typeInto(editor, '你好')
    await act(async () => {
      const composing = new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
      })
      Object.defineProperty(composing, 'isComposing', { value: true })
      editor.dispatchEvent(composing)
    })
    expect(inlineTextEditor(harness.container)).toBe(editor)

    await pressKey(editor, 'Escape')
    expect(inlineTextEditor(harness.container)).toBeNull()
    await clickSave(harness)
    expect(lastSave(harness).screenshot.texts).toEqual([])
  })

  it('discards an empty text label without creating an annotation', async () => {
    const harness = await mount()
    await goToAnnotate(harness)
    await click(buttonByLabel(harness.container, t.annotatorToolText))
    const canvas = canvasByLabel(harness.container, t.annotatorCanvasLabel)
    await act(async () => {
      firePointer(canvas, 'pointerdown', 50, 60)
    })
    const editor = inlineTextEditor(harness.container)!
    await typeInto(editor, '   ')
    await pressKey(editor, 'Enter')
    expect(inlineTextEditor(harness.container)).toBeNull()
    expect(buttonByLabel(harness.container, t.annotatorUndo).disabled).toBe(true)
  })

  it('draws an arrow, undoes/redoes, deletes with the keyboard and saves boxes hidden', async () => {
    const harness = await mount()
    await goToAnnotate(harness)
    const canvas = canvasByLabel(harness.container, t.annotatorCanvasLabel)
    const undo = buttonByLabel(harness.container, t.annotatorUndo)
    const redo = buttonByLabel(harness.container, t.annotatorRedo)
    const remove = buttonByLabel(harness.container, t.annotatorDelete)
    expect(undo.disabled).toBe(true)
    expect(redo.disabled).toBe(true)
    expect(remove.disabled).toBe(true)

    await click(buttonByLabel(harness.container, t.annotatorToolArrow))
    await dragOn(canvas, { x: 100, y: 100 }, { x: 300, y: 200 })
    expect(undo.disabled).toBe(false)
    expect(remove.disabled).toBe(false)

    await click(undo)
    expect(undo.disabled).toBe(true)
    expect(redo.disabled).toBe(false)
    expect(remove.disabled).toBe(true)

    await click(redo)
    expect(undo.disabled).toBe(false)
    expect(redo.disabled).toBe(true)

    await click(buttonByLabel(harness.container, t.annotatorToolSelect))
    await act(async () => {
      firePointer(canvas, 'pointerdown', 200, 150)
      firePointer(canvas, 'pointerup', 200, 150)
    })
    expect(remove.disabled).toBe(false)
    await act(async () => {
      dispatchWindowKey({ key: 'Delete' })
    })
    expect(remove.disabled).toBe(true)
    expect(undo.disabled).toBe(false)

    await act(async () => {
      dispatchWindowKey({ key: 'z', ctrlKey: true })
    })
    expect(redo.disabled).toBe(false)

    await click(buttonByLabel(harness.container, t.annotatorHideBoxes))
    expect(
      buttonByLabel(harness.container, t.annotatorShowBoxes).getAttribute('aria-pressed'),
    ).toBe('false')
    await clickSave(harness)
    const save = lastSave(harness)
    expect(save.screenshot.boxesShown).toBe(false)
    expect(save.screenshot.visibleLabels).toEqual([1, 2])
    expect(save.screenshot.texts).toEqual([])
  })

  it('shows the notes empty state when there are no marked elements', async () => {
    const harness = await mount({ draft: makeDraft({ elements: [] }) })
    await goToAnnotate(harness)
    expect(harness.container.textContent).toContain(t.annotatorNoNotes)
    expect(noteTextareas(harness.container)).toHaveLength(0)
  })

  it('shows a save error, keeps the edits and allows a retry', async () => {
    const harness = await mount({ saveResult: { ok: false, error: 'Image too large' } })
    await goToAnnotate(harness)
    const note = noteTextareas(harness.container)[0]!
    await typeInto(note, 'Keep me')
    await clickSave(harness)
    const alert = harness.container.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain(t.annotatorSaveFailed)
    expect(alert?.textContent).toContain('Image too large')
    expect(harness.container.textContent).not.toContain(t.annotatorSaved)
    expect(noteTextareas(harness.container)[0]?.value).toBe('Keep me')
    expect(harness.onClose).not.toHaveBeenCalled()
    expect(buttonByText(harness.container, t.annotatorSave).disabled).toBe(false)
    expect(harness.save).toHaveBeenCalledTimes(1)
  })

  it('keeps the edits and explains when the screenshot cannot be encoded', async () => {
    const harness = await mount()
    await goToAnnotate(harness)
    toDataUrlMock.mockReturnValue('not-a-data-url')
    await clickSave(harness)
    const alert = harness.container.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain(t.annotatorSaveFailed)
    expect(alert?.textContent).toContain('Could not encode the screenshot within the size limit.')
    expect(harness.save).not.toHaveBeenCalled()
    expect(harness.container.textContent).not.toContain(t.annotatorSaved)
    expect(buttonByText(harness.container, t.annotatorSave).disabled).toBe(false)
  })

  it('confirms before discarding annotated work and cancels the draft', async () => {
    const harness = await mount()
    await goToAnnotate(harness)
    confirmMock.mockReturnValueOnce(false)
    await click(buttonByText(harness.container, t.annotatorCancel))
    await flush()
    expect(confirmMock).toHaveBeenCalledWith(t.annotatorUnsavedConfirm)
    expect(harness.cancel).not.toHaveBeenCalled()
    expect(harness.onClose).not.toHaveBeenCalled()

    confirmMock.mockReturnValueOnce(true)
    await click(buttonByText(harness.container, t.annotatorCancel))
    await flush()
    expect(harness.cancel).toHaveBeenCalledWith('draft-1')
    expect(harness.onClose).toHaveBeenCalledTimes(1)
  })
})

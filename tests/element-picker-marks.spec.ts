// @vitest-environment jsdom
/**
 * Mark-mode interactions on the real injected picker: the command strip,
 * click/toggle semantics, anchored notes, marquee selection and the screenshot
 * request. These are the paths external MCP assistants ultimately read.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { startPicker, type PickerArgs } from '../src/inpage/element-picker'

const PAGE = `
  <div id="shop">
    <button id="buy" class="cta">Buy</button>
    <div id="blank"></div>
  </div>
`

let sent: Record<string, unknown>[] = []
let captureReply: { ok?: boolean; error?: string } | undefined
let captureReject = false
let contextFailure: string | undefined
let contextReply:
  { ok?: boolean; batch?: { batchId?: string; url?: string; elements?: unknown[] } } | undefined

beforeAll(() => {
  ;(globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: {
      sendMessage: (message: Record<string, unknown>) => {
        sent.push(message)
        if (message.type === 'picker:capture') {
          return captureReject
            ? Promise.reject(new Error('Extension context invalidated'))
            : Promise.resolve(captureReply)
        }
        if (message.type === 'picker:getContext') return Promise.resolve(contextReply)
        if (message.type === 'picker:context' && contextFailure) {
          return Promise.resolve({ ok: false, error: contextFailure })
        }
        return Promise.resolve({ ok: true })
      },
    },
  }
  if (typeof requestAnimationFrame !== 'function') {
    ;(
      globalThis as unknown as { requestAnimationFrame: (cb: () => void) => number }
    ).requestAnimationFrame = (cb) => setTimeout(cb, 0) as unknown as number
  }
})

async function mount(args: Partial<PickerArgs> = {}): Promise<void> {
  await startPicker({ pickerId: 'm1', mode: 'copy', ...args })
}
const shadow = () => document.getElementById('bc-element-picker')?.shadowRoot
const buttonByAct = (act: string) =>
  shadow()?.querySelector(`[data-pick-act="${act}"]`) as HTMLButtonElement
const selectedBoxes = () => shadow()?.querySelectorAll('[data-role="selected-highlight"]') ?? []
const marks = () => shadow()?.querySelectorAll('[data-note-label]') ?? []

function pointer(el: EventTarget, type: 'pointerdown' | 'mousedown', x = 5, y = 5): void {
  const event = new PointerEvent(type, {
    bubbles: true,
    composed: true,
    cancelable: true,
    clientX: x,
    clientY: y,
  })
  el.dispatchEvent(event)
}
function mouse(
  el: EventTarget,
  type: 'mousedown' | 'mousemove' | 'mouseup' | 'click',
  x = 5,
  y = 5,
  modifiers = {},
): void {
  el.dispatchEvent(
    new MouseEvent(type, {
      bubbles: true,
      composed: true,
      cancelable: true,
      clientX: x,
      clientY: y,
      ...modifiers,
    }),
  )
}
function clickGesture(el: Element, modifiers = {}): void {
  pointer(el, 'pointerdown')
  mouse(el, 'click', 5, 5, modifiers)
}
/** jsdom has no layout; give one element the box the marquee should contain. */
function setRect(el: Element, left: number, top: number, width: number, height: number): void {
  el.getBoundingClientRect = () =>
    ({
      x: left,
      y: top,
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
      toJSON: () => ({}),
    }) as DOMRect
}
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 10))
const batches = () =>
  sent
    .filter((message) => message.type === 'picker:context')
    .map(
      (message) =>
        message.batch as {
          elements: { selector: string; annotation?: string; label?: number }[]
        },
    )

beforeEach(() => {
  document.body.innerHTML = PAGE
  sent = []
  captureReply = undefined
  captureReject = false
  contextFailure = undefined
  contextReply = undefined
})

afterEach(() => {
  const host = document.getElementById('bc-element-picker')
  if (host) {
    ;(host.shadowRoot?.querySelector('textarea') as HTMLTextAreaElement | null)?.blur()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  }
  host?.remove()
  document.getElementById('bc-element-picker-toast')?.remove()
  document.body.innerHTML = ''
})

describe('element picker: mark mode, notes and marquee', () => {
  it('shows the command strip and enters mark mode from Mark; clicking replaces selection', async () => {
    await mount()
    buttonByAct('mark').click()
    const buy = document.getElementById('buy')!
    clickGesture(buy)
    await flush()

    expect(batches()).toHaveLength(1)
    expect(batches()[0]?.elements[0]?.selector).toBe('#buy')
    expect(selectedBoxes()).toHaveLength(1)

    // A second ordinary click is another mark, not a close.
    clickGesture(document.getElementById('shop')!)
    await flush()
    expect(document.getElementById('bc-element-picker')).not.toBeNull()
    expect(batches()).toHaveLength(2)
    expect(batches()[1]?.elements[0]?.selector).toBe('#shop')
  })

  it('opens the Mark mode explicitly and has a persistent command strip', async () => {
    await mount()
    expect(buttonByAct('mark')).toBeDefined()
    expect(buttonByAct('screenshot')).toBeDefined()
    expect(buttonByAct('clear')).toBeDefined()
    expect(buttonByAct('mark')?.getAttribute('aria-pressed')).toBe('false')

    buttonByAct('mark').click()
    expect(buttonByAct('mark')?.getAttribute('aria-pressed')).toBe('true')
    buttonByAct('clear').click()
    expect(selectedBoxes()).toHaveLength(0)
  })

  it('clears marks and tells the worker to drop the stored context', async () => {
    await mount()
    buttonByAct('mark').click()
    clickGesture(document.getElementById('buy')!)
    await flush()
    expect(selectedBoxes()).toHaveLength(1)

    buttonByAct('clear').click()
    await flush()

    expect(selectedBoxes()).toHaveLength(0)
    expect(batches()).toHaveLength(1)
    expect(sent.at(-1)).toMatchObject({ type: 'picker:clear' })
    expect(document.getElementById('bc-element-picker')).not.toBeNull()
  })

  it('adds, edits and saves a note beside the element and reports it in the batch', async () => {
    await mount()
    buttonByAct('mark').click()
    const buy = document.getElementById('buy')!
    setRect(buy, 20, 20, 80, 30)
    clickGesture(buy)
    await flush()
    const markButton = marks()[0] as HTMLButtonElement
    expect(markButton).toBeDefined()
    markButton.click()

    const textarea = shadow()?.querySelector('textarea') as HTMLTextAreaElement
    expect(textarea).toBeDefined()
    textarea.value = 'Change the label to 购买'
    textarea.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, composed: true }),
    )
    await flush()

    expect(batches().at(-1)?.elements[0]?.annotation).toBe('Change the label to 购买')
    expect(document.getElementById('bc-element-picker')).not.toBeNull()
    expect(shadow()?.querySelector('textarea')).toBeNull()
    expect((marks()[0] as HTMLButtonElement).textContent).toContain('Change the label')
  })

  it('keeps the picker open when Escape cancels a note edit', async () => {
    await mount()
    buttonByAct('mark').click()
    clickGesture(document.getElementById('buy')!)
    await flush()
    ;(marks()[0] as HTMLButtonElement).click()
    const textarea = shadow()?.querySelector('textarea') as HTMLTextAreaElement
    textarea.value = 'draft'
    textarea.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }),
    )
    await flush()

    expect(document.getElementById('bc-element-picker')).not.toBeNull()
    expect(shadow()?.querySelector('textarea')).toBeNull()
    expect(batches().at(-1)?.elements[0]?.annotation).toBe('')
  })

  it('resumes saved marks and opens the clicked note editor', async () => {
    contextReply = {
      ok: true,
      batch: {
        batchId: 'batch-saved',
        url: location.href,
        elements: [
          {
            selector: '#buy',
            label: 1,
            markId: 'mark-saved',
            annotation: 'Old note',
          },
        ],
      },
    }
    await mount({ resume: true, selectOnly: true, focusNote: 1 })
    await flush()

    expect(document.getElementById('bc-element-picker')).not.toBeNull()
    expect(selectedBoxes()).toHaveLength(1)
    expect(marks()).toHaveLength(1)
    expect(marks()[0]?.textContent).toContain('Old note')
    const textarea = shadow()?.querySelector('textarea') as HTMLTextAreaElement
    expect(textarea).toBeDefined()
    expect(textarea.value).toBe('Old note')

    textarea.value = 'New note'
    textarea.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, composed: true }),
    )
    await flush()

    expect(batches().at(-1)).toMatchObject({
      batchId: 'batch-saved',
      elements: [{ selector: '#buy', label: 1, markId: 'mark-saved', annotation: 'New note' }],
    })
    expect(document.getElementById('bc-element-picker')).not.toBeNull()
  })

  it('does not turn a page-background click into a mark', async () => {
    await mount()
    buttonByAct('mark').click()
    const buy = document.getElementById('buy')!
    setRect(buy, 20, 20, 60, 30)
    clickGesture(buy)
    await flush()
    expect(batches()).toHaveLength(1)

    mouse(document.body, 'mousemove')
    clickGesture(document.body)
    await flush()

    expect(batches()).toHaveLength(1)
    expect(batches()[0]?.elements.map((entry) => entry.selector)).toEqual(['#buy'])
    expect(selectedBoxes()).toHaveLength(1)
  })

  it('marquee selects the meaningful fully-enclosed target and does not copy', async () => {
    await mount()
    const shop = document.getElementById('shop')!
    const buy = document.getElementById('buy')!
    setRect(shop, 0, 0, 300, 300)
    setRect(buy, 20, 20, 60, 30)

    pointer(shop, 'pointerdown', 10, 10)
    mouse(shop, 'mousedown', 10, 10)
    mouse(document, 'mousemove', 120, 120)
    mouse(document, 'mouseup', 120, 120)
    mouse(shop, 'click', 120, 120)
    await flush()

    const batch = batches().at(-1)
    expect(batch?.elements.map((entry) => entry.selector)).toEqual(['#buy'])
    expect(batch?.elements[0]?.label).toBe(1)
    expect(document.getElementById('bc-element-picker')).not.toBeNull()
    expect(selectedBoxes()).toHaveLength(1)
  })

  it('sends a screenshot request after saving marks and closes only on success', async () => {
    await mount()
    buttonByAct('mark').click()
    setRect(document.getElementById('buy')!, 20, 20, 60, 30)
    clickGesture(document.getElementById('buy')!)
    await flush()
    captureReply = { ok: true }

    buttonByAct('screenshot').click()
    await new Promise((resolve) => setTimeout(resolve, 120))

    const capture = sent.find((message) => message.type === 'picker:capture')
    expect(capture).toMatchObject({
      type: 'picker:capture',
      viewport: { width: window.innerWidth, height: window.innerHeight },
    })
    expect(typeof capture?.batchId).toBe('string')
    expect(document.getElementById('bc-element-picker')).toBeNull()
  })

  it('shows the worker error plus the refresh hint when marks cannot be saved before a screenshot', async () => {
    await mount()
    buttonByAct('mark').click()
    clickGesture(document.getElementById('buy')!)
    await flush()
    contextFailure = 'Could not store the marked selection.'

    buttonByAct('screenshot').click()
    await new Promise((resolve) => setTimeout(resolve, 120))

    expect(document.getElementById('bc-element-picker')).not.toBeNull()
    const text = document.getElementById('bc-element-picker-toast')?.shadowRoot?.textContent ?? ''
    expect(text).toContain('Could not store the marked selection.')
    expect(text).toContain('refresh the page')
    expect(sent.some((message) => message.type === 'picker:capture')).toBe(false)
  })

  it('asks for a page refresh when the worker cannot be reached for a screenshot', async () => {
    await mount()
    buttonByAct('mark').click()
    clickGesture(document.getElementById('buy')!)
    await flush()
    captureReject = true

    buttonByAct('screenshot').click()
    await new Promise((resolve) => setTimeout(resolve, 120))

    expect(document.getElementById('bc-element-picker')).not.toBeNull()
    const toast = document.getElementById('bc-element-picker-toast')
    const text = toast?.shadowRoot?.textContent ?? ''
    expect(text).toContain('Screenshot failed')
    expect(text).toContain('refresh the page')
  })

  it('keeps the picker and marks when the screenshot request fails', async () => {
    await mount()
    buttonByAct('mark').click()
    setRect(document.getElementById('buy')!, 20, 20, 60, 30)
    clickGesture(document.getElementById('buy')!)
    await flush()
    captureReply = { ok: false, error: 'tab no longer active' }

    buttonByAct('screenshot').click()
    await new Promise((resolve) => setTimeout(resolve, 120))

    expect(document.getElementById('bc-element-picker')).not.toBeNull()
    const toast = document.getElementById('bc-element-picker-toast')
    expect(toast?.shadowRoot?.textContent).toContain('Screenshot failed')
    expect(selectedBoxes()).toHaveLength(1)
  })
})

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
const commandStrip = () => shadow()?.querySelector('[data-role="command-strip"]') as HTMLElement
const markModeHint = () => shadow()?.querySelector('[data-role="mark-mode-hint"]') as HTMLElement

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
function dispatchKey(key: 'Enter' | 'Escape'): void {
  window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, composed: true }))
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
  it('shows the command strip in copy mode, then hides it behind the Esc hint in mark mode', async () => {
    await mount()
    expect(commandStrip().style.display).toBe('flex')
    expect(markModeHint().style.display).toBe('none')

    buttonByAct('mark').click()
    expect(commandStrip().style.display).toBe('none')
    expect(markModeHint().style.display).toBe('block')
    expect(markModeHint().textContent).toContain('select multiple')
    expect(markModeHint().textContent).toContain('Press Esc to clear and exit')
  })

  it('opens selectOnly directly in mark mode with the hint and no command strip', async () => {
    await mount({ selectOnly: true })
    expect(commandStrip().style.display).toBe('none')
    expect(markModeHint().style.display).toBe('block')
    expect(markModeHint().textContent).toContain('Press Esc to clear and exit')
  })

  it('localizes the mark-mode hint in Chinese', async () => {
    await mount({ selectOnly: true, locale: 'zh' })
    expect(markModeHint().style.display).toBe('block')
    expect(markModeHint().textContent).toContain('点击元素可多选')
    expect(markModeHint().textContent).toContain('按 Esc 清空并退出')
  })

  it('adds elements on plain clicks in mark mode without Ctrl and toggles a clicked mark off', async () => {
    await mount()
    buttonByAct('mark').click()
    const buy = document.getElementById('buy')!
    const shop = document.getElementById('shop')!

    clickGesture(buy)
    await flush()
    expect(
      batches()
        .at(-1)
        ?.elements.map((entry) => entry.selector),
    ).toEqual(['#buy'])
    expect(selectedBoxes()).toHaveLength(1)

    // No modifier: the next click appends instead of replacing.
    clickGesture(shop)
    await flush()
    expect(
      batches()
        .at(-1)
        ?.elements.map((entry) => entry.selector),
    ).toEqual(['#buy', '#shop'])
    expect(selectedBoxes()).toHaveLength(2)
    expect(document.getElementById('bc-element-picker')).not.toBeNull()

    // Clicking a marked element again removes it.
    clickGesture(buy)
    await flush()
    expect(
      batches()
        .at(-1)
        ?.elements.map((entry) => entry.selector),
    ).toEqual(['#shop'])
    expect(selectedBoxes()).toHaveLength(1)
  })

  it('clears live marks and notes on Escape and exits mark mode', async () => {
    await mount()
    buttonByAct('mark').click()
    const buy = document.getElementById('buy')!
    clickGesture(buy)
    await flush()
    ;(marks()[0] as HTMLButtonElement).click()
    const textarea = shadow()?.querySelector('textarea') as HTMLTextAreaElement
    textarea.value = 'Clear this note too'
    textarea.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, composed: true }),
    )
    await flush()
    expect(batches().at(-1)?.elements[0]?.annotation).toBe('Clear this note too')

    dispatchKey('Escape')

    expect(document.getElementById('bc-element-picker')).toBeNull()
    expect(sent.at(-1)).toMatchObject({ type: 'picker:clear' })
  })

  it('removing the last mark clears the stored context', async () => {
    await mount()
    buttonByAct('mark').click()
    const buy = document.getElementById('buy')!
    clickGesture(buy)
    await flush()
    expect(selectedBoxes()).toHaveLength(1)

    clickGesture(buy)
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

  it('does not turn a legacy copy-mode pick into preloaded marks', async () => {
    contextReply = {
      ok: true,
      batch: {
        batchId: 'legacy-7',
        url: location.href,
        elements: [{ selector: '#buy', label: 1, markId: 'mark-copy', annotation: '' }],
      },
    }
    await mount({ resume: true, selectOnly: true })
    await flush()

    expect(marks()).toHaveLength(0)
    expect(selectedBoxes()).toHaveLength(0)
    expect(markModeHint().style.display).toBe('block')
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

  it('appends marquee targets to the existing marks without Shift', async () => {
    await mount()
    buttonByAct('mark').click()
    const shop = document.getElementById('shop')!
    const buy = document.getElementById('buy')!
    setRect(shop, 0, 0, 300, 300)
    setRect(buy, 20, 20, 60, 30)

    clickGesture(shop)
    await flush()
    expect(
      batches()
        .at(-1)
        ?.elements.map((entry) => entry.selector),
    ).toEqual(['#shop'])

    pointer(shop, 'pointerdown', 10, 10)
    mouse(shop, 'mousedown', 10, 10)
    mouse(document, 'mousemove', 120, 120)
    mouse(document, 'mouseup', 120, 120)
    mouse(shop, 'click', 120, 120)
    await flush()

    expect(
      batches()
        .at(-1)
        ?.elements.map((entry) => entry.selector),
    ).toEqual(['#shop', '#buy'])
    expect(selectedBoxes()).toHaveLength(2)
    expect(document.getElementById('bc-element-picker')).not.toBeNull()
  })

  it('sends a blank-context screenshot request from the copy-mode strip and closes only on success', async () => {
    await mount()
    captureReply = { ok: true }

    buttonByAct('screenshot').click()
    await new Promise((resolve) => setTimeout(resolve, 120))

    const capture = sent.find((message) => message.type === 'picker:capture')
    expect(capture).toMatchObject({
      type: 'picker:capture',
      viewport: { width: window.innerWidth, height: window.innerHeight },
    })
    expect(capture).not.toHaveProperty('batchId')
    expect(document.getElementById('bc-element-picker')).toBeNull()
  })

  it('asks for a page refresh when the worker cannot be reached for a screenshot', async () => {
    await mount()
    captureReject = true

    buttonByAct('screenshot').click()
    await new Promise((resolve) => setTimeout(resolve, 120))

    expect(document.getElementById('bc-element-picker')).not.toBeNull()
    const toast = document.getElementById('bc-element-picker-toast')
    const text = toast?.shadowRoot?.textContent ?? ''
    expect(text).toContain('Screenshot failed')
    expect(text).toContain('refresh the page')
  })

  it('keeps the picker open when the copy-mode screenshot request fails', async () => {
    await mount()
    captureReply = { ok: false, error: 'tab no longer active' }

    buttonByAct('screenshot').click()
    await new Promise((resolve) => setTimeout(resolve, 120))

    expect(document.getElementById('bc-element-picker')).not.toBeNull()
    const toast = document.getElementById('bc-element-picker-toast')
    expect(toast?.shadowRoot?.textContent).toContain('Screenshot failed')
    expect(toast?.shadowRoot?.textContent).toContain('tab no longer active')
  })
})

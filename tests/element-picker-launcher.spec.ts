/**
 * The element-picker crosshair as an independent floating control, plus the
 * page-level chrome it drives: the hover Screenshot shortcut, direct capture
 * hiding/restoring the page UI, and the Pin preview handed over by the
 * screenshot overlay. Direct clicks follow the `selectOnly` setting again.
 *
 * Three behaviours are load-bearing here and none of them was true before:
 * a press never moves the page's focus (blur-closed dropdowns must survive),
 * the button drags on its own even when the minimized icon is absent, and it
 * never renders inside that icon's window.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { JSDOM } from 'jsdom'

const HOST_ID = 'bc-element-picker-launcher'
const FLOATING_HOST_ID = 'browser-copilot-floating-host'
const HOVER_HOST_ID = 'bc-picker-hover-actions'
const PINNED_HOST_ID = 'bc-picker-pinned-layer'
const TOAST_HOST_ID = 'bc-picker-capture-toast'
const OVERLAY_HOST_ID = 'bc-annotator-overlay'
const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0ioAAAAASUVORK5CYII='

interface OverlayOptionsLike {
  onPinned?: (imageDataUrl: string) => void
  onClose?: () => void
}

const overlayMock = vi.hoisted(() => {
  let lastOptions: OverlayOptionsLike | null = null
  const open = vi.fn((_draftId: string, _uiCss: string, options: OverlayOptionsLike = {}): void => {
    lastOptions = options
    const host = document.createElement('div')
    host.id = 'bc-annotator-overlay'
    document.documentElement.appendChild(host)
  })
  const close = vi.fn((): void => {
    lastOptions = null
    for (const stale of document.querySelectorAll<HTMLElement>('#bc-annotator-overlay')) {
      const htmlOverflow = stale.dataset.previousHtmlOverflow
      const bodyOverflow = stale.dataset.previousBodyOverflow
      stale.remove()
      if (htmlOverflow !== undefined) document.documentElement.style.overflow = htmlOverflow
      if (bodyOverflow !== undefined && document.body) document.body.style.overflow = bodyOverflow
    }
  })
  return {
    open,
    close,
    options: (): OverlayOptionsLike | null => lastOptions,
    reset: (): void => {
      lastOptions = null
    },
  }
})
const startPickerMock = vi.hoisted(() => vi.fn(async (_args: unknown): Promise<void> => {}))

vi.mock('../src/annotator/overlay', () => ({
  openAnnotatorOverlay: overlayMock.open,
  closeAnnotatorOverlay: overlayMock.close,
}))
vi.mock('../src/inpage/element-picker', () => ({ startPicker: startPickerMock }))

let dom: JSDOM
let sendMessage: ReturnType<typeof vi.fn>
let messageListener:
  | ((message: unknown, sender: unknown, sendResponse: (response?: unknown) => void) => void)
  | undefined
let statusSelectOnly = false

function bootDom(): void {
  dom = new JSDOM('<!doctype html><html><body><input id="q" /></body></html>', {
    url: 'https://example.test/',
    pretendToBeVisual: true,
  })
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.self = dom.window
  g.top = dom.window
  g.document = dom.window.document
  g.location = dom.window.location
  g.MutationObserver = dom.window.MutationObserver
  g.Element = dom.window.Element
  g.HTMLElement = dom.window.HTMLElement
  g.Node = dom.window.Node
  g.CustomEvent = dom.window.CustomEvent
  g.requestAnimationFrame = (callback: FrameRequestCallback): number =>
    dom.window.setTimeout(() => callback(Date.now()), 0) as unknown as number
  g.cancelAnimationFrame = (handle: number): void => dom.window.clearTimeout(handle)
}

function pointer(
  type: string,
  init: { clientX: number; clientY: number; pointerId?: number },
): Event {
  const event = new dom.window.Event(type, { bubbles: true, cancelable: true, composed: true })
  Object.assign(event, {
    pointerId: init.pointerId ?? 1,
    isPrimary: true,
    button: 0,
    clientX: init.clientX,
    clientY: init.clientY,
  })
  return event
}

function hoverCrosshair(): void {
  crosshairButton().dispatchEvent(new dom.window.Event('pointerenter'))
}

function leaveCrosshair(): void {
  crosshairButton().dispatchEvent(new dom.window.Event('pointerleave'))
}

function crosshairButton(): HTMLButtonElement {
  const host = document.getElementById(HOST_ID)
  if (!host?.shadowRoot) throw new Error('crosshair host missing')
  const button = host.shadowRoot.querySelector('button')
  if (!button) throw new Error('crosshair button missing')
  return button
}

function crosshairHost(): HTMLElement | null {
  return document.getElementById(HOST_ID)
}

function hoverHost(): HTMLElement | null {
  return document.getElementById(HOVER_HOST_ID)
}

function hoverMenu(): HTMLElement | null {
  return hoverHost()?.shadowRoot?.querySelector<HTMLElement>('[data-role="hover-menu"]') ?? null
}

function hoverButton(act: 'screenshot'): HTMLButtonElement {
  const button = hoverHost()?.shadowRoot?.querySelector<HTMLButtonElement>(
    `[data-hover-act="${act}"]`,
  )
  if (!button) throw new Error(`hover ${act} button missing`)
  return button
}

function pinnedHost(): HTMLElement | null {
  return document.getElementById(PINNED_HOST_ID)
}

function openOverlayMessage(): void {
  messageListener?.({ type: 'annotator.open', draftId: 'draft-1' }, {}, () => {})
}

async function tick(ms = 0): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

beforeEach(async () => {
  bootDom()
  vi.resetModules()
  overlayMock.reset()
  overlayMock.open.mockClear()
  overlayMock.close.mockClear()
  startPickerMock.mockClear()
  messageListener = undefined
  statusSelectOnly = false
  sendMessage = vi.fn(async (message: { type: string }) => {
    if (message.type === 'elementPicker.status') {
      return {
        enabled: true,
        locale: 'en',
        format: 'html',
        selectOnly: statusSelectOnly,
        position: { x: 92, y: 88 },
      }
    }
    return { ok: true }
  })
  ;(globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: {
      id: 'test-extension',
      sendMessage,
      onMessage: {
        addListener: vi.fn(
          (
            listener: (
              message: unknown,
              sender: unknown,
              sendResponse: (response?: unknown) => void,
            ) => void,
          ) => {
            messageListener = listener
          },
        ),
      },
    },
  }
  await import('../src/inpage/element-picker-launcher')
  await vi.waitFor(() => expect(document.getElementById(HOST_ID)).toBeTruthy(), {
    timeout: 5000,
  })
}, 30_000)

describe('element-picker launcher', () => {
  it('mounts as a fixed control on the document, not inside the floating icon', async () => {
    const floating = document.createElement('div')
    floating.id = FLOATING_HOST_ID
    document.documentElement.appendChild(floating)
    await vi.waitFor(() =>
      expect(document.getElementById(HOST_ID)?.parentElement).toBe(document.documentElement),
    )
    expect(floating.contains(document.getElementById(HOST_ID))).toBe(false)
  })

  it('is not reachable with Tab and keeps the page focus on press', async () => {
    const input = document.getElementById('q') as HTMLInputElement
    input.focus()
    let blurs = 0
    input.addEventListener('blur', () => {
      blurs += 1
    })
    const button = crosshairButton()
    expect(button.tabIndex).toBe(-1)

    // AC-2: a popover that closes on the press itself must not see it either.
    let pagePresses = 0
    window.addEventListener('pointerdown', () => {
      pagePresses += 1
    })
    button.dispatchEvent(pointer('pointerdown', { clientX: 100, clientY: 100 }))
    // A picker already open would short-circuit the click; keep this press a
    // click by dispatching up, and block the picker with a probe marker.
    const marker = document.createElement('div')
    marker.id = 'element-picker'
    document.body.appendChild(marker)
    button.dispatchEvent(pointer('pointerup', { clientX: 100, clientY: 100 }))

    expect(blurs).toBe(0)
    expect(pagePresses).toBe(0)
    expect(document.activeElement).toBe(input)
  })

  it('drags independently and persists its own position', async () => {
    const button = crosshairButton()
    button.dispatchEvent(pointer('pointerdown', { clientX: 100, clientY: 100 }))
    button.dispatchEvent(pointer('pointermove', { clientX: 220, clientY: 180 }))
    button.dispatchEvent(pointer('pointerup', { clientX: 220, clientY: 180 }))

    await vi.waitFor(() => {
      expect(sendMessage.mock.calls.some((call) => call[0]?.type === 'elementPicker.move')).toBe(
        true,
      )
    })
    const host = document.getElementById(HOST_ID) as HTMLElement
    expect(host.style.left).not.toBe('')
    expect(host.style.position).toBe('fixed')
  })

  it('retires stale picker, pinned layer, hover menu and overlay hosts when a fresh instance takes over', async () => {
    const stalePicker = document.createElement('div')
    stalePicker.id = 'bc-element-picker'
    const pickerShadow = stalePicker.attachShadow({ mode: 'open' })
    pickerShadow.innerHTML = '<button data-pick-act="close"></button>'
    let closed = 0
    pickerShadow.querySelector('button')!.addEventListener('click', () => {
      closed += 1
      stalePicker.remove()
    })
    document.documentElement.appendChild(stalePicker)
    for (const id of [
      'bc-picker-pinned-layer',
      'bc-picker-hover-actions',
      'bc-picker-capture-toast',
    ]) {
      const stale = document.createElement('div')
      stale.id = id
      document.documentElement.appendChild(stale)
    }
    const staleOverlay = document.createElement('div')
    staleOverlay.id = 'bc-annotator-overlay'
    staleOverlay.dataset.previousHtmlOverflow = ''
    staleOverlay.dataset.previousBodyOverflow = ''
    document.documentElement.appendChild(staleOverlay)
    document.documentElement.style.overflow = 'hidden'
    document.body.style.overflow = 'hidden'

    vi.resetModules()
    await import('../src/inpage/element-picker-launcher')
    await vi.waitFor(() => expect(closed).toBe(1))
    await vi.waitFor(() => expect(document.getElementById('bc-element-picker')).toBeNull())
    expect(document.getElementById('bc-picker-pinned-layer')).toBeNull()
    expect(document.getElementById('bc-picker-hover-actions')).toBeNull()
    expect(document.getElementById('bc-picker-capture-toast')).toBeNull()
    expect(document.getElementById('bc-annotator-overlay')).toBeNull()
    expect(document.documentElement.style.overflow).toBe('')
    expect(document.body.style.overflow).toBe('')
  })

  it('retires an instance whose extension context died instead of fighting the fresh one', async () => {
    // A reloaded extension injects a fresh launcher while the old world keeps
    // its MutationObserver running with `chrome.runtime.id` gone. Left alive,
    // the two drop and remount each other's host forever (the page hangs).
    const staleHost = document.getElementById(HOST_ID) as HTMLElement
    const runtime = (globalThis as unknown as { chrome: { runtime: { id?: string } } }).chrome
      .runtime
    runtime.id = undefined
    // A fresh world starts and removes the old host, which wakes the old
    // observer. It must retire instead of remounting its own host.
    document.documentElement.appendChild(document.createElement('div'))
    await tick(20)
    expect(staleHost.isConnected).toBe(false)
    expect(document.getElementById(HOST_ID)).toBeNull()

    // Bringing the context back must NOT resurrect the retired instance.
    runtime.id = 'test-extension'
    document.documentElement.appendChild(document.createElement('div'))
    await tick(20)
    expect(document.getElementById(HOST_ID)).toBeNull()
  })

  it('opens the copy picker with the selectOnly setting from the worker status', async () => {
    statusSelectOnly = true
    vi.resetModules()
    await import('../src/inpage/element-picker-launcher')
    await vi.waitFor(() => expect(document.getElementById(HOST_ID)).toBeTruthy())
    const input = document.getElementById('q') as HTMLInputElement
    input.focus()
    const button = crosshairButton()
    button.dispatchEvent(pointer('pointerdown', { clientX: 100, clientY: 100 }))
    button.dispatchEvent(pointer('pointerup', { clientX: 100, clientY: 100 }))

    await vi.waitFor(() => expect(startPickerMock).toHaveBeenCalledTimes(1))
    expect(startPickerMock.mock.calls[0]?.[0]).toMatchObject({
      pickerId: 'element-picker',
      mode: 'copy',
      selectOnly: true,
    })
  })

  it('updates selectOnly and the crosshair label from elementPicker.set', async () => {
    expect(crosshairButton().title).toBe('Pick a page element and copy it')
    messageListener?.(
      { type: 'elementPicker.set', enabled: true, locale: 'en', format: 'html', selectOnly: true },
      {},
      () => {},
    )
    await vi.waitFor(() => expect(crosshairButton().title).toBe('Select a page element'))
    const input = document.getElementById('q') as HTMLInputElement
    input.focus()
    const button = crosshairButton()
    button.dispatchEvent(pointer('pointerdown', { clientX: 100, clientY: 100 }))
    button.dispatchEvent(pointer('pointerup', { clientX: 100, clientY: 100 }))
    await vi.waitFor(() => expect(startPickerMock).toHaveBeenCalledTimes(1))
    expect(startPickerMock.mock.calls[0]?.[0]).toMatchObject({ selectOnly: true })
  })

  it('reveals a hover menu with only the Screenshot button and keeps it open while moving into it', async () => {
    hoverCrosshair()
    expect(hoverHost()?.style.display).toBe('block')
    const menu = hoverMenu()
    expect(menu).not.toBeNull()
    expect(menu?.getAttribute('role')).toBe('group')
    expect(menu?.getAttribute('aria-label')).toBe('Screenshot')
    expect(menu?.querySelectorAll('button')).toHaveLength(1)
    expect(menu?.querySelector('[data-hover-act="mark"]')).toBeNull()
    expect(hoverButton('screenshot').textContent).toContain('Screenshot')
    expect(hoverButton('screenshot').getAttribute('aria-label')).toBe('Screenshot')

    // Leaving the crosshair starts the grace timer; entering the menu cancels it.
    leaveCrosshair()
    menu!.dispatchEvent(new dom.window.Event('pointerenter'))
    await tick(230)
    expect(hoverHost()?.style.display).toBe('block')

    menu!.dispatchEvent(new dom.window.Event('pointerleave'))
    await tick(240)
    expect(hoverHost()?.style.display).toBe('none')

    // A window resize hides it immediately.
    hoverCrosshair()
    expect(hoverHost()?.style.display).toBe('block')
    window.dispatchEvent(new dom.window.Event('resize'))
    expect(hoverHost()?.style.display).toBe('none')
  })

  it('hides the hover menu when the crosshair is dragged and does not open the picker', async () => {
    hoverCrosshair()
    expect(hoverHost()?.style.display).toBe('block')
    const button = crosshairButton()
    button.dispatchEvent(pointer('pointerdown', { clientX: 100, clientY: 100 }))
    expect(hoverHost()?.style.display).toBe('none')
    button.dispatchEvent(pointer('pointermove', { clientX: 220, clientY: 180 }))
    button.dispatchEvent(pointer('pointerup', { clientX: 220, clientY: 180 }))
    expect(startPickerMock).not.toHaveBeenCalled()
  })

  it('hides page chrome for a direct Screenshot, sends no mark context, and restores after Pin/close', async () => {
    let resolveCapture: ((response: { ok: boolean }) => void) | undefined
    sendMessage.mockImplementation((message: { type: string }) => {
      if (message.type === 'picker:capture') {
        return new Promise((resolve) => {
          resolveCapture = resolve
        })
      }
      return Promise.resolve({ ok: true })
    })

    hoverCrosshair()
    expect(hoverHost()?.style.display).toBe('block')
    hoverButton('screenshot').click()

    await vi.waitFor(() => expect(resolveCapture).toBeTypeOf('function'))
    expect(sendMessage).toHaveBeenCalledWith({
      type: 'picker:capture',
      viewport: { width: window.innerWidth, height: window.innerHeight },
    })
    expect(crosshairHost()?.style.display).toBe('none')
    expect(hoverHost()?.style.display).toBe('none')
    expect(document.getElementById(OVERLAY_HOST_ID)).toBeNull()

    // The worker opens the overlay through `annotator.open` before replying.
    openOverlayMessage()
    resolveCapture?.({ ok: true })
    await vi.waitFor(() => expect(document.getElementById(OVERLAY_HOST_ID)).toBeTruthy())
    expect(crosshairHost()?.style.display).toBe('none')

    const options = overlayMock.options()
    expect(options).not.toBeNull()
    options?.onPinned?.(PNG)
    // Pinned while the editor is still open: the preview must stay hidden.
    expect(pinnedHost()?.style.display).toBe('none')

    document.getElementById(OVERLAY_HOST_ID)?.remove()
    options?.onClose?.()

    expect(crosshairHost()?.style.display).toBe('block')
    expect(pinnedHost()?.style.display).toBe('block')
    const card = pinnedHost()?.shadowRoot?.querySelector<HTMLElement>('[data-role="pinned-card"]')
    expect(card?.getAttribute('aria-label')).toBe('Pinned screenshot')
    expect(card?.querySelector('img')?.getAttribute('src')).toBe(PNG)
  })

  it('hides the crosshair and hover menu while the enlarged pinned preview is open and restores them', () => {
    openOverlayMessage()
    const options = overlayMock.options()
    options?.onPinned?.(PNG)
    document.getElementById(OVERLAY_HOST_ID)?.remove()
    options?.onClose?.()

    const pinned = pinnedHost()
    const expand = pinned?.shadowRoot?.querySelector<HTMLButtonElement>(
      '[data-role="pinned-expand"]',
    )
    const viewer = pinned?.shadowRoot?.querySelector<HTMLElement>('[data-role="pinned-viewer"]')
    expect(expand).toBeTruthy()
    expect(viewer).toBeTruthy()

    hoverCrosshair()
    expect(hoverHost()?.style.display).toBe('block')
    expand!.click()
    expect(viewer?.style.display).toBe('flex')
    expect(crosshairHost()?.style.display).toBe('none')
    expect(hoverHost()?.style.display).toBe('none')

    window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(viewer?.style.display).toBe('none')
    expect(crosshairHost()?.style.display).toBe('block')

    // A backdrop click closes it and restores the crosshair just the same.
    expand!.click()
    expect(crosshairHost()?.style.display).toBe('none')
    viewer!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
    expect(viewer?.style.display).toBe('none')
    expect(crosshairHost()?.style.display).toBe('block')
  })

  it('restores controls and shows the localized error toast when direct capture fails', async () => {
    // Establish a pinned card first so the failure path must restore it too.
    openOverlayMessage()
    const firstOptions = overlayMock.options()
    firstOptions?.onPinned?.(PNG)
    document.getElementById(OVERLAY_HOST_ID)?.remove()
    firstOptions?.onClose?.()
    expect(pinnedHost()?.style.display).toBe('block')

    sendMessage.mockImplementation((message: { type: string }) => {
      if (message.type === 'picker:capture') {
        return Promise.resolve({ ok: false, error: 'The tab is no longer active.' })
      }
      return Promise.resolve({ ok: true })
    })

    hoverCrosshair()
    hoverButton('screenshot').click()

    await vi.waitFor(() => expect(document.getElementById(TOAST_HOST_ID)).toBeTruthy())
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'picker:capture' }))
    const toast = document.getElementById(TOAST_HOST_ID)
    const alert = toast?.shadowRoot?.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain('Could not capture the page')
    expect(alert?.textContent).toContain('The tab is no longer active.')
    expect(crosshairHost()?.style.display).toBe('block')
    expect(pinnedHost()?.style.display).toBe('block')
  })

  it('shows the fallback capture toast when the capture message rejects', async () => {
    sendMessage.mockImplementation((message: { type: string }) => {
      if (message.type === 'picker:capture')
        return Promise.reject(new Error('Extension context invalidated'))
      return Promise.resolve({ ok: true })
    })

    hoverCrosshair()
    hoverButton('screenshot').click()

    await vi.waitFor(() => expect(document.getElementById(TOAST_HOST_ID)).toBeTruthy())
    const alert = document
      .getElementById(TOAST_HOST_ID)
      ?.shadowRoot?.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain('Could not capture the page')
    expect(alert?.textContent).not.toContain('Extension context invalidated')
    expect(crosshairHost()?.style.display).toBe('block')
  })
})

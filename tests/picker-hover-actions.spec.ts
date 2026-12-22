// @vitest-environment jsdom
/**
 * The crosshair hover menu: labels, placement, show/hide hand-off and the
 * Screenshot action, plus the direct-capture error toast.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createPickerHoverActions,
  PICKER_CAPTURE_TOAST_HOST_ID,
  PICKER_HOVER_ACTIONS_HOST_ID,
  type PickerHoverActions,
} from '../src/inpage/picker-hover-actions'

let layer: PickerHoverActions | null = null

function create(overrides: { locale?: 'en' | 'zh'; onScreenshot?: () => void } = {}) {
  layer = createPickerHoverActions({
    uiCss: '',
    getLocale: () => overrides.locale ?? 'en',
    onScreenshot: overrides.onScreenshot ?? vi.fn(),
  })
  return layer
}

function host(): HTMLElement | null {
  return document.getElementById(PICKER_HOVER_ACTIONS_HOST_ID)
}

function menu(): HTMLElement {
  const element = host()?.shadowRoot?.querySelector<HTMLElement>('[data-role="hover-menu"]')
  if (!element) throw new Error('hover menu missing')
  return element
}

function button(act: 'screenshot'): HTMLButtonElement {
  const element = host()?.shadowRoot?.querySelector<HTMLButtonElement>(`[data-hover-act="${act}"]`)
  if (!element) throw new Error(`hover ${act} button missing`)
  return element
}

function toastHost(): HTMLElement | null {
  return document.getElementById(PICKER_CAPTURE_TOAST_HOST_ID)
}

const anchor = { left: 500, top: 400, width: 40, height: 40 }
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

afterEach(() => {
  layer?.destroy()
  layer = null
  document.getElementById(PICKER_HOVER_ACTIONS_HOST_ID)?.remove()
  document.getElementById(PICKER_CAPTURE_TOAST_HOST_ID)?.remove()
})

describe('picker hover actions', () => {
  it('shows only the Screenshot button with localized accessible labels', () => {
    create()
    layer!.show(anchor)

    expect(host()?.style.display).toBe('block')
    expect(layer!.isVisible()).toBe(true)
    expect(menu().getAttribute('role')).toBe('group')
    expect(menu().getAttribute('aria-label')).toBe('Screenshot')
    expect(menu().querySelectorAll('button')).toHaveLength(1)
    expect(menu().querySelector('[data-hover-act="mark"]')).toBeNull()
    expect(button('screenshot').textContent).toContain('Screenshot')
    expect(button('screenshot').getAttribute('aria-label')).toBe('Screenshot')
    // Touch-sized target and semantic token classes rather than inline styling.
    expect(button('screenshot').className).toContain('h-11')
    expect(menu().className).toContain('bg-panel/95')
    expect(menu().className).toContain('text-ink')
    // Above the pinned card, never under the page.
    expect(menu().className).toContain('z-[2147483647]')
  })

  it('uses the Chinese labels when the picker locale is zh', () => {
    create({ locale: 'zh' })
    layer!.show(anchor)

    expect(menu().getAttribute('aria-label')).toBe('截图')
    expect(button('screenshot').textContent).toContain('截图')
    expect(button('screenshot').getAttribute('aria-label')).toBe('截图')
  })

  it('places the menu above the crosshair, flips below when there is no room, and clamps to the viewport', () => {
    create()

    layer!.show({ left: 500, top: 400, width: 40, height: 40 })
    // 108px fallback menu, 52px fallback height, 8px gap.
    expect(menu().style.left).toBe('466px')
    expect(menu().style.top).toBe('340px')

    layer!.show({ left: 500, top: 10, width: 40, height: 40 })
    expect(menu().style.top).toBe('58px')

    layer!.show({ left: 1000, top: 400, width: 40, height: 40 })
    expect(menu().style.left).toBe(`${window.innerWidth - 108 - 8}px`)
  })

  it('stays open while the pointer moves into the menu and hides after leaving it', async () => {
    create()
    layer!.show(anchor)

    layer!.hideSoon()
    await wait(210)
    expect(layer!.isVisible()).toBe(false)
    expect(host()?.style.display).toBe('none')

    layer!.show(anchor)
    layer!.hideSoon()
    menu().dispatchEvent(new Event('pointerenter'))
    await wait(230)
    expect(layer!.isVisible()).toBe(true)

    menu().dispatchEvent(new Event('pointerleave'))
    await wait(230)
    expect(layer!.isVisible()).toBe(false)
    expect(host()?.style.display).toBe('none')
  })

  it('closes on Escape and when the screenshot button is clicked', () => {
    const onScreenshot = vi.fn()
    create({ onScreenshot })

    layer!.show(anchor)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(layer!.isVisible()).toBe(false)

    layer!.show(anchor)
    button('screenshot').click()
    expect(onScreenshot).toHaveBeenCalledTimes(1)
    expect(layer!.isVisible()).toBe(false)
  })

  it('reports a capture failure with a localized alert, keeping the worker detail', () => {
    create()
    layer!.showCaptureError('The tab is no longer active.')

    const alert = toastHost()?.shadowRoot?.querySelector('[role="alert"]')
    expect(alert).not.toBeNull()
    expect(alert?.textContent).toContain('Could not capture the page')
    expect(alert?.textContent).toContain('The tab is no longer active.')

    layer!.showCaptureError('Another failure.')
    expect(document.querySelectorAll(`#${PICKER_CAPTURE_TOAST_HOST_ID}`)).toHaveLength(1)
    expect(toastHost()?.shadowRoot?.querySelector('[role="alert"]')?.textContent).toContain(
      'Another failure.',
    )
  })

  it('localizes the capture failure toast', () => {
    create({ locale: 'zh' })
    layer!.showCaptureError()

    const text = toastHost()?.shadowRoot?.querySelector('[role="alert"]')?.textContent ?? ''
    expect(text).toContain('截图失败')
  })

  it('cleans up its hosts on destroy', () => {
    create()
    layer!.show(anchor)
    layer!.showCaptureError('detail')
    expect(host()).not.toBeNull()
    expect(toastHost()).not.toBeNull()

    layer!.destroy()
    layer = null
    expect(host()).toBeNull()
    expect(toastHost()).toBeNull()
  })
})

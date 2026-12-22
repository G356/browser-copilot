// @vitest-environment jsdom
/**
 * The page-level pinned screenshot card: single card replacement, default and
 * dragged placement, close-to-remove, click-to-enlarge and hide/show while the
 * picker/overlay/capture owns the page.
 */
import { afterEach, describe, expect, it } from 'vitest'
import {
  createPickerPinnedLayer,
  PICKER_PINNED_LAYER_HOST_ID,
  type PickerPinnedLayer,
} from '../src/inpage/picker-pinned-layer'

const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0ioAAAAASUVORK5CYII='
const JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA=='

let layer: PickerPinnedLayer | null = null

function create(
  locale: 'en' | 'zh' = 'en',
  onEnlargedChange?: (open: boolean) => void,
): PickerPinnedLayer {
  layer = createPickerPinnedLayer({ uiCss: '', getLocale: () => locale, onEnlargedChange })
  return layer
}

function host(): HTMLElement | null {
  return document.getElementById(PICKER_PINNED_LAYER_HOST_ID)
}

function card(): HTMLElement {
  const element = host()?.shadowRoot?.querySelector<HTMLElement>('[data-role="pinned-card"]')
  if (!element) throw new Error('pinned card missing')
  return element
}

function viewer(): HTMLElement {
  const element = host()?.shadowRoot?.querySelector<HTMLElement>('[data-role="pinned-viewer"]')
  if (!element) throw new Error('pinned viewer missing')
  return element
}

function expandButton(): HTMLButtonElement {
  const element = host()?.shadowRoot?.querySelector<HTMLButtonElement>(
    '[data-role="pinned-expand"]',
  )
  if (!element) throw new Error('pinned expand button missing')
  return element
}

function closeButton(): HTMLButtonElement {
  const element = host()?.shadowRoot?.querySelector<HTMLButtonElement>('[data-role="pinned-close"]')
  if (!element) throw new Error('pinned close button missing')
  return element
}

function viewerClose(): HTMLButtonElement {
  const element = host()?.shadowRoot?.querySelector<HTMLButtonElement>(
    '[data-role="pinned-viewer-close"]',
  )
  if (!element) throw new Error('pinned viewer close button missing')
  return element
}

function pointer(type: string, clientX: number, clientY: number): Event {
  const event = new Event(type, { bubbles: true, cancelable: true, composed: true })
  Object.assign(event, { pointerId: 1, isPrimary: true, button: 0, clientX, clientY })
  return event
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

afterEach(() => {
  layer?.destroy()
  layer = null
  document.getElementById(PICKER_PINNED_LAYER_HOST_ID)?.remove()
})

describe('picker pinned layer', () => {
  it('shows a labelled card in the top-right with the pinned image', () => {
    create()
    layer!.pin(PNG)
    layer!.show()

    expect(host()?.style.display).toBe('block')
    expect(layer!.isVisible()).toBe(true)
    expect(layer!.hasPin()).toBe(true)
    expect(card().style.display).toBe('block')
    expect(card().getAttribute('role')).toBe('group')
    expect(card().getAttribute('aria-label')).toBe('Pinned screenshot')
    expect(expandButton().getAttribute('aria-label')).toBe('Enlarge pinned screenshot')
    expect(closeButton().getAttribute('aria-label')).toBe('Close pinned screenshot')
    expect(card().querySelector('img')?.getAttribute('src')).toBe(PNG)
    // Default position: right margin, top margin (280x220 fallback card).
    expect(card().style.left).toBe(`${window.innerWidth - 280 - 16}px`)
    expect(card().style.top).toBe('16px')
    expect(viewer().style.display).toBe('none')
  })

  it('shows the pinned image at its natural size without any shrink cap', () => {
    create()
    layer!.pin(PNG)
    layer!.show()

    const image = card().querySelector('img')
    expect(image).not.toBeNull()
    const className = image!.className
    // No thumbnail box and no viewport cap: the image keeps its natural size.
    expect(className).not.toContain('max-h-[')
    expect(className).not.toContain('max-w-[')
    expect(className).not.toContain('max-h-[220px]')
    expect(className).not.toContain('max-w-[280px]')
    expect(className).toContain('h-auto')
    expect(className).toContain('w-auto')
    expect(className).toContain('max-h-none')
    expect(className).toContain('max-w-none')
    expect(className).toContain('shrink-0')
    expect(className).toContain('object-contain')
    // The card wraps the natural-size image instead of squeezing it.
    expect(card().className).toContain('w-max')
    expect(card().className).toContain('max-w-none')
    expect(expandButton().className).toContain('shrink-0')
  })

  it('replaces the image on a new pin and keeps a single card', () => {
    create()
    layer!.pin(PNG)
    layer!.show()
    layer!.pin(JPEG)

    expect(document.querySelectorAll(`#${PICKER_PINNED_LAYER_HOST_ID}`)).toHaveLength(1)
    expect(card().querySelectorAll('img')).toHaveLength(1)
    expect(card().querySelector('img')?.getAttribute('src')).toBe(JPEG)
    expect(layer!.hasPin()).toBe(true)
  })

  it('removes only the preview when closed and does not resurrect it on show', () => {
    create()
    layer!.pin(PNG)
    layer!.show()

    closeButton().click()

    expect(layer!.hasPin()).toBe(false)
    expect(layer!.isVisible()).toBe(false)
    expect(host()?.style.display).toBe('none')
    expect(card().style.display).toBe('none')

    layer!.show()
    expect(host()?.style.display).toBe('none')
    expect(layer!.isVisible()).toBe(false)
  })

  it('opens a centred enlarged view on click and closes it from backdrop, button or Escape', () => {
    create()
    layer!.pin(PNG)
    layer!.show()

    expandButton().click()
    expect(viewer().style.display).toBe('flex')
    expect(card().style.display).toBe('none')
    expect(viewer().getAttribute('role')).toBe('dialog')
    expect(viewer().getAttribute('aria-modal')).toBe('true')
    expect(viewer().querySelector('img')?.getAttribute('src')).toBe(PNG)
    const viewerClass = viewer().querySelector('img')?.className ?? ''
    expect(viewerClass).toContain('h-auto')
    expect(viewerClass).toContain('w-auto')
    expect(viewerClass).toContain('max-w-none')
    expect(viewerClass).toContain('shrink-0')
    expect(viewerClass).toContain('object-contain')
    expect(viewerClass).not.toContain('max-h-[')
    expect(viewerClass).not.toContain('max-w-[')
    expect(viewerClose().getAttribute('aria-label')).toBe('Close screenshot preview')

    // Clicking the image itself is not a backdrop click.
    viewer()
      .querySelector('img')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(viewer().style.display).toBe('flex')

    viewer().dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(viewer().style.display).toBe('none')
    expect(card().style.display).toBe('block')

    expandButton().click()
    viewerClose().click()
    expect(viewer().style.display).toBe('none')

    expandButton().click()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(viewer().style.display).toBe('none')
    expect(card().style.display).toBe('block')

    expandButton().click()
    layer!.closeEnlarged()
    expect(viewer().style.display).toBe('none')
  })

  it('drags within the viewport without enlarging, then enlarges on a real click', async () => {
    create()
    layer!.pin(PNG)
    layer!.show()
    const defaultLeft = window.innerWidth - 280 - 16

    expandButton().dispatchEvent(pointer('pointerdown', 750, 40))
    window.dispatchEvent(pointer('pointermove', 650, 140))
    expect(card().style.left).toBe(`${defaultLeft - 100}px`)
    expect(card().style.top).toBe('116px')
    window.dispatchEvent(pointer('pointerup', 650, 140))

    // The click that ends a drag must not open the preview.
    expandButton().click()
    expect(viewer().style.display).toBe('none')
    await tick()
    expandButton().click()
    expect(viewer().style.display).toBe('flex')
    viewerClose().click()

    // Dragging past every edge clamps the card inside the viewport.
    expandButton().dispatchEvent(pointer('pointerdown', 650, 140))
    window.dispatchEvent(pointer('pointermove', -10000, -10000))
    window.dispatchEvent(pointer('pointerup', -10000, -10000))
    expect(card().style.left).toBe('16px')
    expect(card().style.top).toBe('16px')

    expandButton().dispatchEvent(pointer('pointerdown', 30, 30))
    window.dispatchEvent(pointer('pointermove', 99999, 99999))
    window.dispatchEvent(pointer('pointerup', 99999, 99999))
    expect(card().style.left).toBe(`${window.innerWidth - 280 - 16}px`)
    expect(card().style.top).toBe(`${window.innerHeight - 220 - 16}px`)
  })

  it('hides for the picker/overlay/capture and restores the card but not the enlarged view', () => {
    create()
    layer!.pin(PNG)
    layer!.show()
    expandButton().click()
    expect(viewer().style.display).toBe('flex')

    layer!.hide()
    expect(host()?.style.display).toBe('none')
    expect(layer!.isVisible()).toBe(false)
    expect(layer!.hasPin()).toBe(true)

    layer!.show()
    expect(host()?.style.display).toBe('block')
    expect(card().style.display).toBe('block')
    expect(viewer().style.display).toBe('none')
    expect(layer!.isVisible()).toBe(true)
  })

  it('stacks the card above the marks layer and the enlarged view above the card', () => {
    create()
    layer!.pin(PNG)
    layer!.show()

    const zOf = (element: HTMLElement): number => {
      const match = /z-\[(\d+)\]/.exec(element.className)
      return match ? Number(match[1]) : 0
    }
    const root = host()?.shadowRoot?.querySelector<HTMLElement>('[data-role="pinned-root"]')
    expect(root).not.toBeNull()
    // Marks layer is 2147483645; the card root is 2147483646.
    expect(zOf(root!)).toBeGreaterThan(2147483645)
    // The viewer is at the top of the CSS z range (2147483647), above the card.
    expect(zOf(viewer())).toBe(2147483647)
    expect(zOf(viewer())).toBeGreaterThan(zOf(root!))
  })

  it('reports the enlarged viewer opening and closing so the launcher can hide its crosshair', () => {
    const changes: boolean[] = []
    create('en', (open) => changes.push(open))
    layer!.pin(PNG)
    layer!.show()

    expandButton().click()
    expect(changes).toEqual([true])
    // Re-opening while already open is a no-op.
    expandButton().click()
    expect(changes).toEqual([true])

    viewerClose().click()
    expect(changes).toEqual([true, false])

    expandButton().click()
    viewer().dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(changes).toEqual([true, false, true, false])

    expandButton().click()
    layer!.hide()
    expect(changes).toEqual([true, false, true, false, true, false])

    // A new pin while enlarged closes the viewer first.
    layer!.show()
    expandButton().click()
    layer!.pin(JPEG)
    expect(changes).toEqual([true, false, true, false, true, false, true, false])
    expect(viewer().style.display).toBe('none')
  })

  it('localizes the labels and ignores a non-image payload', () => {
    create('zh')
    layer!.pin('not-an-image')
    layer!.show()
    expect(layer!.hasPin()).toBe(false)
    expect(host()).toBeNull()

    layer!.pin(PNG)
    layer!.show()
    expect(card().getAttribute('aria-label')).toBe('已固定的截图')
    expect(expandButton().getAttribute('aria-label')).toBe('放大固定截图')
    expect(closeButton().getAttribute('aria-label')).toBe('关闭固定截图')
    expandButton().click()
    expect(viewerClose().getAttribute('aria-label')).toBe('关闭截图预览')
  })
})

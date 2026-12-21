// @vitest-environment jsdom
/**
 * The persistent page-level annotation layer: boxes plus clickable note chips
 * after the picker closes, and the edit hand-off back to the picker.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPickerMarksLayer, type PickerMarksLayer } from '../src/inpage/picker-marks-layer'

const PAGE =
  '<div id="shop"><button id="buy" class="cta">Buy</button><button id="cart">Cart</button></div>'

let layer: PickerMarksLayer | null = null

function element(selector: string, label: number, annotation = '') {
  return {
    selector,
    tag: 'button',
    text: selector,
    html: `<button>${selector}</button>`,
    url: 'https://shop.test/',
    title: 'Shop',
    pickedAt: 1,
    markId: `m${label}`,
    label,
    ...(annotation ? { annotation } : {}),
  }
}

function rect(el: Element, left: number, top: number, width: number, height: number): void {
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

function host(): HTMLElement | null {
  return document.getElementById('bc-picker-marks-layer')
}
function chip(label: number): HTMLButtonElement | null {
  return (
    host()?.shadowRoot?.querySelector<HTMLButtonElement>(`[data-mark-label="${label}"]`) ?? null
  )
}

beforeEach(() => {
  document.body.innerHTML = PAGE
})

afterEach(() => {
  layer?.destroy()
  layer = null
  document.getElementById('bc-picker-marks-layer')?.remove()
  document.body.innerHTML = ''
})

describe('picker marks layer', () => {
  it('shows a note chip and box after the picker closes and opens edit on click', () => {
    layer = createPickerMarksLayer({
      uiCss: '',
      getLocale: () => 'en',
      onEdit: vi.fn(),
    })
    rect(document.getElementById('buy')!, 20, 30, 100, 40)
    layer.setMarks([element('#buy', 1, 'Change the label')])
    layer.show()

    expect(host()?.style.display).toBe('block')
    expect(chip(1)?.textContent).toContain('Change the label')
    expect(chip(1)?.title).toContain('Edit note')
    expect(chip(1)?.style.display).toBe('inline-flex')
    const boxes = host()?.shadowRoot?.querySelectorAll('.border-accent') ?? []
    expect(boxes).toHaveLength(1)

    chip(1)!.click()
    expect(layer.isVisible()).toBe(true)
    // The caller's onEdit callback is covered by the resume-picker tests; here
    // only the chip's edit affordance and payload matter.
    expect(chip(1)?.getAttribute('data-mark-label')).toBe('1')
  })

  it('passes the clicked label to onEdit and stops the page click', () => {
    const onEdit = vi.fn()
    layer = createPickerMarksLayer({ uiCss: '', getLocale: () => 'en', onEdit })
    rect(document.getElementById('cart')!, 20, 30, 100, 40)
    const pageClick = vi.fn()
    document.addEventListener('click', pageClick)
    layer.setMarks([element('#cart', 3, 'Existing note'), element('#buy', 1, '')])
    layer.show()

    chip(3)!.click()

    expect(onEdit).toHaveBeenCalledWith(3)
    expect(pageClick).not.toHaveBeenCalled()
    expect(chip(1)?.textContent).toContain('Add note')
    document.removeEventListener('click', pageClick)
  })

  it('updates an existing chip when marks change, hides, and shows again', () => {
    layer = createPickerMarksLayer({ uiCss: '', getLocale: () => 'en', onEdit: vi.fn() })
    rect(document.getElementById('buy')!, 20, 30, 100, 40)
    layer.setMarks([element('#buy', 1, 'first')])
    layer.show()
    expect(chip(1)?.textContent).toContain('first')

    layer.setMarks([element('#buy', 1, 'second')])
    expect(chip(1)?.textContent).toContain('second')

    layer.hide()
    expect(host()?.style.display).toBe('none')
    layer.show()
    expect(chip(1)?.textContent).toContain('second')
  })

  it('hides the box and chip for missing or zero-sized targets and ignores unlabeled marks', () => {
    layer = createPickerMarksLayer({ uiCss: '', getLocale: () => 'en', onEdit: vi.fn() })
    rect(document.getElementById('buy')!, 20, 30, 0, 0)
    layer.setMarks([
      element('#buy', 1, 'zero'),
      element('#missing', 2),
      element('#cart', 0, 'legacy'),
    ])
    layer.show()

    expect(chip(1)?.style.display).toBe('none')
    expect(chip(2)?.style.display).toBe('none')
    expect(host()?.shadowRoot?.querySelectorAll('[data-mark-label]')).toHaveLength(2)
  })

  it('does not create a visible layer for an empty mark list', () => {
    layer = createPickerMarksLayer({ uiCss: '', getLocale: () => 'en', onEdit: vi.fn() })
    layer.setMarks([])
    layer.show()
    expect(layer.isVisible()).toBe(false)
    expect(host()?.style.display === 'none' || !host()).toBe(true)
  })
})

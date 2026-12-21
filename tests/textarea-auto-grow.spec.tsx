// @vitest-environment jsdom
/**
 * A long prompt edited in a growing block-form textarea must not send the
 * edit form back to its top on every keystroke.
 *
 * Field.TextArea measures its content by temporarily collapsing to
 * `height: auto`. In a real browser that one layout shrinks the form and
 * clamps the form's scrolled offset to the top; the re-grow does not restore
 * it. jsdom does no layout, so these tests install the clamp explicitly on a
 * scrolled ancestor and assert the textarea puts every offset back.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { TextArea } from '../src/workflow-editor/blocks/shared/Field'

beforeAll(() => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
})

const mountedRoots: Root[] = []

afterEach(() => {
  act(() => {
    for (const root of mountedRoots.splice(0)) root.unmount()
  })
  document.body.innerHTML = ''
})

/** A scroll container whose offset is readable and writable from the test. */
function scrollable(initialTop: number): {
  element: HTMLDivElement
  read: () => number
  write: (value: number) => void
} {
  const element = document.createElement('div')
  let top = initialTop
  Object.defineProperty(element, 'scrollTop', {
    configurable: true,
    get: () => top,
    set: (value: number) => {
      top = value
    },
  })
  return {
    element,
    read: () => top,
    write: (value: number) => {
      top = value
    },
  }
}

function mountTextArea(
  initialValue: string,
  scrollers: HTMLDivElement[],
): {
  field: HTMLTextAreaElement
  type: (next: string) => void
} {
  let host = document.body
  for (const scroller of scrollers) {
    host.appendChild(scroller)
    host = scroller
  }
  const container = document.createElement('div')
  host.appendChild(container)

  function Harness() {
    const [value, setValue] = useState(initialValue)
    return createElement(TextArea, { value, onChange: setValue, rows: 2, noSlash: true })
  }

  const root = createRoot(container)
  mountedRoots.push(root)
  act(() => {
    root.render(createElement(Harness))
  })
  const field = container.querySelector('textarea') as HTMLTextAreaElement

  return {
    field,
    type: (next: string) => {
      act(() => {
        // React tracks its own value setter on the node, so write through the
        // prototype setter the way a real keystroke does.
        const setValue = Object.getOwnPropertyDescriptor(
          HTMLTextAreaElement.prototype,
          'value',
        )?.set
        setValue?.call(field, next)
        field.setSelectionRange(next.length, next.length)
        field.dispatchEvent(new Event('input', { bubbles: true }))
      })
    },
  }
}

/**
 * Make the field report a collapsed height while it is at `height: auto` and
 * clamp every scrolled ancestor + the field itself, emulating the layout
 * clamp that caused the reported jump. A settled field reports its full
 * content height.
 */
function emulateCollapsedLayout(
  field: HTMLTextAreaElement,
  scrollers: Array<{ read: () => number; write: (value: number) => void }>,
  fieldScroll: { read: () => number; write: (value: number) => void },
  collapsedHeight: number,
): void {
  Object.defineProperty(field, 'scrollHeight', {
    configurable: true,
    get: () => {
      if (field.style.height === 'auto') {
        for (const scroller of scrollers) scroller.write(0)
        fieldScroll.write(0)
        return collapsedHeight
      }
      return 1200
    },
  })
}

describe('auto-growing TextArea keeps scroll positions while typing', () => {
  it('restores the form scroll and the field own scroll after a long prompt edit', () => {
    const form = scrollable(1406)
    const { field, type } = mountTextArea('line 1\nline 2', [form.element])
    let ownTop = 40
    const fieldScroll = {
      read: () => ownTop,
      write: (value: number) => {
        ownTop = value
      },
    }
    Object.defineProperty(field, 'scrollTop', {
      configurable: true,
      get: () => ownTop,
      set: (value: number) => {
        ownTop = value
      },
    })
    emulateCollapsedLayout(field, [form], fieldScroll, 72)

    type('line 1\nline 2\nline 3')

    expect(field.value).toBe('line 1\nline 2\nline 3')
    expect(field.style.height).toBe('72px')
    expect(form.read()).toBe(1406)
    expect(ownTop).toBe(40)
  })

  it('restores every scrolled ancestor, not only the nearest one', () => {
    const outer = scrollable(80)
    const inner = scrollable(1406)
    const { field, type } = mountTextArea('line 1', [outer.element, inner.element])
    let ownTop = 0
    const fieldScroll = {
      read: () => ownTop,
      write: (value: number) => {
        ownTop = value
      },
    }
    Object.defineProperty(field, 'scrollTop', {
      configurable: true,
      get: () => ownTop,
      set: (value: number) => {
        ownTop = value
      },
    })
    emulateCollapsedLayout(field, [inner, outer], fieldScroll, 50)

    type('line 1\nline 2')

    expect(inner.read()).toBe(1406)
    expect(outer.read()).toBe(80)
    expect(field.style.height).toBe('50px')
  })
})

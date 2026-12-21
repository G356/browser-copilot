// @vitest-environment jsdom
/**
 * The ⓘ trigger that replaced the inline settings descriptions.
 *
 * The page must stay quiet (no description in the markup) until the icon is
 * hovered or clicked; clicking pins it so the copy can be read without keeping
 * the pointer on the icon, and an outside press, a second click or Escape
 * dismisses it. These tests pin that contract plus the localized accessible
 * name and the ARIA wiring.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import InfoHint from '../src/sidepanel/components/InfoHint'
import { I18nProvider } from '../src/sidepanel/i18n'
import { messagesFor, type Locale } from '../src/lib/i18n'

const roots: Root[] = []
const containers: HTMLElement[] = []

beforeAll(() => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
})

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount())
  for (const container of containers.splice(0)) container.remove()
  document.body.innerHTML = ''
  vi.useRealTimers()
})

function mount(
  locale: Locale = 'en',
  topic = 'Test setting',
  description = 'Explains the setting.',
) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  containers.push(container)
  const root = createRoot(container)
  roots.push(root)
  act(() => {
    root.render(
      createElement(
        I18nProvider,
        { value: { locale, t: messagesFor(locale) } },
        createElement(InfoHint, { topic, children: description }),
      ),
    )
  })
  return {
    trigger: container.querySelector('button') as HTMLButtonElement,
    description,
  }
}

function tooltip(): HTMLElement | null {
  return document.body.querySelector('[role="tooltip"]')
}

function hover(element: Element): void {
  act(() => {
    element.dispatchEvent(
      new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }),
    )
  })
}

function unhover(element: Element): void {
  act(() => {
    element.dispatchEvent(
      new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }),
    )
  })
}

function click(element: Element): void {
  act(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

function pressEscape(): void {
  act(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
}

function pressOutside(): void {
  act(() => {
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
  })
}

describe('InfoHint', () => {
  it('keeps the description out of the page until the icon is used', () => {
    const { trigger, description } = mount()

    expect(document.body.textContent).not.toContain(description)
    expect(tooltip()).toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(trigger.getAttribute('aria-label')).toBe('Show description for Test setting')
  })

  it('opens on hover and closes shortly after the pointer leaves', () => {
    const { trigger, description } = mount()
    vi.useFakeTimers()

    hover(trigger)
    const bubble = tooltip()
    expect(bubble?.textContent).toContain(description)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(trigger.getAttribute('aria-controls')).toBe(bubble?.id)
    expect(trigger.getAttribute('aria-describedby')).toBe(bubble?.id)

    unhover(trigger)
    act(() => {
      vi.advanceTimersByTime(200)
    })
    expect(tooltip()).toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
  })

  it('pins on click, survives pointer-leave, and closes on an outside press', () => {
    const { trigger } = mount()
    vi.useFakeTimers()

    hover(trigger)
    click(trigger)
    unhover(trigger)
    act(() => {
      vi.advanceTimersByTime(200)
    })
    expect(tooltip()).not.toBeNull()

    pressOutside()
    expect(tooltip()).toBeNull()
  })

  it('closes on a second click and on Escape', () => {
    const { trigger } = mount()

    click(trigger)
    expect(tooltip()).not.toBeNull()
    click(trigger)
    expect(tooltip()).toBeNull()

    click(trigger)
    expect(tooltip()).not.toBeNull()
    pressEscape()
    expect(tooltip()).toBeNull()
  })

  it('opens on keyboard activation of the trigger', () => {
    const { trigger } = mount()

    trigger.focus()
    click(trigger)
    expect(tooltip()).not.toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
  })

  it('uses the Chinese accessible name on the Chinese panel', () => {
    const { trigger } = mount('zh-CN', '测试设置', '说明文字。')
    expect(trigger.getAttribute('aria-label')).toBe('查看「测试设置」说明')
  })
})

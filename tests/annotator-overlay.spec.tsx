// @vitest-environment jsdom
/**
 * The in-page editor shell: one shadow-root host above the page, scroll lock,
 * focus restoration and replacement of an earlier overlay.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'

vi.mock('../src/annotator/App', async () => {
  const React = await import('react')
  return {
    AnnotatorApp: (props: { onClose?: () => void; onPinned?: (imageDataUrl: string) => void }) =>
      React.createElement(
        React.Fragment,
        null,
        React.createElement(
          'button',
          { type: 'button', 'data-testid': 'close-overlay', onClick: props.onClose },
          'close-overlay',
        ),
        React.createElement(
          'button',
          {
            type: 'button',
            'data-testid': 'pin-overlay',
            onClick: () => props.onPinned?.('data:image/png;base64,AAAA'),
          },
          'pin-overlay',
        ),
        React.createElement(
          'span',
          { 'data-testid': 'pin-wiring' },
          props.onPinned ? 'wired' : 'missing',
        ),
      ),
  }
})

import { closeAnnotatorOverlay, openAnnotatorOverlay } from '../src/annotator/overlay'

const HOST_ID = 'bc-annotator-overlay'

beforeAll(() => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  document.documentElement.style.overflow = ''
  document.body.style.overflow = ''
  document.body.innerHTML = '<button id="page-button">page</button>'
})

afterEach(async () => {
  await act(async () => {
    closeAnnotatorOverlay()
  })
  document.documentElement.style.overflow = ''
  document.body.style.overflow = ''
  document.body.innerHTML = ''
})

function host(): HTMLElement | null {
  return document.getElementById(HOST_ID)
}

async function open(draftId: string, onClose = vi.fn(), css = '.overlay-marker{color:red}') {
  await act(async () => {
    openAnnotatorOverlay(draftId, css, { onClose })
  })
  return onClose
}

async function clickClose(): Promise<void> {
  const button = host()?.shadowRoot?.querySelector<HTMLButtonElement>('button')
  if (!button) throw new Error('overlay close button missing')
  await act(async () => {
    button.click()
  })
}

describe('in-page annotator overlay', () => {
  it('mounts a dialog in a shadow root with the scoped CSS and locks page scroll', async () => {
    await open('draft-1')

    const overlay = host()
    expect(overlay).not.toBeNull()
    const shadow = overlay!.shadowRoot!
    expect(shadow.querySelector('style')?.textContent).toContain('.overlay-marker')
    expect(shadow.querySelector('[role="dialog"]')).not.toBeNull()
    expect(shadow.querySelector('[data-testid="close-overlay"]')?.textContent).toBe('close-overlay')
    expect(document.documentElement.style.overflow).toBe('hidden')
    expect(document.body.style.overflow).toBe('hidden')
  })

  it('removes the overlay, restores scroll and focus, and reports close', async () => {
    const pageButton = document.getElementById('page-button') as HTMLButtonElement
    pageButton.focus()
    const onClose = await open('draft-1')

    await clickClose()

    expect(host()).toBeNull()
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(document.documentElement.style.overflow).toBe('')
    expect(document.body.style.overflow).toBe('')
    expect(document.activeElement).toBe(pageButton)
  })

  it('forwards the pin callback to the app so the launcher can show the card', async () => {
    const onPinned = vi.fn()
    await act(async () => {
      openAnnotatorOverlay('draft-1', '', { onPinned })
    })
    const shadow = host()!.shadowRoot!
    expect(shadow.querySelector('[data-testid="pin-wiring"]')?.textContent).toBe('wired')
    const pinButton = shadow.querySelector<HTMLButtonElement>('[data-testid="pin-overlay"]')
    await act(async () => {
      pinButton!.click()
    })
    expect(onPinned).toHaveBeenCalledWith('data:image/png;base64,AAAA')
    // The overlay stays mounted: the App closes itself after the pin callback.
    expect(host()).not.toBeNull()
  })

  it('restores the scroll state recorded by a stale overlay host', async () => {
    const stale = document.createElement('div')
    stale.id = HOST_ID
    stale.dataset.previousHtmlOverflow = ''
    stale.dataset.previousBodyOverflow = ''
    document.documentElement.appendChild(stale)
    document.documentElement.style.overflow = 'hidden'
    document.body.style.overflow = 'hidden'

    await act(async () => {
      closeAnnotatorOverlay()
    })

    expect(host()).toBeNull()
    expect(document.documentElement.style.overflow).toBe('')
    expect(document.body.style.overflow).toBe('')
  })

  it('replaces an earlier overlay while preserving the page original scroll state', async () => {
    const firstClose = await open('draft-1', vi.fn(), '.first-marker{}')
    const secondClose = await open('draft-2', vi.fn(), '.second-marker{}')

    expect(document.querySelectorAll(`#${HOST_ID}`)).toHaveLength(1)
    const css = host()!.shadowRoot!.querySelector('style')?.textContent ?? ''
    expect(css).toContain('.second-marker')
    expect(css).not.toContain('.first-marker')
    expect(document.documentElement.style.overflow).toBe('hidden')
    expect(firstClose).not.toHaveBeenCalled()

    await clickClose()
    expect(secondClose).toHaveBeenCalledTimes(1)
    expect(document.documentElement.style.overflow).toBe('')
  })
})

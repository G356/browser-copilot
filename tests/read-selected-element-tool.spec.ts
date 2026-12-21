/**
 * `read_selected_element`: the bridge between the on-page picker and the agent.
 *
 * The tool is the only way the model learns what the user picked, so the rows
 * pin the three answers it can give: no target tab, nothing picked yet, and a
 * pick plus the ready-to-use `target` (with `stale` when the tab has moved on).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const resolveAutomationTab = vi.fn()

vi.mock('../src/background/driver', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/background/driver')>()
  return { ...actual, resolveAutomationTab: (...args: unknown[]) => resolveAutomationTab(...args) }
})

import { advertiseTools, executeTool, modeAutoApproves } from '../src/background/agent'
import {
  _resetPickedElementWritesForTests,
  rememberPickedBatch,
  rememberPickedElement,
  rememberPickedElements,
} from '../src/background/element-selection-store'

const baseCtx = {
  conversationId: 'test-conv',
  navigated: false,
  disabled: new Set<string>(),
}

function makeChrome() {
  const session = new Map<string, unknown>()
  return {
    session,
    chrome: {
      storage: {
        session: {
          get: vi.fn(async (key: string) => ({ [key]: session.get(key) })),
          set: vi.fn(async (items: Record<string, unknown>) => {
            for (const [key, value] of Object.entries(items)) session.set(key, value)
          }),
        },
      },
    },
  }
}

const picked = {
  selector: '#buy',
  tag: 'button',
  id: 'buy',
  text: 'Buy',
  html: '<button id="buy">Buy</button>',
  url: 'https://shop.test/',
  title: 'Shop',
  pickedAt: 1_700_000_000_000,
}

beforeEach(() => {
  vi.stubGlobal('chrome', makeChrome().chrome)
  _resetPickedElementWritesForTests()
  resolveAutomationTab.mockReset()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('read_selected_element', () => {
  it('is advertised in every mode that can act, and runs without approval in semi-auto', () => {
    for (const mode of ['semi', 'full', 'readonly'] as const) {
      const names = advertiseTools({ mode }).map((tool) => tool.function.name)
      expect(names).toContain('read_selected_element')
    }
    // Reading the element the user picked is an observation, so semi-auto
    // runs it instead of asking — only risky actions are gated.
    expect(modeAutoApproves('semi', 'read_selected_element')).toBe(true)
    expect(modeAutoApproves('full', 'read_selected_element')).toBe(true)
  })

  it('fails honestly when no tab can be targeted', async () => {
    resolveAutomationTab.mockResolvedValue(undefined)

    const parsed = JSON.parse(await executeTool('read_selected_element', {}, baseCtx)) as {
      ok: boolean
      error: string
    }
    expect(parsed.ok).toBe(false)
    expect(parsed.error).toContain('标签页')
  })

  it('points the model at the picker when this tab has no pick yet', async () => {
    resolveAutomationTab.mockResolvedValue({ id: 7, url: picked.url })

    const parsed = JSON.parse(await executeTool('read_selected_element', {}, baseCtx)) as {
      ok: boolean
      error: string
    }
    expect(parsed.ok).toBe(false)
    expect(parsed.error).toContain('No element has been picked')
  })

  it('returns the pick with a ready target for click/fill', async () => {
    resolveAutomationTab.mockResolvedValue({ id: 7, url: picked.url })
    await rememberPickedElement(7, picked)

    const parsed = JSON.parse(await executeTool('read_selected_element', {}, baseCtx)) as {
      ok: boolean
      selector: string
      text: string
      stale: boolean
      target: { primary: { how: string; value: string }; fallbacks: unknown[] }
    }
    expect(parsed).toMatchObject({
      ok: true,
      selector: '#buy',
      text: 'Buy',
      stale: false,
      target: { primary: { how: 'css', value: '#buy' }, fallbacks: [] },
    })
  })

  it('returns every picked element with aligned targets and compatible first-element fields', async () => {
    resolveAutomationTab.mockResolvedValue({ id: 7, url: picked.url })
    const second = { ...picked, selector: '#cart', text: 'Cart', html: '<div id="cart">Cart</div>' }
    await rememberPickedElements(7, [picked, second])

    const parsed = JSON.parse(await executeTool('read_selected_element', {}, baseCtx)) as {
      ok: boolean
      selector: string
      elements: { selector: string; text: string }[]
      target: { primary: { value: string } }
      targets: { primary: { how: string; value: string }; fallbacks: unknown[] }[]
      stale: boolean
    }

    expect(parsed.ok).toBe(true)
    expect(parsed.selector).toBe('#buy')
    expect(parsed.elements.map((element) => element.selector)).toEqual(['#buy', '#cart'])
    expect(parsed.targets).toEqual([
      { primary: { how: 'css', value: '#buy' }, fallbacks: [] },
      { primary: { how: 'css', value: '#cart' }, fallbacks: [] },
    ])
    expect(parsed.target).toEqual(parsed.targets[0])
    expect(parsed.stale).toBe(false)
  })

  it('marks the batch stale when any element came from another URL', async () => {
    resolveAutomationTab.mockResolvedValue({ id: 7, url: picked.url })
    await rememberPickedElements(7, [picked, { ...picked, url: 'https://shop.test/previous' }])

    const parsed = JSON.parse(await executeTool('read_selected_element', {}, baseCtx)) as {
      stale: boolean
    }
    expect(parsed.stale).toBe(true)
  })

  it('flags a pick made on a different URL as stale but still returns it', async () => {
    resolveAutomationTab.mockResolvedValue({ id: 7, url: 'https://shop.test/next' })
    await rememberPickedElement(7, picked)

    const parsed = JSON.parse(await executeTool('read_selected_element', {}, baseCtx)) as {
      ok: boolean
      selector: string
      stale: boolean
    }
    expect(parsed.ok).toBe(true)
    expect(parsed.selector).toBe('#buy')
    expect(parsed.stale).toBe(true)
  })

  it('reads only the tab it is pointed at', async () => {
    resolveAutomationTab.mockResolvedValue({ id: 8, url: picked.url })
    await rememberPickedElement(7, picked)

    const parsed = JSON.parse(await executeTool('read_selected_element', {}, baseCtx)) as {
      ok: boolean
      error: string
    }
    expect(parsed.ok).toBe(false)
    expect(parsed.error).toContain('No element has been picked')
  })

  it('returns element annotations and screenshot availability for a marked batch', async () => {
    resolveAutomationTab.mockResolvedValue({ id: 7, url: picked.url })
    await rememberPickedBatch(7, {
      batchId: 'batch-1',
      url: picked.url,
      title: picked.title,
      updatedAt: 1_700_000_009_000,
      elements: [
        {
          ...picked,
          markId: 'mark-1',
          label: 1,
          annotation: 'Change the label to 购买',
          bounds: { x: 1, y: 2, width: 3, height: 4 },
        },
      ],
      screenshot: {
        dataUrl:
          'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0ioAAAAASUVORK5CYII=',
        mimeType: 'image/png',
        width: 1,
        height: 1,
        viewport: { width: 1280, height: 720 },
        crop: { x: 0, y: 0, width: 1, height: 1 },
        texts: ['make it blue'],
        boxesShown: true,
        visibleLabels: [1],
      },
    })

    const parsed = JSON.parse(await executeTool('read_selected_element', {}, baseCtx)) as {
      ok: boolean
      elements: { selector: string; label?: number; annotation?: string }[]
      screenshotPresent: boolean
      screenshot?: { width: number; boxesShown: boolean }
    }
    expect(parsed.ok).toBe(true)
    expect(parsed.elements[0]).toMatchObject({
      selector: '#buy',
      label: 1,
      annotation: 'Change the label to 购买',
    })
    expect(parsed.screenshotPresent).toBe(true)
    expect(parsed.screenshot).toMatchObject({ width: 1, boxesShown: true })
  })
})

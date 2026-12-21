/**
 * The external-MCP read path: newest marked batch in the connection's window,
 * text + image blocks, stale flag and window isolation.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readSelectedContext } from '../src/background/selected-context'
import {
  _resetPickedElementWritesForTests,
  rememberPickedBatch,
  rememberPickedElements,
} from '../src/background/element-selection-store'

const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0ioAAAAASUVORK5CYII='

interface FakeTab {
  id: number
  windowId: number
  url: string
  title: string
}

let tabs: FakeTab[] = []
let session: Map<string, unknown>

function installChrome(): void {
  session = new Map()
  vi.stubGlobal('chrome', {
    storage: {
      session: {
        get: vi.fn(async (key: string) => ({ [key]: session.get(key) })),
        set: vi.fn(async (items: Record<string, unknown>) => {
          for (const [key, value] of Object.entries(items)) session.set(key, value)
        }),
      },
    },
    tabs: {
      query: vi.fn(async (query: { windowId?: number }) =>
        query.windowId === undefined ? tabs : tabs.filter((tab) => tab.windowId === query.windowId),
      ),
    },
  })
}

function element(selector: string, label: number, annotation = '') {
  return {
    selector,
    tag: 'button',
    text: selector,
    html: `<button>${selector}</button>`,
    url: 'https://shop.test/',
    title: 'Shop',
    pickedAt: 1_700_000_000_000,
    markId: `mark-${label}`,
    label,
    ...(annotation ? { annotation } : {}),
    bounds: { x: 10, y: 20, width: 100, height: 30 },
  }
}

const validBatch = (label: number, annotation: string, screenshot: boolean) => ({
  batchId: `batch-${label}`,
  url: 'https://shop.test/',
  title: 'Shop',
  updatedAt: 1_700_000_000_000 + label,
  elements: [element(label === 1 ? '#buy' : '#cart', 1, annotation)],
  ...(screenshot
    ? {
        screenshot: {
          dataUrl: PNG,
          mimeType: 'image/png',
          width: 1,
          height: 1,
          viewport: { width: 1280, height: 720 },
          crop: { x: 0, y: 0, width: 1, height: 1 },
          texts: ['make it blue'],
          boxesShown: true,
          visibleLabels: [1],
        },
      }
    : {}),
})

beforeEach(() => {
  tabs = [
    { id: 1, windowId: 10, url: 'https://shop.test/', title: 'Shop' },
    { id: 2, windowId: 10, url: 'https://shop.test/', title: 'Shop' },
    { id: 3, windowId: 20, url: 'https://other.test/', title: 'Other' },
  ]
  installChrome()
  _resetPickedElementWritesForTests()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('readSelectedContext', () => {
  it('returns the newest batch in the assigned window, including its image block', async () => {
    await rememberPickedBatch(1, validBatch(1, 'rename the CTA', true))
    await rememberPickedBatch(2, validBatch(2, 'use the second button', true))

    const result = await readSelectedContext({ windowId: 10 })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.content[0]).toMatchObject({ type: 'text' })
    expect(result.content[1]).toEqual({
      type: 'image',
      mimeType: 'image/png',
      data: PNG.split(',')[1],
    })
    const text = (result.content[0] as { text: string }).text
    expect(text).toContain('use the second button')
    expect(text).toContain('#cart')
    expect(text).toContain('"stale": false')
  })

  it('reads annotations and a screenshot even when the marked tab is not active', async () => {
    await rememberPickedBatch(2, validBatch(1, 'change this', true))
    const result = await readSelectedContext({ windowId: 10 })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.content).toHaveLength(2)
    expect(result.content.some((block) => block.type === 'image')).toBe(true)
    expect((result.content[0] as { text: string }).text).toContain('change this')
  })

  it('never serves a batch from another window', async () => {
    await rememberPickedBatch(3, validBatch(1, 'other window', true))
    const result = await readSelectedContext({ windowId: 10 })
    expect(result).toMatchObject({ ok: false })
  })

  it('keeps a previous screenshot but reports it stale after annotations are edited', async () => {
    await rememberPickedBatch(1, validBatch(1, 'first note', true))
    await rememberPickedBatch(
      1,
      { ...validBatch(1, 'revised note', false), elements: [element('#buy', 1, 'revised note')] },
      { preserveScreenshot: true },
    )

    const result = await readSelectedContext({ windowId: 10 })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.content.some((block) => block.type === 'image')).toBe(true)
    const text = (result.content[0] as { text: string }).text
    expect(text).toContain('revised note')
    expect(text).toContain('"stale": true')
  })

  it('flags a URL change as stale but still returns the feedback', async () => {
    await rememberPickedBatch(1, validBatch(1, 'old page', true))
    tabs[0]!.url = 'https://shop.test/checkout'

    const result = await readSelectedContext({ windowId: 10 })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect((result.content[0] as { text: string }).text).toContain('"stale": true')
  })

  it('says what to do when nothing was marked', async () => {
    const result = await readSelectedContext({ windowId: 10 })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain('No marked elements')
  })

  it('also reads legacy single-element records', async () => {
    await rememberPickedElements(1, [element('#legacy', 1)])
    const result = await readSelectedContext({ windowId: 10 })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect((result.content[0] as { text: string }).text).toContain('#legacy')
    expect(result.content).toHaveLength(1)
  })

  it('omits the image block when only marks were saved', async () => {
    await rememberPickedBatch(1, validBatch(1, 'no screenshot here', false))
    const result = await readSelectedContext({ windowId: 10 })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.content).toHaveLength(1)
    expect((result.content[0] as { text: string }).text).toContain('"present": false')
  })
})

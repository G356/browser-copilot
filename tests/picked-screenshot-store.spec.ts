/**
 * The session store behind annotated marks and the screenshot editor overlay:
 * batch round-trips, screenshot validation, one-batch-per-tab updates, legacy
 * arrays, draft lifecycle and the bounded screenshot budget.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  _resetPickedElementWritesForTests,
  clearScreenshotDraftsForSourceTab,
  deleteScreenshotDraft,
  getPickedBatch,
  getPickedElements,
  getScreenshotDraft,
  rememberPickedBatch,
  rememberPickedElements,
  savePickedScreenshot,
  saveScreenshotDraft,
  sanitizePickedBatch,
  sanitizePickedElement,
  sanitizePickedScreenshot,
} from '../src/background/element-selection-store'

const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0ioAAAAASUVORK5CYII='

let fake: ReturnType<typeof makeChrome>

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
  tag: 'BUTTON',
  text: 'Buy',
  html: '<button id="buy">Buy</button>',
  url: 'https://shop.test/',
  title: 'Shop',
  pickedAt: 1_700_000_000_000,
}

function screenshot(overrides: Record<string, unknown> = {}) {
  return {
    dataUrl: PNG,
    mimeType: 'image/png',
    width: 1,
    height: 1,
    viewport: { width: 1280, height: 720 },
    crop: { x: 0, y: 0, width: 1, height: 1 },
    texts: ['make it blue'],
    boxesShown: true,
    visibleLabels: [1],
    ...overrides,
  }
}

function batch(overrides: Record<string, unknown> = {}) {
  return {
    batchId: 'batch-1',
    url: picked.url,
    title: picked.title,
    updatedAt: 1_700_000_000_100,
    elements: [
      {
        ...picked,
        markId: 'mark-1',
        label: 1,
        annotation: 'change label',
        bounds: { x: 1, y: 2, width: 3, height: 4 },
      },
    ],
    ...overrides,
  }
}

beforeEach(() => {
  fake = makeChrome()
  vi.stubGlobal('chrome', fake.chrome)
  _resetPickedElementWritesForTests()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('sanitizePickedElement / sanitizePickedBatch', () => {
  it('keeps the annotation, stable label and bounds, and trims the note', () => {
    const record = sanitizePickedElement({
      ...picked,
      markId: 'm1',
      label: 2,
      annotation: '  replace the copy  ',
      bounds: { x: 10, y: 20, width: 100, height: 40 },
    })!
    expect(record).toMatchObject({
      markId: 'm1',
      label: 2,
      annotation: 'replace the copy',
      bounds: { x: 10, y: 20, width: 100, height: 40 },
    })
  })

  it('rejects malformed annotations and bounds rather than throwing', () => {
    expect(
      sanitizePickedElement({ ...picked, label: 0, annotation: 42, bounds: { x: 'nope' } }),
    ).toMatchObject({
      selector: '#buy',
    })
    const record = sanitizePickedElement({
      ...picked,
      bounds: { x: 0, y: 0, width: -1, height: 2 },
    })!
    expect(record.bounds).toBeUndefined()
  })

  it('caps marks, screenshots and notes; rejects unknown image URLs and oversized data', () => {
    tooMany = Array.from({ length: 11 }, (_, index) => ({ ...picked, selector: `#b${index}` }))
    expect(sanitizePickedBatch(batch({ elements: tooMany }))?.elements).toHaveLength(10)
    expect(
      sanitizePickedScreenshot(screenshot({ dataUrl: 'https://example.test/shot.png' })),
    ).toBeUndefined()
    expect(
      sanitizePickedScreenshot(
        screenshot({ dataUrl: `data:image/png;base64,${'A'.repeat(3_000_000)}` }),
      ),
    ).toBeUndefined()
    expect(
      sanitizePickedScreenshot(screenshot({ dataUrl: 'data:image/gif;base64,AAAA' })),
    ).toBeUndefined()
    expect(sanitizePickedBatch(batch({ elements: [], screenshot: undefined }))).toBeUndefined()
  })

  it('accepts a screenshot-only batch (no marked elements)', () => {
    const record = sanitizePickedBatch(batch({ elements: [], screenshot: screenshot() }))!
    expect(record.elements).toHaveLength(0)
    expect(record.screenshot?.boxesShown).toBe(true)
  })
})

let tooMany: unknown[] = []

describe('batch storage and editor commits', () => {
  it('round-trips a batch, readable through both the batch and element getters', async () => {
    await rememberPickedBatch(7, batch())
    const read = await getPickedBatch(7)
    expect(read?.elements[0]).toMatchObject({
      selector: '#buy',
      label: 1,
      annotation: 'change label',
      markId: 'mark-1',
    })
    expect((await getPickedElements(7))[0]?.annotation).toBe('change label')
  })

  it('saves the editor screenshot and note edits against the matching batch', async () => {
    await rememberPickedBatch(7, batch())
    const saved = await savePickedScreenshot(7, 'batch-1', {
      elements: [{ ...picked, markId: 'mark-1', label: 1, annotation: 'from the editor' }],
      screenshot: screenshot(),
    })
    expect(saved).toBe(true)
    const read = await getPickedBatch(7)
    expect(read?.elements[0]?.annotation).toBe('from the editor')
    expect(read?.screenshot?.texts).toEqual(['make it blue'])
  })

  it('keeps the previous screenshot and marks it stale when resumed marks are edited', async () => {
    await rememberPickedBatch(7, batch({ screenshot: screenshot() }))
    await rememberPickedBatch(
      7,
      batch({
        elements: [
          {
            ...picked,
            markId: 'mark-1',
            label: 1,
            annotation: 'edited note',
            bounds: { x: 1, y: 2, width: 3, height: 4 },
          },
        ],
      }),
      { preserveScreenshot: true },
    )
    const read = await getPickedBatch(7)
    expect(read?.screenshot).toBeDefined()
    expect(read?.screenshotStale).toBe(true)
    expect(read?.elements[0]?.annotation).toBe('edited note')

    await savePickedScreenshot(7, 'batch-1', {
      elements: [{ ...picked, markId: 'mark-1', label: 1, annotation: 'edited note' }],
      screenshot: screenshot(),
    })
    expect((await getPickedBatch(7))?.screenshotStale).toBeUndefined()
  })

  it('refuses to resurrect a batch that was replaced meanwhile', async () => {
    await rememberPickedBatch(7, batch())
    const saved = await savePickedScreenshot(7, 'batch-old', {
      elements: [picked],
      screenshot: screenshot(),
    })
    expect(saved).toBe(false)
    expect((await getPickedBatch(7))?.batchId).toBe('batch-1')
  })

  it('creates a screenshot-only batch when the editor had no marks', async () => {
    const saved = await savePickedScreenshot(
      7,
      'shot-only',
      { elements: [], screenshot: screenshot({ visibleLabels: [] }) },
      { url: 'https://shop.test/', title: 'Shop' },
    )
    expect(saved).toBe(true)
    const read = await getPickedBatch(7)
    expect(read?.batchId).toBe('shot-only')
    expect(read?.elements).toEqual([])
    expect(read?.screenshot).toBeDefined()
  })

  it('accepts legacy arrays and exposes them as a one-batch selection', async () => {
    await rememberPickedElements(7, [picked, { ...picked, selector: '#cart' }])
    const read = await getPickedBatch(7)
    expect(read?.batchId).toBe('legacy-7')
    expect(read?.elements.map((entry) => entry.selector)).toEqual(['#buy', '#cart'])
  })

  it('drops the oldest other screenshot when the session screenshot budget is exceeded', async () => {
    const big = `data:image/png;base64,${'A'.repeat(1_700_000)}`
    for (const [tabId, id] of [
      [1, 'a'],
      [2, 'b'],
      [3, 'c'],
    ] as const) {
      await rememberPickedBatch(tabId, {
        ...batch({ batchId: id, updatedAt: 1_700_000_000_000 + tabId }),
        screenshot: screenshot({ dataUrl: big }),
      })
    }
    // Four ~1.7 M-character data URLs exceed the 6 MiB budget; the oldest screenshot goes first.
    await rememberPickedBatch(4, {
      ...batch({ batchId: 'd', updatedAt: 1_700_000_000_500 }),
      screenshot: screenshot({ dataUrl: big }),
    })
    expect((await getPickedBatch(1))?.screenshot).toBeUndefined()
    expect((await getPickedBatch(4))?.screenshot).toBeDefined()
  })
})

describe('screenshot editor drafts', () => {
  const draft = (id = 'shot-1') => ({
    id,
    batchId: 'batch-1',
    sourceTabId: 7,
    sourceWindowId: 3,
    sourceUrl: picked.url,
    sourceTitle: picked.title,
    locale: 'zh',
    createdAt: Date.now(),
    image: { dataUrl: PNG, width: 1, height: 1, mimeType: 'image/png' },
    viewport: { width: 1280, height: 720 },
    elements: [picked],
  })

  it('stores a draft, overlays it without tab state, deletes it and clears by source tab', async () => {
    const stored = await saveScreenshotDraft(draft())
    expect(stored?.id).toBe('shot-1')
    expect(await getScreenshotDraft('shot-1')).toBeDefined()
    await saveScreenshotDraft({ ...draft('shot-2'), sourceTabId: 8 })
    await clearScreenshotDraftsForSourceTab(7)
    expect(await getScreenshotDraft('shot-1')).toBeUndefined()
    expect(await getScreenshotDraft('shot-2')).toBeDefined()
    await deleteScreenshotDraft('shot-2')
    expect(await getScreenshotDraft('shot-2')).toBeUndefined()
  })

  it('rejects a draft whose image is not a bounded data URL', async () => {
    const invalid = {
      ...draft(),
      image: { ...draft().image, dataUrl: 'https://example.test/a.png' },
    }
    expect(await saveScreenshotDraft(invalid)).toBeUndefined()
  })

  it('keeps at most two drafts, evicting the oldest', async () => {
    await saveScreenshotDraft({ ...draft('a'), createdAt: 1 })
    await saveScreenshotDraft({ ...draft('b'), createdAt: 2 })
    await saveScreenshotDraft({ ...draft('c'), createdAt: 3 })
    expect(await getScreenshotDraft('a')).toBeUndefined()
    expect(await getScreenshotDraft('b')).toBeDefined()
    expect(await getScreenshotDraft('c')).toBeDefined()
  })
})

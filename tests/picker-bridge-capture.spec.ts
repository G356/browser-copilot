/**
 * Direct screenshot capture through the picker bridge: `useExistingBatch`
 * keeps the current page's marks and batch identity (so the saved screenshot
 * replaces the batch screenshot), drops a batch from another URL instead of
 * leaking its marks, and leaves the existing batchId / fresh-capture paths
 * unchanged.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  captureVisiblePage: vi.fn(),
  prepareScreenshotImage: vi.fn(),
  getSettings: vi.fn(),
  startPicker: vi.fn(),
  resolveAutomationTab: vi.fn(),
  normalScopeFromWindowId: vi.fn(),
}))

vi.mock('../src/background/capture', () => ({
  captureVisiblePage: mocks.captureVisiblePage,
}))
vi.mock('../src/background/screenshot-image', () => ({
  prepareScreenshotImage: mocks.prepareScreenshotImage,
}))
vi.mock('../src/lib/storage', () => ({ getSettings: mocks.getSettings }))
vi.mock('../src/inpage/element-picker', () => ({ startPicker: mocks.startPicker }))
vi.mock('../src/background/driver', () => ({ resolveAutomationTab: mocks.resolveAutomationTab }))
vi.mock('../src/background/automation-scope', () => ({
  normalScopeFromWindowId: mocks.normalScopeFromWindowId,
}))

import { handlePickerMessage } from '../src/background/picker-bridge'
import {
  _resetPickedElementWritesForTests,
  getPickedBatch,
  getScreenshotDraft,
  rememberPickedBatch,
  rememberPickedElements,
} from '../src/background/element-selection-store'
import { readSelectedContext } from '../src/background/selected-context'

const OLD_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0ioAAAAASUVORK5CYII='
const NEW_JPEG = 'data:image/jpeg;base64,REVG'
const CAPTURE_PNG = 'data:image/png;base64,QUJD'

interface FakeTab {
  id: number
  windowId: number
  url: string
  title: string
  active?: boolean
}

interface SentToTab {
  tabId: number
  message: Record<string, unknown>
}

let tabs: FakeTab[] = []
let session: Map<string, unknown>
let sentToTab: SentToTab[] = []

function senderTab(): chrome.tabs.Tab {
  return tabs[0] as unknown as chrome.tabs.Tab
}

function sentMessages(type: string): SentToTab[] {
  return sentToTab.filter((entry) => entry.message.type === type)
}

function element(selector: string, label: number, annotation: string, url = 'https://shop.test/') {
  return {
    selector,
    tag: 'button',
    text: 'Buy',
    html: `<button>${selector}</button>`,
    url,
    title: 'Shop',
    pickedAt: 1_700_000_000_000,
    markId: `mark-${label}`,
    label,
    ...(annotation ? { annotation } : {}),
    bounds: { x: 10, y: 20, width: 100, height: 30 },
  }
}

function existingBatch(overrides: Record<string, unknown> = {}) {
  return {
    batchId: 'batch-1',
    url: 'https://shop.test/',
    title: 'Shop',
    updatedAt: 1_700_000_000_100,
    elements: [element('#buy', 1, 'change label')],
    screenshot: {
      dataUrl: OLD_PNG,
      mimeType: 'image/png',
      width: 1,
      height: 1,
      viewport: { width: 1280, height: 720 },
      crop: { x: 0, y: 0, width: 1, height: 1 },
      texts: ['old note'],
      boxesShown: true,
      visibleLabels: [1],
    },
    ...overrides,
  }
}

function installChrome(): void {
  session = new Map()
  sentToTab = []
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
      get: vi.fn(async (id: number) => tabs.find((tab) => tab.id === id)),
      query: vi.fn(async (query: { windowId?: number }) =>
        query.windowId === undefined ? tabs : tabs.filter((tab) => tab.windowId === query.windowId),
      ),
      sendMessage: vi.fn(async (tabId: number, message: Record<string, unknown>) => {
        sentToTab.push({ tabId, message })
        return { ok: true }
      }),
    },
  })
}

beforeEach(() => {
  tabs = [
    {
      id: 1,
      windowId: 10,
      url: 'https://shop.test/',
      title: 'Shop',
      active: true,
    },
  ]
  installChrome()
  // Node has no window.navigator in older runtimes; effectiveLocale still needs one.
  vi.stubGlobal('navigator', { language: 'en-US' })
  _resetPickedElementWritesForTests()
  mocks.captureVisiblePage.mockReset().mockResolvedValue({ ok: true, dataUrl: CAPTURE_PNG })
  mocks.prepareScreenshotImage.mockReset().mockResolvedValue({
    dataUrl: NEW_JPEG,
    width: 1,
    height: 1,
    mimeType: 'image/jpeg',
  })
  mocks.getSettings.mockReset().mockResolvedValue({ locale: 'en' })
  mocks.startPicker.mockReset()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('picker bridge: direct screenshot capture', () => {
  it('does not expose a legacy copy-mode pick as a resumable batch', async () => {
    await rememberPickedElements(1, [{ ...element('#copied', 1, ''), pickedAt: 1_700_000_000_000 }])

    const result = await handlePickerMessage({ type: 'picker:getContext' }, senderTab())

    expect(result).toEqual({ handled: true, response: { ok: true } })
  })

  it('reuses the matching batch, carries existing marks into the draft, and saves the new screenshot', async () => {
    await rememberPickedBatch(1, existingBatch())

    const result = await handlePickerMessage(
      {
        type: 'picker:capture',
        viewport: { width: 1280, height: 720 },
        useExistingBatch: true,
      },
      senderTab(),
    )
    expect(result).toMatchObject({ handled: true, response: { ok: true } })

    expect(sentMessages('elementPicker.marks')).toHaveLength(0)
    const opened = sentMessages('annotator.open')
    expect(opened).toHaveLength(1)
    const draftId = String(opened[0]?.message.draftId)
    const draft = await getScreenshotDraft(draftId)
    expect(draft).toBeDefined()
    expect(draft?.batchId).toBe('batch-1')
    expect(draft?.elements).toHaveLength(1)
    expect(draft?.elements[0]).toMatchObject({
      selector: '#buy',
      label: 1,
      annotation: 'change label',
    })
    expect(draft?.image.dataUrl).toBe(NEW_JPEG)

    // Capturing alone must not clear or overwrite the stored batch.
    const beforeSave = await getPickedBatch(1)
    expect(beforeSave?.screenshot?.dataUrl).toBe(OLD_PNG)

    const saved = await handlePickerMessage({
      type: 'annotator.save',
      draftId,
      save: {
        elements: draft!.elements,
        screenshot: {
          dataUrl: NEW_JPEG,
          mimeType: 'image/jpeg',
          width: 1,
          height: 1,
          viewport: { width: 1280, height: 720 },
          crop: { x: 0, y: 0, width: 1, height: 1 },
          texts: ['updated note'],
          boxesShown: true,
          visibleLabels: [1],
        },
      },
    })
    expect(saved).toMatchObject({ handled: true, response: { ok: true } })

    const afterSave = await getPickedBatch(1)
    expect(afterSave?.batchId).toBe('batch-1')
    expect(afterSave?.elements[0]?.annotation).toBe('change label')
    expect(afterSave?.screenshot?.dataUrl).toBe(NEW_JPEG)

    // The external MCP read sees the existing marks plus the new screenshot.
    const context = await readSelectedContext({ windowId: 10 })
    expect(context.ok).toBe(true)
    if (!context.ok) return
    const text = (context.content[0] as { type: 'text'; text: string }).text
    expect(text).toContain('#buy')
    expect(text).toContain('change label')
    expect(text).toContain('"stale": false')
    expect(context.content[1]).toEqual({
      type: 'image',
      mimeType: 'image/jpeg',
      data: NEW_JPEG.split(',')[1],
    })
  })

  it('drops a batch from another URL and captures a fresh empty context instead', async () => {
    await rememberPickedBatch(1, {
      ...existingBatch(),
      url: 'https://shop.test/old-page',
      elements: [element('#buy', 1, 'old note', 'https://shop.test/old-page')],
    })
    tabs[0]!.url = 'https://shop.test/new-page'
    tabs[0]!.title = 'New page'

    const result = await handlePickerMessage(
      {
        type: 'picker:capture',
        viewport: { width: 1280, height: 720 },
        useExistingBatch: true,
      },
      senderTab(),
    )
    expect(result).toMatchObject({ handled: true, response: { ok: true } })

    // The stale batch is cleared and the page is told to drop its marks.
    const marksMessages = sentMessages('elementPicker.marks')
    expect(marksMessages).toHaveLength(1)
    expect(marksMessages[0]?.message.marks).toEqual([])
    expect(await getPickedBatch(1)).toBeUndefined()

    const draftId = String(sentMessages('annotator.open')[0]?.message.draftId)
    const draft = await getScreenshotDraft(draftId)
    expect(draft?.batchId).not.toBe('batch-1')
    expect(draft?.elements).toEqual([])
    expect(draft?.sourceUrl).toBe('https://shop.test/new-page')
  })

  it('treats a legacy copy-mode selection as a fresh context instead of an uneditable batch', async () => {
    await rememberPickedElements(1, [element('#buy', 1, 'old selection')])

    const result = await handlePickerMessage(
      {
        type: 'picker:capture',
        viewport: { width: 1280, height: 720 },
        useExistingBatch: true,
      },
      senderTab(),
    )
    expect(result).toMatchObject({ handled: true, response: { ok: true } })

    expect(sentMessages('elementPicker.marks')[0]?.message.marks).toEqual([])
    expect(await getPickedBatch(1)).toBeUndefined()
    const draftId = String(sentMessages('annotator.open')[0]?.message.draftId)
    const draft = await getScreenshotDraft(draftId)
    expect(draft?.elements).toEqual([])
    expect(draft?.batchId.startsWith('legacy-')).toBe(false)

    // Saving the fresh screenshot must succeed rather than hit the "replaced"
    // error the legacy array used to cause.
    const saved = await handlePickerMessage({
      type: 'annotator.save',
      draftId,
      save: {
        elements: [],
        screenshot: {
          dataUrl: NEW_JPEG,
          mimeType: 'image/jpeg',
          width: 1,
          height: 1,
          viewport: { width: 1280, height: 720 },
          crop: { x: 0, y: 0, width: 1, height: 1 },
          texts: [],
          boxesShown: true,
          visibleLabels: [],
        },
      },
    })
    expect(saved).toMatchObject({ handled: true, response: { ok: true } })
    expect((await getPickedBatch(1))?.screenshot?.dataUrl).toBe(NEW_JPEG)
  })

  it('behaves like a fresh capture when no batch exists', async () => {
    const result = await handlePickerMessage(
      {
        type: 'picker:capture',
        viewport: { width: 1280, height: 720 },
        useExistingBatch: true,
      },
      senderTab(),
    )
    expect(result).toMatchObject({ handled: true, response: { ok: true } })
    const draftId = String(sentMessages('annotator.open')[0]?.message.draftId)
    const draft = await getScreenshotDraft(draftId)
    expect(draft?.elements).toEqual([])
    expect(draft?.batchId).not.toBe('batch-1')
  })

  it('keeps the old no-batchId behaviour: a fresh capture clears the batch', async () => {
    await rememberPickedBatch(1, existingBatch())

    const result = await handlePickerMessage(
      { type: 'picker:capture', viewport: { width: 1280, height: 720 } },
      senderTab(),
    )
    expect(result).toMatchObject({ handled: true, response: { ok: true } })
    expect(sentMessages('elementPicker.marks')[0]?.message.marks).toEqual([])
    expect(await getPickedBatch(1)).toBeUndefined()
    const draftId = String(sentMessages('annotator.open')[0]?.message.draftId)
    const draft = await getScreenshotDraft(draftId)
    expect(draft?.elements).toEqual([])
  })

  it('keeps the batchId path: the identified batch rides along and a stale id errors', async () => {
    await rememberPickedBatch(1, existingBatch())

    const matched = await handlePickerMessage(
      {
        type: 'picker:capture',
        batchId: 'batch-1',
        useExistingBatch: true,
        viewport: { width: 1280, height: 720 },
      },
      senderTab(),
    )
    expect(matched).toMatchObject({ handled: true, response: { ok: true } })
    expect(sentMessages('elementPicker.marks')).toHaveLength(0)
    const draftId = String(sentMessages('annotator.open')[0]?.message.draftId)
    const draft = await getScreenshotDraft(draftId)
    expect(draft?.batchId).toBe('batch-1')
    expect(draft?.elements).toHaveLength(1)

    const mismatch = await handlePickerMessage(
      {
        type: 'picker:capture',
        batchId: 'batch-other',
        useExistingBatch: true,
        viewport: { width: 1280, height: 720 },
      },
      senderTab(),
    )
    expect(mismatch).toMatchObject({ handled: true, response: { ok: false } })
    expect(sentMessages('annotator.open')).toHaveLength(1)
  })
})

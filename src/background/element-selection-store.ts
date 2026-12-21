/**
 * The elements the user confirmed with the on-page picker, per tab.
 *
 * `read_selected_element` and the external MCP `read_selected_context` tool
 * read these back; the picker itself cannot be asked afterwards because its UI
 * and its listeners are gone once the pick ends. Session storage (not local):
 * a pick describes THIS browsing session's page, and the records must survive
 * a service-worker eviction between the pick and the agent's read — module
 * memory would not.
 *
 * A tab's newest record is either the legacy element list or a marked batch
 * (elements + annotations + at most one screenshot). Both shapes are readable.
 *
 * @module background/element-selection-store
 */

import type {
  PickedBatch,
  PickedBounds,
  PickedElement,
  PickedScreenshot,
  PickedScreenshotDraft,
} from '../lib/messages'
import {
  MAX_IMAGE_DIMENSION,
  MAX_PICKED_ELEMENTS,
  MAX_SCREENSHOT_BYTES,
  MAX_SCREENSHOT_EDITS,
  MAX_SCREENSHOT_SESSION_CHARS,
  MAX_SCREENSHOT_TEXT_CHARS,
  normalizeAnnotation,
  parseScreenshotDataUrl,
} from '../lib/picked-context'

const SESSION_KEY = 'pickedElements'
const DRAFTS_KEY = 'screenshotDrafts'
/** Distinct tabs kept; each record is capped separately. */
const MAX_TABS = 20
const MAX_SELECTOR_CHARS = 500
const MAX_TAG_CHARS = 60
const MAX_ID_CHARS = 200
const MAX_CLASSES = 12
const MAX_CLASS_CHARS = 80
const MAX_TEXT_CHARS = 2000
const MAX_HTML_CHARS = 20_000
const MAX_URL_CHARS = 2000
const MAX_TITLE_CHARS = 300
const MAX_MARK_ID_CHARS = 80
const MAX_SCREENSHOT_LABELS = 20
const MAX_DRAFTS = 2
const MAX_DRAFT_IMAGE_BYTES = 4 * 1024 * 1024

type StoredSelection = PickedElement | PickedElement[] | PickedBatch
type StoredSelections = Record<string, StoredSelection>
type StoredDrafts = Record<string, PickedScreenshotDraft>

function storageAvailable(): boolean {
  return typeof chrome !== 'undefined' && !!chrome.storage?.session
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function isBatchRecord(value: StoredSelection | undefined): value is PickedBatch {
  return isRecord(value) && Array.isArray((value as { elements?: unknown }).elements)
}

async function readAll(): Promise<StoredSelections> {
  if (!storageAvailable()) return {}
  const stored = await chrome.storage.session.get(SESSION_KEY).catch(() => undefined)
  const value = stored?.[SESSION_KEY]
  return value && typeof value === 'object' ? (value as StoredSelections) : {}
}

async function readDrafts(): Promise<StoredDrafts> {
  if (!storageAvailable()) return {}
  const stored = await chrome.storage.session.get(DRAFTS_KEY).catch(() => undefined)
  const value = stored?.[DRAFTS_KEY]
  return value && typeof value === 'object' ? (value as StoredDrafts) : {}
}

function asElements(record: StoredSelection | undefined): PickedElement[] {
  if (isBatchRecord(record)) return record.elements
  return Array.isArray(record) ? record : record ? [record] : []
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function sanitizeBounds(raw: unknown): PickedBounds | undefined {
  if (!isRecord(raw)) return undefined
  const x = finiteNumber(raw.x)
  const y = finiteNumber(raw.y)
  const width = finiteNumber(raw.width)
  const height = finiteNumber(raw.height)
  if (x === undefined || y === undefined || width === undefined || height === undefined) {
    return undefined
  }
  if (width < 0 || height < 0) return undefined
  return { x, y, width, height }
}

/**
 * Coerces a content-script payload into a bounded record; `undefined` when the
 * fields a selector needs are missing. The picker already truncates, but the
 * worker is the trust boundary for message shape and size.
 */
export function sanitizePickedElement(raw: unknown, now = Date.now()): PickedElement | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const value = raw as Record<string, unknown>
  const selector = typeof value.selector === 'string' ? value.selector.trim() : ''
  const tag = typeof value.tag === 'string' ? value.tag.trim().toLowerCase() : ''
  const url = typeof value.url === 'string' ? value.url : ''
  if (!selector || !tag || !url) return undefined

  const classes = Array.isArray(value.classes)
    ? value.classes
        .filter((name): name is string => typeof name === 'string' && name.length > 0)
        .slice(0, MAX_CLASSES)
        .map((name) => name.slice(0, MAX_CLASS_CHARS))
    : []
  const text = typeof value.text === 'string' ? value.text : ''
  const html = typeof value.html === 'string' ? value.html : ''
  const pickedAt =
    typeof value.pickedAt === 'number' && Number.isFinite(value.pickedAt) ? value.pickedAt : now
  const annotation = normalizeAnnotation(value.annotation)
  const markId =
    typeof value.markId === 'string' ? value.markId.trim().slice(0, MAX_MARK_ID_CHARS) : ''
  const label = finiteNumber(value.label)
  const bounds = sanitizeBounds(value.bounds)

  return {
    selector: selector.slice(0, MAX_SELECTOR_CHARS),
    tag: tag.slice(0, MAX_TAG_CHARS),
    ...(typeof value.id === 'string' && value.id ? { id: value.id.slice(0, MAX_ID_CHARS) } : {}),
    ...(classes.length > 0 ? { classes } : {}),
    text: text.slice(0, MAX_TEXT_CHARS),
    html: html.slice(0, MAX_HTML_CHARS),
    ...(html.length > MAX_HTML_CHARS || value.htmlTruncated === true
      ? { htmlTruncated: true }
      : {}),
    url: url.slice(0, MAX_URL_CHARS),
    title: typeof value.title === 'string' ? value.title.slice(0, MAX_TITLE_CHARS) : '',
    pickedAt,
    ...(markId ? { markId } : {}),
    ...(label !== undefined && Number.isInteger(label) && label > 0 && label <= 9999
      ? { label }
      : {}),
    ...(annotation ? { annotation } : {}),
    ...(bounds ? { bounds } : {}),
  }
}

/** Validates an annotated screenshot before it is stored or put on the wire. */
export function sanitizePickedScreenshot(raw: unknown): PickedScreenshot | undefined {
  if (!isRecord(raw)) return undefined
  const parsed = parseScreenshotDataUrl(raw.dataUrl)
  if (!parsed || parsed.bytes > MAX_SCREENSHOT_BYTES) return undefined
  const width = finiteNumber(raw.width)
  const height = finiteNumber(raw.height)
  if (!width || !height || !Number.isInteger(width) || !Number.isInteger(height)) return undefined
  if (width <= 0 || height <= 0) return undefined
  if (Math.max(width, height) > MAX_IMAGE_DIMENSION) return undefined
  const crop = sanitizeBounds(raw.crop)
  const viewportRaw = isRecord(raw.viewport) ? raw.viewport : undefined
  const viewportWidth = finiteNumber(viewportRaw?.width)
  const viewportHeight = finiteNumber(viewportRaw?.height)
  if (!crop || !viewportWidth || !viewportHeight) return undefined

  const texts = Array.isArray(raw.texts)
    ? raw.texts
        .filter((entry): entry is string => typeof entry === 'string')
        .slice(0, MAX_SCREENSHOT_EDITS)
        .map((entry) => entry.slice(0, MAX_SCREENSHOT_TEXT_CHARS))
    : []
  const visibleLabels = Array.isArray(raw.visibleLabels)
    ? raw.visibleLabels
        .filter((entry): entry is number => typeof entry === 'number' && Number.isInteger(entry))
        .slice(0, MAX_SCREENSHOT_LABELS)
    : []

  return {
    dataUrl: parsed.dataUrl,
    mimeType: parsed.mimeType,
    width,
    height,
    viewport: { width: viewportWidth, height: viewportHeight },
    crop,
    texts,
    boxesShown: raw.boxesShown !== false,
    visibleLabels,
  }
}

/** Coerces a full batch; `undefined` when there is nothing worth storing. */
export function sanitizePickedBatch(raw: unknown, now = Date.now()): PickedBatch | undefined {
  if (!isRecord(raw)) return undefined
  const batchId =
    typeof raw.batchId === 'string' && raw.batchId.trim() ? raw.batchId.trim().slice(0, 100) : ''
  if (!batchId) return undefined
  const elements = Array.isArray(raw.elements)
    ? raw.elements
        .slice(0, MAX_PICKED_ELEMENTS)
        .map((entry) => sanitizePickedElement(entry, now))
        .filter((entry): entry is PickedElement => entry !== undefined)
    : []
  const screenshot =
    raw.screenshot === undefined ? undefined : sanitizePickedScreenshot(raw.screenshot)
  if (raw.screenshot !== undefined && !screenshot) return undefined
  if (elements.length === 0 && !screenshot) return undefined
  const url =
    typeof raw.url === 'string' && raw.url
      ? raw.url.slice(0, MAX_URL_CHARS)
      : (elements[0]?.url ?? '')
  const title =
    typeof raw.title === 'string' ? raw.title.slice(0, MAX_TITLE_CHARS) : (elements[0]?.title ?? '')
  if (!url) return undefined
  const updatedAt = finiteNumber(raw.updatedAt) ?? now
  return {
    batchId,
    url,
    title,
    updatedAt,
    elements,
    ...(screenshot ? { screenshot } : {}),
    ...(screenshot && raw.screenshotStale === true ? { screenshotStale: true } : {}),
  }
}

/** Keeps the screenshot budget bounded by dropping the oldest other screenshots. */
function trimScreenshotBudget(all: StoredSelections, keepTabId: string): void {
  const withImages = Object.entries(all).filter(
    ([, record]) => isBatchRecord(record) && record.screenshot,
  )
  let total = withImages.reduce(
    (sum, [, record]) => sum + ((record as PickedBatch).screenshot?.dataUrl.length ?? 0),
    0,
  )
  if (total <= MAX_SCREENSHOT_SESSION_CHARS) return
  const oldestFirst = withImages
    .filter(([tabId]) => tabId !== keepTabId)
    .sort((a, b) => (a[1] as PickedBatch).updatedAt - (b[1] as PickedBatch).updatedAt)
  for (const [tabId, record] of oldestFirst) {
    const batch = record as PickedBatch
    if (total <= MAX_SCREENSHOT_SESSION_CHARS) break
    total -= batch.screenshot?.dataUrl.length ?? 0
    const withoutScreenshot: PickedBatch = { ...batch }
    delete withoutScreenshot.screenshot
    all[tabId] = withoutScreenshot
  }
}

/** Keeps the per-tab map bounded by evicting the least recently updated tabs. */
function trimTabBudget(all: StoredSelections): void {
  const keys = Object.keys(all)
  if (keys.length <= MAX_TABS) return
  const ageOf = (key: string): number => {
    const record = all[key]
    if (isBatchRecord(record)) return record.updatedAt
    const elements = asElements(record)
    return elements[elements.length - 1]?.pickedAt ?? 0
  }
  keys
    .sort((a, b) => ageOf(a) - ageOf(b))
    .slice(0, keys.length - MAX_TABS)
    .forEach((key) => delete all[key])
}

// Picks on two tabs can land together; a read-modify-write on the shared map
// would otherwise lose one of them.
let writeQueue: Promise<void> = Promise.resolve()

/** Replaces the whole ordered selection for this tab; an empty batch clears it. */
export function rememberPickedElements(tabId: number, raws: unknown): Promise<void> {
  if (!Number.isInteger(tabId) || !storageAvailable() || !Array.isArray(raws)) {
    return Promise.resolve()
  }
  const picked = raws
    .slice(0, MAX_PICKED_ELEMENTS)
    .map((raw) => sanitizePickedElement(raw))
    .filter((element): element is PickedElement => element !== undefined)
  writeQueue = writeQueue
    .catch(() => {})
    .then(async () => {
      const all = await readAll()
      if (picked.length > 0) all[String(tabId)] = picked
      else delete all[String(tabId)]
      trimTabBudget(all)
      await chrome.storage.session.set({ [SESSION_KEY]: all }).catch(() => {})
    })
  return writeQueue
}

/** Compatibility entry for copy mode, which still reports exactly one element. */
export function rememberPickedElement(tabId: number, raw: unknown): Promise<void> {
  if (!sanitizePickedElement(raw)) return Promise.resolve()
  return rememberPickedElements(tabId, [raw])
}

/** Replaces this tab's record with a marked batch; an empty batch clears it. */
export function rememberPickedBatch(
  tabId: number,
  raw: unknown,
  options?: { preserveScreenshot?: boolean },
): Promise<void> {
  if (!Number.isInteger(tabId) || !storageAvailable()) return Promise.resolve()
  const batch = sanitizePickedBatch(raw)
  writeQueue = writeQueue
    .catch(() => {})
    .then(async () => {
      const all = await readAll()
      if (batch) {
        const existing = all[String(tabId)]
        // Editing marks from the persistent layer keeps the last screenshot so
        // the assistant does not lose it, but marks it stale: its numbered
        // boxes and callouts describe the earlier revision.
        if (
          options?.preserveScreenshot === true &&
          !batch.screenshot &&
          isBatchRecord(existing) &&
          existing.screenshot
        ) {
          all[String(tabId)] = {
            ...batch,
            screenshot: existing.screenshot,
            screenshotStale: true,
          }
        } else {
          all[String(tabId)] = batch
        }
        trimScreenshotBudget(all, String(tabId))
      } else {
        delete all[String(tabId)]
      }
      trimTabBudget(all)
      await chrome.storage.session.set({ [SESSION_KEY]: all }).catch(() => {})
    })
  return writeQueue
}

/**
 * Applies the editor's saved boxes/notes to the batch it was opened for.
 * Returns `false` when the batch was replaced or cleared meanwhile — the
 * editor then reports a real error instead of resurrecting a dead selection.
 */
export function savePickedScreenshot(
  tabId: number,
  batchId: string,
  rawSave: unknown,
  fallback?: { url: string; title: string },
): Promise<boolean> {
  if (!Number.isInteger(tabId) || !storageAvailable() || !isRecord(rawSave)) {
    return Promise.resolve(false)
  }
  const elements = Array.isArray(rawSave.elements)
    ? rawSave.elements
        .slice(0, MAX_PICKED_ELEMENTS)
        .map((entry) => sanitizePickedElement(entry))
        .filter((entry): entry is PickedElement => entry !== undefined)
    : []
  const screenshot = sanitizePickedScreenshot(rawSave.screenshot)
  if (!screenshot) return Promise.resolve(false)
  let saved = false
  writeQueue = writeQueue
    .catch(() => {})
    .then(async () => {
      const all = await readAll()
      const current = all[String(tabId)]
      if (current && !isBatchRecord(current)) return
      if (isBatchRecord(current) && current.batchId !== batchId) return
      if (!current) {
        if (!fallback?.url) return
        all[String(tabId)] = {
          batchId,
          url: fallback.url.slice(0, MAX_URL_CHARS),
          title: fallback.title.slice(0, MAX_TITLE_CHARS),
          updatedAt: Date.now(),
          elements,
          screenshot,
        }
      } else {
        all[String(tabId)] = {
          ...current,
          elements: elements.length > 0 ? elements : current.elements,
          screenshot,
          screenshotStale: undefined,
          updatedAt: Date.now(),
        }
      }
      trimScreenshotBudget(all, String(tabId))
      await chrome.storage.session.set({ [SESSION_KEY]: all }).catch(() => {})
      saved = true
    })
  return writeQueue.then(() => saved)
}

/** The ordered elements picked on this tab, if any. */
export async function getPickedElements(tabId: number): Promise<PickedElement[]> {
  if (!Number.isInteger(tabId)) return []
  const all = await readAll()
  return asElements(all[String(tabId)])
}

/** The current marked batch for a tab, whichever storage shape holds it. */
export async function getPickedBatch(tabId: number): Promise<PickedBatch | undefined> {
  if (!Number.isInteger(tabId)) return undefined
  const all = await readAll()
  const record = all[String(tabId)]
  if (!record) return undefined
  if (isBatchRecord(record)) return record
  const elements = asElements(record)
  if (elements.length === 0) return undefined
  const last = elements[elements.length - 1]
  return {
    batchId: `legacy-${tabId}`,
    url: last?.url ?? '',
    title: last?.title ?? '',
    updatedAt: last?.pickedAt ?? 0,
    elements,
  }
}

/** All marked batches, keyed by tab id; used to pick the newest in a window. */
export async function getAllPickedBatches(): Promise<Record<string, PickedBatch>> {
  const all = await readAll()
  const batches: Record<string, PickedBatch> = {}
  for (const [tabId, record] of Object.entries(all)) {
    if (isBatchRecord(record)) {
      batches[tabId] = record
    } else {
      const elements = asElements(record)
      if (elements.length > 0) {
        const last = elements[elements.length - 1]
        batches[tabId] = {
          batchId: `legacy-${tabId}`,
          url: last?.url ?? '',
          title: last?.title ?? '',
          updatedAt: last?.pickedAt ?? 0,
          elements,
        }
      }
    }
  }
  return batches
}

/** Clears a tab's marks. With a batchId, only that exact batch is removed. */
export function clearPickedBatch(tabId: number, batchId?: string): Promise<boolean> {
  if (!Number.isInteger(tabId) || !storageAvailable()) return Promise.resolve(false)
  let cleared = false
  writeQueue = writeQueue
    .catch(() => {})
    .then(async () => {
      const all = await readAll()
      const record = all[String(tabId)]
      if (!record) return
      if (batchId && isBatchRecord(record) && record.batchId !== batchId) return
      delete all[String(tabId)]
      await chrome.storage.session.set({ [SESSION_KEY]: all }).catch(() => {})
      cleared = true
    })
  return writeQueue.then(() => cleared)
}

/** Clears records for a tab that is actually gone (called from tabs.onRemoved). */
export function clearPickedForTab(tabId: number): Promise<void> {
  if (!Number.isInteger(tabId) || !storageAvailable()) return Promise.resolve()
  writeQueue = writeQueue
    .catch(() => {})
    .then(async () => {
      const all = await readAll()
      if (!(String(tabId) in all)) return
      delete all[String(tabId)]
      await chrome.storage.session.set({ [SESSION_KEY]: all }).catch(() => {})
    })
  return writeQueue
}

// --- Screenshot-editor overlay drafts ---------------------------------------

/** Validates the input to the screenshot editor overlay; `undefined` when unusable. */
export function sanitizeScreenshotDraft(
  raw: unknown,
  now = Date.now(),
): PickedScreenshotDraft | undefined {
  if (!isRecord(raw)) return undefined
  const id = typeof raw.id === 'string' ? raw.id.trim().slice(0, 100) : ''
  const batchId = typeof raw.batchId === 'string' ? raw.batchId.trim().slice(0, 100) : ''
  const sourceTabId = finiteNumber(raw.sourceTabId)
  const sourceWindowId = finiteNumber(raw.sourceWindowId)
  if (
    !id ||
    sourceTabId === undefined ||
    sourceWindowId === undefined ||
    !Number.isInteger(sourceTabId) ||
    !Number.isInteger(sourceWindowId)
  ) {
    return undefined
  }
  const sourceUrl = typeof raw.sourceUrl === 'string' ? raw.sourceUrl.slice(0, MAX_URL_CHARS) : ''
  const sourceTitle =
    typeof raw.sourceTitle === 'string' ? raw.sourceTitle.slice(0, MAX_TITLE_CHARS) : ''
  const imageRaw = isRecord(raw.image) ? raw.image : undefined
  const parsed = parseScreenshotDataUrl(imageRaw?.dataUrl)
  if (!parsed || parsed.bytes > MAX_DRAFT_IMAGE_BYTES) return undefined
  const width = finiteNumber(imageRaw?.width)
  const height = finiteNumber(imageRaw?.height)
  if (!width || !height || !Number.isInteger(width) || !Number.isInteger(height)) return undefined
  if (width <= 0 || height <= 0 || Math.max(width, height) > MAX_IMAGE_DIMENSION) return undefined
  const viewportRaw = isRecord(raw.viewport) ? raw.viewport : undefined
  const viewportWidth = finiteNumber(viewportRaw?.width)
  const viewportHeight = finiteNumber(viewportRaw?.height)
  if (!viewportWidth || !viewportHeight) return undefined
  const elements = Array.isArray(raw.elements)
    ? raw.elements
        .slice(0, MAX_PICKED_ELEMENTS)
        .map((entry) => sanitizePickedElement(entry, now))
        .filter((entry): entry is PickedElement => entry !== undefined)
    : []
  return {
    id,
    batchId,
    sourceTabId,
    sourceWindowId,
    sourceUrl,
    sourceTitle,
    locale: raw.locale === 'zh' ? 'zh' : 'en',
    createdAt: finiteNumber(raw.createdAt) ?? now,
    image: { dataUrl: parsed.dataUrl, width, height, mimeType: parsed.mimeType },
    viewport: { width: viewportWidth, height: viewportHeight },
    elements,
  }
}

/** Persists a new editor draft, evicting the oldest drafts past the cap. */
export function saveScreenshotDraft(raw: unknown): Promise<PickedScreenshotDraft | undefined> {
  if (!storageAvailable()) return Promise.resolve(undefined)
  const draft = sanitizeScreenshotDraft(raw)
  if (!draft) return Promise.resolve(undefined)
  let storedDraft: PickedScreenshotDraft | undefined
  writeQueue = writeQueue
    .catch(() => {})
    .then(async () => {
      const drafts = await readDrafts()
      drafts[draft.id] = draft
      const keys = Object.keys(drafts)
      if (keys.length > MAX_DRAFTS) {
        keys
          .sort((a, b) => (drafts[a]?.createdAt ?? 0) - (drafts[b]?.createdAt ?? 0))
          .slice(0, keys.length - MAX_DRAFTS)
          .forEach((key) => delete drafts[key])
      }
      await chrome.storage.session.set({ [DRAFTS_KEY]: drafts }).catch(() => {})
      storedDraft = draft
    })
  return writeQueue.then(() => storedDraft)
}

export async function getScreenshotDraft(
  draftId: string,
): Promise<PickedScreenshotDraft | undefined> {
  if (!draftId || !storageAvailable()) return undefined
  const drafts = await readDrafts()
  return drafts[draftId]
}

export function deleteScreenshotDraft(draftId: string): Promise<void> {
  if (!draftId || !storageAvailable()) return Promise.resolve()
  writeQueue = writeQueue
    .catch(() => {})
    .then(async () => {
      const drafts = await readDrafts()
      if (!(draftId in drafts)) return
      delete drafts[draftId]
      await chrome.storage.session.set({ [DRAFTS_KEY]: drafts }).catch(() => {})
    })
  return writeQueue
}

/** Drops drafts whose source tab went away, so abandoned captures do not linger. */
export function clearScreenshotDraftsForSourceTab(sourceTabId: number): Promise<void> {
  if (!Number.isInteger(sourceTabId) || !storageAvailable()) return Promise.resolve()
  writeQueue = writeQueue
    .catch(() => {})
    .then(async () => {
      const drafts = await readDrafts()
      let changed = false
      for (const [id, draft] of Object.entries(drafts)) {
        if (draft.sourceTabId === sourceTabId) {
          delete drafts[id]
          changed = true
        }
      }
      if (changed) await chrome.storage.session.set({ [DRAFTS_KEY]: drafts }).catch(() => {})
    })
  return writeQueue
}

/** Test helper: drops the pending write chain. */
export function _resetPickedElementWritesForTests(): void {
  writeQueue = Promise.resolve()
}

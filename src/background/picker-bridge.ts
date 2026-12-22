/**
 * Element picker bridge (service worker).
 *
 * The editor popup requests element picking on the user's active tab; this
 * script injects the picker into that tab and resolves the start/verify call.
 *
 * Result messages (`picker:result` / `picker:cancel`) are sent by the injected
 * picker via chrome.runtime.sendMessage. Because the picker runs in an
 * injected (content-script-like) isolated world, those messages are delivered
 * directly to every extension page — including the editor popup, which listens
 * for its own pickerId — so the background does NOT need to relay them (and
 * re-sending would re-enter the message listener). We simply acknowledge them.
 *
 * `picker:selection` (copy mode) is different: it carries what the user picked
 * so the local agent can act on it, and only the worker keeps that record
 * (per sender tab, see `element-selection-store`).
 *
 * @module background/picker-bridge
 */

import { startPicker } from '../inpage/element-picker'
import { isInjectablePage } from '../lib/pages'
import { resolveAutomationTab } from './driver'
import { normalScopeFromWindowId, type ScopeWindow } from './automation-scope'
import {
  clearPickedBatch,
  deleteScreenshotDraft,
  getPickedBatch,
  getScreenshotDraft,
  rememberPickedBatch,
  rememberPickedElement,
  rememberPickedElements,
  savePickedScreenshot,
  saveScreenshotDraft,
} from './element-selection-store'
import { captureVisiblePage } from './capture'
import { prepareScreenshotImage } from './screenshot-image'
import { getSettings } from '../lib/storage'
import { effectiveLocale } from '../lib/i18n'
import { MAX_IMAGE_DIMENSION } from '../lib/picked-context'
import type { PickedBatch, PickedScreenshotDraft, PickedScreenshotSave } from '../lib/messages'

export interface PickerStartMessage {
  type: 'picker:start'
  pickerId: string
  findBy?: 'cssSelector' | 'xpath' | 'text'
  multiple?: boolean
  /** Editor UI locale, so the picker's own copy matches the panel that opened it. */
  locale?: 'en' | 'zh'
  /**
   * Explicit target window (the editor's host window). When present, the
   * picker resolves its tab INSIDE that window instead of the global chain.
   */
  windowId?: number
}
export interface PickerVerifyMessage {
  type: 'picker:verify'
  pickerId: string
  selector: string
  findBy?: 'cssSelector' | 'xpath' | 'text'
  locale?: 'en' | 'zh'
  /** See PickerStartMessage.windowId. */
  windowId?: number
}

/** Discriminated result of attempting to handle a message. */
export type PickerHandleResult =
  | { handled: false }
  | {
      handled: true
      response: { ok: boolean; error?: string; draft?: PickedScreenshotDraft; batch?: PickedBatch }
    }

/** Inject the picker into the active http(s) tab. */
async function injectPicker(args: {
  pickerId: string
  mode: 'select' | 'verify'
  findBy?: 'cssSelector' | 'xpath' | 'text'
  selector?: string
  multiple?: boolean
  locale?: 'en' | 'zh'
  windowId?: number
}): Promise<{ ok: boolean; error?: string }> {
  // Resolve the tab the user is actually automating, not the focused window's
  // active tab. The picker is launched from the standalone editor — a
  // chrome-extension:// popup — where `{active:true,lastFocusedWindow:true}`
  // returns the editor tab itself, which cannot be injected. With the editor's
  // host window the resolution stays INSIDE that window; otherwise
  // resolveAutomationTab falls back to the legacy global chain.
  const scope: ScopeWindow | undefined =
    args.windowId === undefined
      ? undefined
      : await normalScopeFromWindowId(args.windowId).catch(() => undefined)
  const tab = await resolveAutomationTab(undefined, scope).catch(() => undefined)
  if (!tab || typeof tab.id !== 'number' || !isInjectablePage(tab.url)) {
    return {
      ok: false,
      error:
        '没有可拾取元素的网页：请先在普通 http(s) 网页标签页上使用拾取（不能在扩展弹窗 / chrome:// 页面上拾取）。',
    }
  }

  // Bring the target page to the foreground BEFORE injecting: the picker UI is
  // injected into that tab, but the click came from the standalone editor popup
  // (a separate window). Without focusing the page the picker card opens on a
  // background window the user never sees — the editor just looks stuck. This
  // mirrors Automa, which switches you to the automating tab to pick.
  try {
    if (typeof tab.windowId === 'number') {
      await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {})
    }
    await chrome.tabs.update(tab.id, { active: true }).catch(() => {})
  } catch {
    /* focusing is best-effort; injection still proceeds */
  }

  try {
    // Top frame only: the picker card + overlay live in the main document.
    // Injecting every frame risks the whole call rejecting if any cross-origin
    // (e.g. about:blank / restricted) iframe throws, which would also strand the
    // editor's spinner.
    await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: false },
      func: startPicker as unknown as (...args: unknown[]) => void,
      args: [args],
    })
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    return { ok: false, error: `无法在该页面启动元素拾取：${msg}` }
  }
  return { ok: true }
}

/**
 * Handle a runtime message for the picker protocol. Returns a discriminated
 * result so the single background listener can route exactly one response.
 */
export async function handlePickerMessage(
  message: unknown,
  senderTab?: chrome.tabs.Tab,
): Promise<PickerHandleResult> {
  const senderTabId = senderTab?.id
  const msg = message as
    | PickerStartMessage
    | PickerVerifyMessage
    | { type: 'picker:result' | 'picker:cancel' }
    | { type: 'picker:selection'; selection?: unknown; selections?: unknown }
    | { type: 'picker:context'; batch?: unknown; preserveScreenshot?: unknown }
    | { type: 'picker:clear'; batchId?: string }
    | { type: 'picker:getContext' }
    | {
        type: 'picker:capture'
        batchId?: string
        useExistingBatch?: unknown
        viewport?: { width?: unknown; height?: unknown }
      }
    | { type: 'annotator.getDraft'; draftId?: string }
    | { type: 'annotator.save'; draftId?: string; save?: PickedScreenshotSave }
    | { type: 'annotator.cancel'; draftId?: string }

  if (msg.type === 'picker:start') {
    const response = await injectPicker({
      pickerId: msg.pickerId,
      mode: 'select',
      findBy: msg.findBy,
      multiple: msg.multiple,
      locale: msg.locale,
      windowId: msg.windowId,
    })
    return { handled: true, response }
  }

  if (msg.type === 'picker:verify') {
    const response = await injectPicker({
      pickerId: msg.pickerId,
      mode: 'verify',
      selector: msg.selector,
      findBy: msg.findBy ?? 'cssSelector',
      locale: msg.locale,
      windowId: msg.windowId,
    })
    return { handled: true, response }
  }

  if (msg.type === 'picker:selection') {
    // The sender tab is the only tab this record belongs to. A message with no
    // sender tab (e.g. from an extension page) cannot be keyed, so it is
    // acknowledged and dropped.
    if (typeof senderTabId === 'number') {
      if (Array.isArray(msg.selections)) {
        await rememberPickedElements(senderTabId, msg.selections)
      } else {
        await rememberPickedElement(senderTabId, msg.selection)
      }
      // Copy-mode picks are not annotation marks; clear the persistent layer.
      broadcastMarks(senderTabId, [])
    }
    return { handled: true, response: { ok: true } }
  }

  if (msg.type === 'picker:context') {
    if (typeof senderTabId === 'number') {
      await rememberPickedBatch(senderTabId, msg.batch, {
        preserveScreenshot: msg.preserveScreenshot === true,
      })
      const stored = await getPickedBatch(senderTabId)
      broadcastMarks(senderTabId, stored?.elements ?? [])
    }
    return { handled: true, response: { ok: true } }
  }

  if (msg.type === 'picker:clear') {
    if (typeof senderTabId === 'number') {
      await clearPickedBatch(senderTabId, typeof msg.batchId === 'string' ? msg.batchId : undefined)
      broadcastMarks(senderTabId, [])
    }
    return { handled: true, response: { ok: true } }
  }

  if (msg.type === 'picker:getContext') {
    const batch = typeof senderTabId === 'number' ? await getPickedBatch(senderTabId) : undefined
    // Only real marked batches can be resumed. A legacy copy-mode pick is
    // wrapped as `legacy-<tab>` for MCP reads but is not a mark session.
    const resumable = batch && !batch.batchId.startsWith('legacy-') ? batch : undefined
    return { handled: true, response: { ok: true, ...(resumable ? { batch: resumable } : {}) } }
  }

  if (msg.type === 'picker:capture') {
    return { handled: true, response: await captureAndOpenEditor(msg, senderTab) }
  }

  if (msg.type === 'annotator.getDraft') {
    const draft = await getScreenshotDraft(typeof msg.draftId === 'string' ? msg.draftId : '')
    return draft
      ? { handled: true, response: { ok: true, draft } }
      : {
          handled: true,
          response: { ok: false, error: 'This screenshot draft is no longer available.' },
        }
  }

  if (msg.type === 'annotator.save') {
    const draftId = typeof msg.draftId === 'string' ? msg.draftId : ''
    const draft = await getScreenshotDraft(draftId)
    if (!draft) {
      return {
        handled: true,
        response: { ok: false, error: 'This screenshot draft is no longer available.' },
      }
    }
    const saved = await savePickedScreenshot(draft.sourceTabId, draft.batchId, msg.save, {
      url: draft.sourceUrl,
      title: draft.sourceTitle,
    })
    if (!saved) {
      return {
        handled: true,
        response: {
          ok: false,
          error:
            'The marked selection was replaced before this screenshot was saved. Capture again.',
        },
      }
    }
    if (typeof draft.sourceTabId === 'number') {
      const updated = await getPickedBatch(draft.sourceTabId)
      broadcastMarks(draft.sourceTabId, updated?.elements ?? [])
    }
    await deleteScreenshotDraft(draftId)
    return { handled: true, response: { ok: true } }
  }

  if (msg.type === 'annotator.cancel') {
    await deleteScreenshotDraft(typeof msg.draftId === 'string' ? msg.draftId : '')
    return { handled: true, response: { ok: true } }
  }

  if (msg.type === 'picker:result' || msg.type === 'picker:cancel') {
    // Acknowledged for the page sender; the editor receives this message
    // directly via its own onMessage listener.
    return { handled: true, response: { ok: true } }
  }

  return { handled: false }
}

function newId(prefix: string): string {
  const uuid =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`
  return `${prefix}-${uuid}`
}

/** Push the tab's current marks to the page-level annotation layer. */
function broadcastMarks(tabId: number, elements: PickedBatch['elements']): void {
  if (typeof tabId !== 'number') return
  void chrome.tabs
    .sendMessage(tabId, { type: 'elementPicker.marks', marks: elements }, { frameId: 0 })
    .catch(() => {
      /* the page may have navigated or the overlay closed */
    })
}

/** Ask the source tab's content script to mount the screenshot editor overlay. */
async function openOverlay(
  tabId: number,
  draftId: string,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const response = (await chrome.tabs.sendMessage(
      tabId,
      { type: 'annotator.open', draftId },
      { frameId: 0 },
    )) as { ok?: boolean; error?: string } | undefined
    if (response?.ok !== true) {
      return {
        ok: false,
        error: response?.error ?? 'The screenshot editor overlay did not open.',
      }
    }
    return { ok: true }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      ok: false,
      error: `Could not open the screenshot editor in this tab: ${message}. Reload the page and try again.`,
    }
  }
}

/**
 * Captures the source tab's visible viewport and opens the editor overlay there.
 * The picker has already hidden its own UI; the worker verifies the tab is
 * still active before `captureVisibleTab` so a fast tab switch cannot put a
 * different page's pixels next to these marks.
 */
async function captureAndOpenEditor(
  msg: {
    batchId?: string
    useExistingBatch?: unknown
    viewport?: { width?: unknown; height?: unknown }
  },
  senderTab?: chrome.tabs.Tab,
): Promise<{ ok: boolean; error?: string }> {
  if (!senderTab || typeof senderTab.id !== 'number' || typeof senderTab.windowId !== 'number') {
    return { ok: false, error: 'No source tab to capture.' }
  }
  const viewportWidth = msg.viewport?.width
  const viewportHeight = msg.viewport?.height
  if (
    typeof viewportWidth !== 'number' ||
    typeof viewportHeight !== 'number' ||
    !Number.isFinite(viewportWidth) ||
    !Number.isFinite(viewportHeight) ||
    viewportWidth <= 0 ||
    viewportHeight <= 0
  ) {
    return { ok: false, error: 'The page viewport size is unavailable.' }
  }

  const tab = await chrome.tabs.get(senderTab.id).catch(() => undefined)
  if (!tab || tab.active === false) {
    return {
      ok: false,
      error: 'The tab is no longer active — switch back to the page and try again.',
    }
  }
  if (typeof tab.id !== 'number' || typeof tab.windowId !== 'number') {
    return { ok: false, error: 'The tab is no longer available.' }
  }

  const requestedBatchId = typeof msg.batchId === 'string' ? msg.batchId : ''
  let batch: PickedBatch | undefined
  if (requestedBatchId) {
    batch = await getPickedBatch(tab.id)
    if (!batch || batch.batchId !== requestedBatchId) {
      return {
        ok: false,
        error: 'The marked selection changed while capturing — try the screenshot again.',
      }
    }
  } else if (msg.useExistingBatch === true) {
    // Direct capture from the crosshair: keep the tab's marks (and batch
    // identity) as long as they belong to the page being captured. A batch
    // left over from another URL is stale marks, so drop it and capture with
    // an empty context instead of leaking old selectors into this screenshot.
    // `getPickedBatch` also wraps a legacy copy-mode selection as `legacy-<tab>`;
    // that shape cannot be updated by the editor's save, so it is not reusable.
    const existing = await getPickedBatch(tab.id)
    if (existing && existing.url === (tab.url ?? '') && !existing.batchId.startsWith('legacy-')) {
      batch = existing
    } else {
      await clearPickedBatch(tab.id)
      broadcastMarks(tab.id, [])
    }
  } else {
    // A screenshot with no marks is a fresh context: a batch left from an
    // older picker session must not silently ride along in the editor.
    await clearPickedBatch(tab.id)
    broadcastMarks(tab.id, [])
  }
  const batchId = batch?.batchId ?? (requestedBatchId || newId('batch'))
  const elements = batch?.elements ?? []

  const shot = await captureVisiblePage(
    { windowId: tab.windowId },
    { format: 'jpeg', quality: 92, tab, requireActiveTab: true },
  )
  if (!shot.ok) return { ok: false, error: shot.error }

  const image = await prepareScreenshotImage(shot.dataUrl, MAX_IMAGE_DIMENSION)
  if (!image) {
    return {
      ok: false,
      error: 'Could not prepare the captured screenshot for editing. Try again.',
    }
  }

  const settings = await getSettings().catch(() => undefined)
  const locale = settings
    ? effectiveLocale(settings.locale, navigator.language) === 'zh-CN'
      ? 'zh'
      : 'en'
    : 'en'
  const draft: PickedScreenshotDraft = {
    id: newId('shot'),
    batchId,
    sourceTabId: tab.id,
    sourceWindowId: tab.windowId,
    sourceUrl: batch?.url ?? tab.url ?? '',
    sourceTitle: batch?.title ?? tab.title ?? '',
    locale,
    createdAt: Date.now(),
    image,
    viewport: { width: viewportWidth, height: viewportHeight },
    elements,
  }
  const stored = await saveScreenshotDraft(draft)
  if (!stored) return { ok: false, error: 'Could not keep the screenshot draft for editing.' }

  const opened = await openOverlay(tab.id, draft.id)
  if (!opened.ok) {
    await deleteScreenshotDraft(draft.id)
    return { ok: false, error: opened.error ?? 'Could not open the screenshot editor.' }
  }
  return { ok: true }
}

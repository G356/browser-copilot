/**
 * Message bridge between the screenshot editor overlay and the background worker.
 *
 * The worker owns the draft: the editor asks for it with `annotator.getDraft`,
 * commits with `annotator.save`, and discards with `annotator.cancel`. Every
 * response is validated here so a malformed or missing reply becomes a visible
 * error instead of a half-initialized editor.
 *
 * @module annotator/bridge
 */

import type { AnnotatorMessage, PickedScreenshotDraft, PickedScreenshotSave } from '../lib/messages'

/** Reply to `annotator.save` / `annotator.cancel`. */
export type AnnotatorAck = { ok: true } | { ok: false; error?: string }

/** Reply to `annotator.getDraft`. */
export type AnnotatorDraftResult =
  { ok: true; draft: PickedScreenshotDraft } | { ok: false; error?: string }

/** Narrow transport used by the app; tests inject a fake implementation. */
export interface AnnotatorBridge {
  getDraft(draftId: string): Promise<AnnotatorDraftResult>
  save(draftId: string, save: PickedScreenshotSave): Promise<AnnotatorAck>
  cancel(draftId: string): Promise<AnnotatorAck>
  /** Writes the flattened annotated image to the system clipboard. */
  copyImage(dataUrl: string): Promise<AnnotatorAck>
}

/** Reads the draft id handed to the editor (`?draftId=…`). */
export function readDraftId(search: string): string | null {
  const value = new URLSearchParams(search).get('draftId')
  const trimmed = value?.trim() ?? ''
  return trimmed.length > 0 ? trimmed : null
}

function errorDetail(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed.slice(0, 300) : undefined
}

function isDraftShape(value: unknown): value is PickedScreenshotDraft {
  if (!value || typeof value !== 'object') return false
  const draft = value as Record<string, unknown>
  const image = draft.image as Record<string, unknown> | undefined
  const viewport = draft.viewport as Record<string, unknown> | undefined
  return (
    typeof draft.id === 'string' &&
    draft.id.length > 0 &&
    typeof image?.dataUrl === 'string' &&
    image.dataUrl.startsWith('data:image/') &&
    typeof image.width === 'number' &&
    image.width > 0 &&
    typeof image.height === 'number' &&
    image.height > 0 &&
    typeof viewport?.width === 'number' &&
    typeof viewport?.height === 'number' &&
    Array.isArray(draft.elements)
  )
}

/** Validates an `annotator.getDraft` reply before the editor trusts it. */
export function parseDraftResponse(value: unknown): AnnotatorDraftResult {
  if (!value || typeof value !== 'object') return { ok: false }
  const record = value as Record<string, unknown>
  if (record.ok !== true) {
    const error = errorDetail(record.error)
    return error === undefined ? { ok: false } : { ok: false, error }
  }
  if (!isDraftShape(record.draft)) return { ok: false }
  return { ok: true, draft: record.draft }
}

/** Validates an ack for save/cancel. */
export function parseAckResponse(value: unknown): AnnotatorAck {
  if (!value || typeof value !== 'object') return { ok: false }
  const record = value as Record<string, unknown>
  if (record.ok === true) return { ok: true }
  const error = errorDetail(record.error)
  return error === undefined ? { ok: false } : { ok: false, error }
}

async function sendAnnotatorMessage(message: AnnotatorMessage): Promise<unknown> {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
    throw new Error('Extension messaging is unavailable.')
  }
  return chrome.runtime.sendMessage<AnnotatorMessage, unknown>(message)
}

function transportError(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : 'The background worker did not reply.'
}

/** The real bridge: one request/response round trip per action. */
export const chromeAnnotatorBridge: AnnotatorBridge = {
  async getDraft(draftId) {
    try {
      return parseDraftResponse(await sendAnnotatorMessage({ type: 'annotator.getDraft', draftId }))
    } catch (error) {
      return { ok: false, error: transportError(error) }
    }
  },
  async save(draftId, save) {
    try {
      return parseAckResponse(await sendAnnotatorMessage({ type: 'annotator.save', draftId, save }))
    } catch (error) {
      return { ok: false, error: transportError(error) }
    }
  },
  async cancel(draftId) {
    try {
      return parseAckResponse(await sendAnnotatorMessage({ type: 'annotator.cancel', draftId }))
    } catch (error) {
      return { ok: false, error: transportError(error) }
    }
  },
  async copyImage(dataUrl) {
    // The Clipboard API only exposes image writes to secure contexts, and this
    // script runs in the page's context. The overlay warns before this path on
    // HTTP; on HTTPS the browser accepts it while the click's activation holds.
    if (
      typeof navigator === 'undefined' ||
      typeof navigator.clipboard?.write !== 'function' ||
      typeof ClipboardItem === 'undefined'
    ) {
      return { ok: false, error: 'Image clipboard writing is unavailable in this browser.' }
    }
    try {
      const blob = await (await fetch(dataUrl)).blob()
      const mimeType = blob.type === 'image/jpeg' ? 'image/jpeg' : 'image/png'
      await navigator.clipboard.write([new ClipboardItem({ [mimeType]: blob })])
      return { ok: true }
    } catch (error) {
      return { ok: false, error: transportError(error) }
    }
  },
}

/**
 * The external-MCP read of the user's latest marked batch.
 *
 * External assistants pull this when the user asks about what they marked;
 * the result carries a text block (selectors, labels, annotations) and, when
 * a screenshot exists, an image block with the annotated pixels. It never
 * calls the image model and never puts base64 in the text.
 *
 * @module background/selected-context
 */

import type { PickedBatch as MarkedBatch } from '../lib/messages'
import { parseScreenshotDataUrl, selectedContextText } from '../lib/picked-context'
import type { ScopeWindow } from './automation-scope'
import { getAllPickedBatches } from './element-selection-store'

export type SelectedContextContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: 'image/png' | 'image/jpeg' }

export type SelectedContextResult =
  { ok: true; content: SelectedContextContent[] } | { ok: false; error: string }

/**
 * Reads the newest marked batch among tabs currently open in the connection's
 * window. Active and background tabs are both eligible; a batch from a closed
 * tab is not served, because its selectors cannot target a live page.
 */
export async function readSelectedContext(scope?: ScopeWindow): Promise<SelectedContextResult> {
  if (typeof chrome === 'undefined' || !chrome.tabs?.query) {
    return { ok: false, error: 'The browser tabs are unavailable.' }
  }
  const tabs = await chrome.tabs.query(
    scope ? { windowId: scope.windowId } : { active: true, lastFocusedWindow: true },
  )
  const openTabIds = new Set(
    tabs.map((tab) => tab.id).filter((id): id is number => typeof id === 'number'),
  )
  const batches = await getAllPickedBatches()
  let latest: { tab: chrome.tabs.Tab; batch: MarkedBatch } | undefined
  for (const tab of tabs) {
    if (typeof tab.id !== 'number') continue
    const batch = batches[String(tab.id)]
    if (!batch) continue
    if (!latest || batch.updatedAt > latest.batch.updatedAt) latest = { tab, batch }
  }
  if (!latest || !openTabIds.has(latest.tab.id ?? -1)) {
    return {
      ok: false,
      error:
        'No marked elements or screenshot are available in this window. Ask the user to enable the element picker, mark the target(s), and save; then retry.',
    }
  }
  const { tab, batch } = latest
  const stale = typeof tab.url === 'string' && tab.url !== batch.url
  const content: SelectedContextContent[] = [
    { type: 'text', text: selectedContextText({ ...batch, batchId: batch.batchId }, stale) },
  ]
  if (batch.screenshot) {
    const parsed = parseScreenshotDataUrl(batch.screenshot.dataUrl)
    if (parsed) {
      const comma = parsed.dataUrl.indexOf(',')
      content.push({
        type: 'image',
        data: parsed.dataUrl.slice(comma + 1),
        mimeType: parsed.mimeType,
      })
    }
  }
  return { ok: true, content }
}

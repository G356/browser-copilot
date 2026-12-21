/**
 * Browser download for the flattened screenshot. Used by the editor's Download
 * action, which must keep the overlay open and never touch the MCP batch.
 *
 * @module annotator/download
 */

const DOWNLOAD_FILENAME = 'browser-copilot-screenshot'

/** Triggers a local file download of a data URL (PNG or JPEG). */
export function triggerImageDownload(dataUrl: string, mimeType: 'image/png' | 'image/jpeg'): void {
  const link = document.createElement('a')
  link.href = dataUrl
  link.download = `${DOWNLOAD_FILENAME}.${mimeType === 'image/jpeg' ? 'jpg' : 'png'}`
  link.rel = 'noopener'
  document.body.appendChild(link)
  link.click()
  link.remove()
}

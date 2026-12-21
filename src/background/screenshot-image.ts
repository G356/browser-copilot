/**
 * Turns a raw `captureVisibleTab` data URL into a bounded JPEG for the
 * temporary screenshot editor. Keeping the source at the viewport's aspect
 * ratio is what lets the editor map the picker's CSS-pixel boxes into image
 * pixels; the size cap keeps the draft inside the service worker's session
 * storage budget.
 *
 * @module background/screenshot-image
 */

/** Chrome's service worker exposes these; Firefox falls back through the same API names. */
export async function prepareScreenshotImage(
  rawDataUrl: string,
  maxDimension: number,
): Promise<{ dataUrl: string; width: number; height: number; mimeType: 'image/jpeg' } | undefined> {
  try {
    const blob = await (await fetch(rawDataUrl)).blob()
    const bitmap = await createImageBitmap(blob)
    const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height))
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = new OffscreenCanvas(width, height)
    const context = canvas.getContext('2d')
    if (!context) return undefined
    context.drawImage(bitmap, 0, 0, width, height)
    bitmap.close()
    const out = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 })
    return { dataUrl: await blobToDataUrl(out), width, height, mimeType: 'image/jpeg' }
  } catch {
    return undefined
  }
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  const chunk = 0x8000
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk))
  }
  return `data:${blob.type};base64,${btoa(binary)}`
}

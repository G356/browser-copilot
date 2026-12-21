/**
 * Decodes the draft screenshot data URL into something canvas can draw.
 *
 * The loader is injected into the app so tests never touch a real image
 * decoder; the default implementation uses an `Image` element.
 *
 * @module annotator/image
 */

export interface RasterImage {
  source: CanvasImageSource
  width: number
  height: number
}

export type ImageLoader = (
  dataUrl: string,
  expected: { width: number; height: number },
) => Promise<RasterImage>

/** Default loader: wait for the `<img>` to decode, then hand it to the renderer. */
export function loadImageElement(
  dataUrl: string,
  expected: { width: number; height: number },
): Promise<RasterImage> {
  return new Promise((resolve, reject) => {
    const element = new Image()
    element.decoding = 'async'
    element.onload = () => {
      resolve({
        source: element,
        width: element.naturalWidth || expected.width,
        height: element.naturalHeight || expected.height,
      })
    }
    element.onerror = () => reject(new Error('Could not decode the screenshot image.'))
    element.src = dataUrl
  })
}

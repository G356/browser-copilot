/**
 * Pointer helpers shared by the crop and annotation canvases: mapping client
 * coordinates into image pixels and capturing/releasing the pointer safely
 * (jsdom and synthetic events may lack an active pointer capture).
 *
 * @module annotator/pointer
 */

import { clamp, type Point, type Size } from './model'

/** Maps a viewport client point into logical canvas/image pixels. */
export function canvasPointFromClient(
  canvas: HTMLCanvasElement,
  canvasSize: Size,
  clientX: number,
  clientY: number,
): Point {
  const rect = canvas.getBoundingClientRect()
  const scaleX = rect.width > 0 ? canvasSize.width / rect.width : 1
  const scaleY = rect.height > 0 ? canvasSize.height / rect.height : 1
  return {
    x: clamp((clientX - rect.left) * scaleX, 0, canvasSize.width),
    y: clamp((clientY - rect.top) * scaleY, 0, canvasSize.height),
  }
}

export function capturePointer(canvas: HTMLCanvasElement, pointerId: number): void {
  try {
    if (typeof canvas.setPointerCapture === 'function') canvas.setPointerCapture(pointerId)
  } catch {
    // The pointer may already be gone (synthetic events); capture is optional.
  }
}

export function releasePointer(canvas: HTMLCanvasElement, pointerId: number): void {
  try {
    if (typeof canvas.releasePointerCapture === 'function') canvas.releasePointerCapture(pointerId)
  } catch {
    // Nothing to release when the browser already dropped the capture.
  }
}

/**
 * Measures an element's CSS box so the floating toolbar/badge can be placed
 * around the selection. Returns the fallback until a real size is available
 * (e.g. in jsdom, where layout is not computed).
 *
 * @module annotator/use-measured-size
 */

import { useLayoutEffect, useState, type RefObject } from 'react'
import type { Size } from './model'

export function useMeasuredSize<T extends HTMLElement>(
  ref: RefObject<T | null>,
  fallback: Size,
): Size {
  const [measured, setMeasured] = useState<Size | null>(null)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const measure = (): void => {
      const rect = element.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      setMeasured((previous) =>
        previous &&
        Math.abs(previous.width - rect.width) < 0.5 &&
        Math.abs(previous.height - rect.height) < 0.5
          ? previous
          : { width: rect.width, height: rect.height },
      )
    }
    measure()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure)
      return () => window.removeEventListener('resize', measure)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  })
  return measured ?? fallback
}

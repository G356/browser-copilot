/**
 * First step of the screenshot editor: frame the keep-area on the full
 * viewport capture. Dragging replaces the selection; "Use full viewport"
 * resets it. The crop is only committed when the user continues.
 *
 * @module annotator/CropStage
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { Crop } from 'lucide-react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import type { Messages } from '../lib/i18n'
import type { PickedBounds } from '../lib/messages'
import type { RasterImage } from './image'
import { cropFromDrag, fullImageCrop, isCropValid, type Point, type Size } from './model'
import { canvasPointFromClient, capturePointer, releasePointer } from './pointer'
import { renderCropScene } from './render'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from './ui'

export interface CropStageProps {
  t: Messages
  image: RasterImage
  crop: PickedBounds
  onCropChange: (crop: PickedBounds) => void
  onContinue: () => void
}

interface CropDrag {
  start: Point
  pointerId: number
}

export function CropStage({ t, image, crop, onCropChange, onContinue }: CropStageProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const dragRef = useRef<CropDrag | null>(null)
  const [dragRect, setDragRect] = useState<PickedBounds | null>(null)

  const imageSize = useMemo<Size>(
    () => ({ width: image.width, height: image.height }),
    [image.width, image.height],
  )
  const canvasWidth = Math.max(1, Math.round(image.width))
  const canvasHeight = Math.max(1, Math.round(image.height))
  const isValid = isCropValid(crop, imageSize)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    renderCropScene(ctx, { image, rect: dragRect ?? crop, dragging: dragRect !== null })
  }, [image, crop, dragRect])

  const pointFromEvent = (
    event: ReactPointerEvent<HTMLCanvasElement>,
    canvas: HTMLCanvasElement,
  ): Point => canvasPointFromClient(canvas, imageSize, event.clientX, event.clientY)

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (event.button !== 0) return
    const canvas = event.currentTarget
    dragRef.current = { start: pointFromEvent(event, canvas), pointerId: event.pointerId }
    setDragRect(null)
    capturePointer(canvas, event.pointerId)
  }

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    const drag = dragRef.current
    if (!drag) return
    const point = pointFromEvent(event, event.currentTarget)
    if (Math.hypot(point.x - drag.start.x, point.y - drag.start.y) < 2) return
    setDragRect(cropFromDrag(drag.start, point, imageSize))
  }

  const finishDrag = (event: ReactPointerEvent<HTMLCanvasElement>, cancelled: boolean): void => {
    const drag = dragRef.current
    if (!drag) return
    dragRef.current = null
    releasePointer(event.currentTarget, drag.pointerId)
    const point = pointFromEvent(event, event.currentTarget)
    const moved = Math.hypot(point.x - drag.start.x, point.y - drag.start.y) >= 2
    setDragRect(null)
    if (!cancelled && moved) onCropChange(cropFromDrag(drag.start, point, imageSize))
  }

  return (
    <main className="mx-auto flex w-full max-w-[1440px] flex-1 flex-col gap-4 px-5 py-5">
      <div className="flex flex-col gap-1">
        <h2 className="text-base font-semibold text-ink">{t.annotatorCropTitle}</h2>
        <p className="max-w-3xl text-sm leading-relaxed text-muted">{t.annotatorIntro}</p>
        <p className="text-[13px] leading-relaxed text-muted">{t.annotatorCropHint}</p>
      </div>

      <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-lg border border-border bg-sunken p-3">
        <div className="relative inline-block max-w-full align-top">
          <canvas
            ref={canvasRef}
            width={canvasWidth}
            height={canvasHeight}
            role="img"
            aria-label={t.annotatorCropTitle}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={(event) => finishDrag(event, false)}
            onPointerCancel={(event) => finishDrag(event, true)}
            className="block h-auto max-h-[calc(100vh-20rem)] w-auto max-w-full touch-none cursor-crosshair rounded-md bg-sunken select-none"
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => onCropChange(fullImageCrop(imageSize))}
          className={SECONDARY_BUTTON}
        >
          <Crop className="h-4 w-4" aria-hidden="true" />
          {t.annotatorUseFullViewport}
        </button>
        <span className="text-xs tabular-nums text-muted">
          {Math.round(crop.width)} × {Math.round(crop.height)}
        </span>
        {!isValid ? (
          <p role="alert" className="text-[13px] text-err">
            {t.annotatorCropTiny}
          </p>
        ) : null}
        <div className="ml-auto">
          <button type="button" onClick={onContinue} disabled={!isValid} className={PRIMARY_BUTTON}>
            {t.annotatorCropApply}
          </button>
        </div>
      </div>
    </main>
  )
}

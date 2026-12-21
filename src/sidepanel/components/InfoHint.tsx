/**
 * Info-icon trigger for a settings description.
 *
 * Settings cards used to print every description inline, which made the page
 * read as a wall of small print. This trigger keeps the copy out of the layout:
 * hovering it shows the description in a small floating panel, and clicking
 * pins the panel so the text can be read or selected without keeping the
 * pointer on the icon. Hover and click are one state; a click outside, a
 * second click, or Escape dismisses a pinned description.
 *
 * The panel is portaled and fixed-positioned so the settings pane's scroll
 * container cannot clip it. It follows the trigger while the pane scrolls or
 * the window resizes, flips above the icon when there is no room below, and
 * scrolls inside itself if the description is taller than the viewport.
 *
 * @module sidepanel/components/InfoHint
 */
import { Info } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useT } from '../i18n'

const GAP = 6
const VIEWPORT_MARGIN = 8
const POPOVER_WIDTH = 288
const POPOVER_MAX_HEIGHT = 320
/** Long enough to move the pointer from the icon into the floating panel. */
const HOVER_CLOSE_DELAY_MS = 120

interface Placement {
  left: number
  width: number
  top?: number
  bottom?: number
  maxHeight: number
}

export default function InfoHint({
  topic,
  children,
  className,
}: {
  /** Visible name of the setting, used in the trigger's accessible label. */
  topic: string
  /** Description shown in the popover. */
  children: ReactNode
  /** Layout-only extras for a host row, e.g. `self-center` inside `.actions`. */
  className?: string
}): React.ReactElement {
  const t = useT()
  const [hovered, setHovered] = useState(false)
  const [pinned, setPinned] = useState(false)
  const [placement, setPlacement] = useState<Placement | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const closeTimerRef = useRef<number | null>(null)
  const popoverId = useId()
  const open = hovered || pinned

  const cancelClose = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }, [])

  const closeLater = useCallback(() => {
    cancelClose()
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null
      setHovered(false)
    }, HOVER_CLOSE_DELAY_MS)
  }, [cancelClose])

  const place = useCallback(() => {
    const trigger = triggerRef.current
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    const viewportWidth = window.innerWidth
    const viewportHeight = window.innerHeight
    const width = Math.min(POPOVER_WIDTH, viewportWidth - VIEWPORT_MARGIN * 2)
    const left = Math.max(
      VIEWPORT_MARGIN,
      Math.min(rect.left + rect.width / 2 - width / 2, viewportWidth - width - VIEWPORT_MARGIN),
    )
    const roomBelow = viewportHeight - rect.bottom - GAP - VIEWPORT_MARGIN
    const roomAbove = rect.top - GAP - VIEWPORT_MARGIN
    const placeBelow = roomBelow >= 140 || roomBelow >= roomAbove
    const room = Math.max(0, placeBelow ? roomBelow : roomAbove)
    const maxHeight = Math.max(60, Math.min(room, POPOVER_MAX_HEIGHT))
    if (placeBelow) {
      setPlacement({ left, width, top: rect.bottom + GAP, maxHeight })
    } else {
      setPlacement({
        left,
        width,
        bottom: viewportHeight - rect.top + GAP,
        maxHeight,
      })
    }
  }, [])

  // Follow the trigger while open. Scroll listens in the capture phase because
  // the settings pane's own scroll events do not bubble to the window.
  useEffect(() => {
    if (!open) return
    place()
    const onResize = (): void => place()
    const onScroll = (): void => place()
    window.addEventListener('resize', onResize)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('resize', onResize)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [open, place])

  // Dismiss a pinned (or hovering) description on Escape or an outside press.
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      setPinned(false)
      setHovered(false)
      cancelClose()
    }
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) return
      setPinned(false)
      setHovered(false)
      cancelClose()
    }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [open, cancelClose])

  useEffect(
    () => () => {
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current)
    },
    [],
  )

  const show = useCallback(() => {
    cancelClose()
    place()
    setHovered(true)
  }, [cancelClose, place])

  const hideLater = useCallback(() => {
    closeLater()
  }, [closeLater])

  const togglePinned = (): void => {
    cancelClose()
    place()
    if (pinned) {
      setPinned(false)
      setHovered(false)
    } else {
      setPinned(true)
    }
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={t.settingsHelpButton({ topic })}
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        aria-describedby={open ? popoverId : undefined}
        className={`inline-flex h-5! w-5! shrink-0 cursor-pointer items-center justify-center rounded-full! border-0! bg-transparent! p-0! text-faint! transition-colors hover:bg-hover! hover:text-accent! focus-visible:text-accent! focus-visible:outline-2! focus-visible:outline-offset-1! focus-visible:outline-accent! ${className ?? ''}`}
        onClick={togglePinned}
        onMouseEnter={show}
        onMouseLeave={hideLater}
      >
        <Info aria-hidden="true" size={14} />
      </button>
      {open &&
        placement &&
        createPortal(
          <div
            ref={popoverRef}
            id={popoverId}
            role="tooltip"
            style={{
              left: placement.left,
              width: placement.width,
              top: placement.top,
              bottom: placement.bottom,
              maxHeight: placement.maxHeight,
            }}
            className="fixed z-[1100] overflow-y-auto rounded-lg border border-border bg-panel-2 px-3 py-2 text-[11.5px] leading-relaxed break-words text-ink shadow-xl [&_p+p]:mt-1.5 [&_p]:m-0"
            onMouseEnter={show}
            onMouseLeave={hideLater}
          >
            {children}
          </div>,
          document.body,
        )}
    </>
  )
}

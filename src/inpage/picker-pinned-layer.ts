/**
 * Page-level pinned screenshot preview.
 *
 * Pinning from the screenshot editor saves the image to the MCP batch and
 * closes the editor; this layer keeps a draggable card on the page so the user
 * can see what was pinned. The image is always shown at its natural pixel size
 * with its intrinsic aspect ratio and is never scaled down — a capture whose
 * natural size exceeds the viewport overflows it and can be dragged instead.
 * One card at a time — a new pin replaces the old image. Clicking the card
 * opens an enlarged preview; the card and preview are hidden while the picker,
 * editor or a capture is active so they never end up in a screenshot.
 *
 * The card is deliberately not persisted: a page refresh removes the visual
 * card while the saved screenshot stays in the worker's session batch.
 *
 * @module inpage/picker-pinned-layer
 */

import { messagesFor } from '../lib/i18n'

export const PICKER_PINNED_LAYER_HOST_ID = 'bc-picker-pinned-layer'

const CARD_MARGIN = 16
const CARD_FALLBACK_WIDTH = 280
const CARD_FALLBACK_HEIGHT = 220
const DRAG_THRESHOLD_PX = 6

const CLOSE_ICON =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>'

type PickerLocale = 'en' | 'zh'

export interface PickerPinnedLayerOptions {
  /** Tailwind CSS already scoped for a shadow root (`:root` → `:host`). */
  uiCss: string
  getLocale: () => PickerLocale
  /**
   * Fired when the enlarged preview opens or closes. The launcher hides its
   * crosshair and hover menu while it is open (and restores them on close), so
   * the modal backdrop is what receives every click.
   */
  onEnlargedChange?: (open: boolean) => void
}

export interface PickerPinnedLayer {
  /** Replaces the current pinned image. Shows immediately when the layer is visible. */
  pin: (imageDataUrl: string) => void
  show: () => void
  hide: () => void
  /** Closes the enlarged preview only; the card stays. */
  closeEnlarged: () => void
  isVisible: () => boolean
  hasPin: () => boolean
  destroy: () => void
}

/** Owns the pinned-card host for one launcher instance. */
export function createPickerPinnedLayer(options: PickerPinnedLayerOptions): PickerPinnedLayer {
  let host: HTMLDivElement | null = null
  let root: HTMLDivElement | null = null
  let card: HTMLDivElement | null = null
  let cardImage: HTMLImageElement | null = null
  let expandButton: HTMLButtonElement | null = null
  let closeButton: HTMLButtonElement | null = null
  let viewer: HTMLDivElement | null = null
  let viewerImage: HTMLImageElement | null = null
  let viewerClose: HTMLButtonElement | null = null

  let imageDataUrl: string | null = null
  let visible = false
  let enlargedOpen = false
  /** User-dragged card origin; null means "default top-right". */
  let cardOffset: { left: number; top: number } | null = null
  let dragPointerId: number | null = null
  let dragStart = { x: 0, y: 0 }
  let dragOrigin: { left: number; top: number } | null = null
  let dragged = false
  /** A drag ends with a click; swallow that one click so it does not enlarge. */
  let suppressClick = false
  let windowBound = false

  const messages = () => messagesFor(options.getLocale() === 'zh' ? 'zh-CN' : 'en')

  const applyLabels = (): void => {
    const t = messages()
    if (card) card.setAttribute('aria-label', t.elementPickerPinnedLabel)
    if (expandButton) {
      expandButton.setAttribute('aria-label', t.elementPickerPinnedExpand)
      expandButton.title = t.elementPickerPinnedExpand
    }
    if (closeButton) {
      closeButton.setAttribute('aria-label', t.elementPickerPinnedClose)
      closeButton.title = t.elementPickerPinnedClose
    }
    if (viewer) viewer.setAttribute('aria-label', t.elementPickerPinnedLabel)
    if (viewerClose) {
      viewerClose.setAttribute('aria-label', t.elementPickerPinnedPreviewClose)
      viewerClose.title = t.elementPickerPinnedPreviewClose
    }
  }

  const renderVisibility = (): void => {
    const hasImage = imageDataUrl !== null
    const showCard = visible && hasImage && !enlargedOpen
    const showViewer = visible && hasImage && enlargedOpen
    if (host) host.style.display = showCard || showViewer ? 'block' : 'none'
    if (root) root.style.display = showCard ? 'block' : 'none'
    if (card) card.style.display = showCard ? 'block' : 'none'
    if (viewer) viewer.style.display = showViewer ? 'flex' : 'none'
  }

  const cardSize = (): { width: number; height: number } => ({
    width: cardImage?.naturalWidth || card?.offsetWidth || CARD_FALLBACK_WIDTH,
    height: cardImage?.naturalHeight || card?.offsetHeight || CARD_FALLBACK_HEIGHT,
  })

  /**
   * Keeps the card inside the viewport when it fits. A card larger than the
   * viewport may overflow it (the image is never shrunk), but its origin stays
   * between "right/bottom edge at the margin" and the left/top margin so any
   * part of the image can be dragged into view.
   */
  const clampCardPosition = (
    left: number,
    top: number,
    size: { width: number; height: number },
  ): { left: number; top: number } => {
    const axis = (value: number, extent: number, viewportExtent: number): number => {
      const farEdge = viewportExtent - extent - CARD_MARGIN
      if (farEdge < CARD_MARGIN) return Math.min(Math.max(value, farEdge), CARD_MARGIN)
      return Math.min(Math.max(value, CARD_MARGIN), farEdge)
    }
    return {
      left: axis(left, size.width, window.innerWidth),
      top: axis(top, size.height, window.innerHeight),
    }
  }

  const placeCard = (): void => {
    if (!card) return
    const size = cardSize()
    const viewport = { width: window.innerWidth, height: window.innerHeight }
    const defaultLeft =
      size.width + CARD_MARGIN * 2 <= viewport.width
        ? viewport.width - size.width - CARD_MARGIN
        : CARD_MARGIN
    const preferredLeft = cardOffset ? cardOffset.left : defaultLeft
    const preferredTop = cardOffset ? cardOffset.top : CARD_MARGIN
    const placed = clampCardPosition(preferredLeft, preferredTop, size)
    card.style.left = `${placed.left}px`
    card.style.top = `${placed.top}px`
    if (cardOffset) cardOffset = { left: placed.left, top: placed.top }
  }

  const closeEnlarged = (restoreFocus = true): void => {
    if (!enlargedOpen) return
    enlargedOpen = false
    renderVisibility()
    options.onEnlargedChange?.(false)
    if (restoreFocus && visible && expandButton?.isConnected) {
      expandButton.focus({ preventScroll: true })
    }
  }

  const openEnlarged = (): void => {
    if (!visible || !imageDataUrl || !viewer || enlargedOpen) return
    applyLabels()
    enlargedOpen = true
    renderVisibility()
    options.onEnlargedChange?.(true)
    viewerClose?.focus({ preventScroll: true })
  }

  const closeCard = (): void => {
    closeEnlarged(false)
    imageDataUrl = null
    cardImage?.removeAttribute('src')
    viewerImage?.removeAttribute('src')
    renderVisibility()
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || !enlargedOpen) return
    event.preventDefault()
    event.stopPropagation()
    closeEnlarged()
  }

  const onResize = (): void => {
    if (visible && !enlargedOpen) placeCard()
  }

  const onWindowPointerMove = (event: PointerEvent): void => {
    if (dragPointerId === null || event.pointerId !== dragPointerId) return
    if (!dragOrigin || !card) return
    const dx = event.clientX - dragStart.x
    const dy = event.clientY - dragStart.y
    if (!dragged && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return
    dragged = true
    event.preventDefault()
    event.stopPropagation()
    const size = cardSize()
    const placed = clampCardPosition(dragOrigin.left + dx, dragOrigin.top + dy, size)
    card.style.left = `${placed.left}px`
    card.style.top = `${placed.top}px`
    cardOffset = { left: placed.left, top: placed.top }
  }

  const endDrag = (event: PointerEvent, isCancel: boolean): void => {
    if (dragPointerId === null || event.pointerId !== dragPointerId) return
    dragPointerId = null
    dragOrigin = null
    if (dragged) {
      dragged = false
      placeCard()
      if (!isCancel) {
        suppressClick = true
        window.setTimeout(() => {
          suppressClick = false
        }, 0)
      }
    }
  }

  const onWindowPointerUp = (event: PointerEvent): void => endDrag(event, false)
  const onWindowPointerCancel = (event: PointerEvent): void => endDrag(event, true)

  const bindWindow = (): void => {
    if (windowBound) return
    windowBound = true
    window.addEventListener('pointermove', onWindowPointerMove, true)
    window.addEventListener('pointerup', onWindowPointerUp, true)
    window.addEventListener('pointercancel', onWindowPointerCancel, true)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('resize', onResize)
  }

  const unbindWindow = (): void => {
    if (!windowBound) return
    windowBound = false
    window.removeEventListener('pointermove', onWindowPointerMove, true)
    window.removeEventListener('pointerup', onWindowPointerUp, true)
    window.removeEventListener('pointercancel', onWindowPointerCancel, true)
    window.removeEventListener('keydown', onKeyDown, true)
    window.removeEventListener('resize', onResize)
  }

  const ensureHost = (): void => {
    if (host?.isConnected) return
    if (host) unbindWindow()
    host?.remove()

    host = document.createElement('div')
    host.id = PICKER_PINNED_LAYER_HOST_ID
    host.style.all = 'initial'
    const shadow = host.attachShadow({ mode: 'open' })
    if (options.uiCss) {
      const style = document.createElement('style')
      style.textContent = options.uiCss
      shadow.appendChild(style)
    }

    // Above the persistent marks layer (2147483645) and below the crosshair
    // (2147483647), so the crosshair stays usable while a card is pinned.
    root = document.createElement('div')
    root.dataset.role = 'pinned-root'
    root.className = 'pointer-events-none fixed inset-0 z-[2147483646]'

    card = document.createElement('div')
    card.dataset.role = 'pinned-card'
    card.setAttribute('role', 'group')
    card.className =
      'pointer-events-auto fixed box-content w-max max-w-none touch-none select-none overflow-hidden rounded-lg border border-border bg-panel font-sans shadow-menu'
    card.style.display = 'none'

    expandButton = document.createElement('button')
    expandButton.type = 'button'
    expandButton.dataset.role = 'pinned-expand'
    expandButton.className =
      'flex min-h-16 min-w-24 shrink-0 cursor-zoom-in items-center justify-center bg-sunken focus-visible:outline-2 focus-visible:outline-accent'
    cardImage = document.createElement('img')
    cardImage.dataset.role = 'pinned-image'
    cardImage.alt = ''
    cardImage.draggable = false
    // Always natural size: no max-h/max-w cap and no flex shrink, so the pinned
    // image is never scaled down (it may overflow the viewport instead).
    cardImage.className = 'block h-auto w-auto max-h-none max-w-none shrink-0 object-contain'
    expandButton.appendChild(cardImage)

    closeButton = document.createElement('button')
    closeButton.type = 'button'
    closeButton.dataset.role = 'pinned-close'
    closeButton.className =
      'absolute right-1.5 top-1.5 inline-flex h-7 w-7 items-center justify-center rounded-full border border-border bg-panel/95 text-ink shadow-menu hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent'
    closeButton.innerHTML = CLOSE_ICON

    card.append(expandButton, closeButton)
    root.appendChild(card)

    viewer = document.createElement('div')
    viewer.dataset.role = 'pinned-viewer'
    viewer.setAttribute('role', 'dialog')
    viewer.setAttribute('aria-modal', 'true')
    // Above the card root (2147483646). The crosshair/hover menu (both 2147483647
    // and later in the DOM) are hidden by the launcher while this modal is
    // open, so the backdrop is what receives every click.
    viewer.className = 'fixed inset-0 z-[2147483647] flex overflow-auto bg-black/60 p-6'
    viewer.style.display = 'none'
    const viewerPanel = document.createElement('div')
    viewerPanel.className =
      'relative m-auto flex w-max max-w-none shrink-0 items-center justify-center'
    viewerImage = document.createElement('img')
    viewerImage.dataset.role = 'pinned-viewer-image'
    viewerImage.alt = ''
    viewerImage.draggable = false
    viewerImage.className =
      'block h-auto w-auto max-h-none max-w-none shrink-0 select-none rounded-lg border border-border bg-panel object-contain shadow-menu'
    viewerPanel.appendChild(viewerImage)
    viewerClose = document.createElement('button')
    viewerClose.type = 'button'
    viewerClose.dataset.role = 'pinned-viewer-close'
    viewerClose.className =
      'fixed right-4 top-4 inline-flex h-10 w-10 items-center justify-center rounded-full border border-border bg-panel/95 text-ink shadow-menu hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent'
    viewerClose.innerHTML = CLOSE_ICON
    viewer.append(viewerPanel, viewerClose)
    shadow.append(root, viewer)

    card.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || event.isPrimary === false) return
      event.stopPropagation()
      const target = event.target as Element | null
      if (target?.closest?.('[data-role="pinned-close"]')) return
      const left = Number.parseFloat(card?.style.left ?? '')
      const top = Number.parseFloat(card?.style.top ?? '')
      dragPointerId = event.pointerId
      dragStart = { x: event.clientX, y: event.clientY }
      dragOrigin = {
        left: Number.isFinite(left) ? left : 0,
        top: Number.isFinite(top) ? top : 0,
      }
      dragged = false
    })
    card.addEventListener('dragstart', (event) => event.preventDefault())
    card.addEventListener('click', (event) => event.stopPropagation())
    expandButton.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      if (suppressClick) {
        suppressClick = false
        return
      }
      openEnlarged()
    })
    closeButton.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      closeCard()
    })
    cardImage.addEventListener('load', () => {
      if (visible && !enlargedOpen) placeCard()
    })
    viewer.addEventListener('click', (event) => {
      event.stopPropagation()
      if (event.target === viewer) closeEnlarged()
    })
    viewerClose.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      closeEnlarged()
    })

    host.style.display = 'none'
    document.documentElement.appendChild(host)
    bindWindow()
  }

  return {
    pin(imageUrl) {
      if (typeof imageUrl !== 'string' || !imageUrl.startsWith('data:image/')) return
      ensureHost()
      // A new pin always starts on the card, never in the enlarged preview.
      closeEnlarged(false)
      imageDataUrl = imageUrl
      if (cardImage) cardImage.src = imageUrl
      if (viewerImage) viewerImage.src = imageUrl
      applyLabels()
      if (visible) {
        renderVisibility()
        placeCard()
      }
    },
    show() {
      visible = true
      if (!imageDataUrl) {
        renderVisibility()
        return
      }
      ensureHost()
      applyLabels()
      renderVisibility()
      placeCard()
    },
    hide() {
      visible = false
      closeEnlarged(false)
      renderVisibility()
    },
    closeEnlarged() {
      closeEnlarged()
    },
    isVisible() {
      return visible && imageDataUrl !== null
    },
    hasPin() {
      return imageDataUrl !== null
    },
    destroy() {
      visible = false
      enlargedOpen = false
      unbindWindow()
      host?.remove()
      host = null
      root = null
      card = null
      cardImage = null
      expandButton = null
      closeButton = null
      viewer = null
      viewerImage = null
      viewerClose = null
      imageDataUrl = null
      cardOffset = null
      dragPointerId = null
      dragOrigin = null
      dragged = false
      suppressClick = false
    },
  }
}

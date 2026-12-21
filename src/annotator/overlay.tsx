/**
 * In-page screenshot editor overlay.
 *
 * The element picker's "Screenshot" action used to open a temporary extension
 * tab. The user wants the editor to stay in the source tab, so this mounts the
 * same React App into a shadow-root overlay above the page instead. The page
 * behind it is scroll-locked and gets its focus back on close.
 *
 * @module annotator/overlay
 */

import { useEffect, useRef, type JSX, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { AnnotatorApp } from './App'
import { chromeAnnotatorBridge, type AnnotatorBridge } from './bridge'

const HOST_ID = 'bc-annotator-overlay'

interface ActiveOverlay {
  host: HTMLElement
  close: () => void
}

let activeOverlay: ActiveOverlay | null = null

export interface OverlayOptions {
  /** Injectable transport for tests. */
  bridge?: AnnotatorBridge
  /**
   * Called with the flattened screenshot data URL right after the user pins the
   * capture (before the overlay closes), so the launcher can show the page card.
   */
  onPinned?: (imageDataUrl: string) => void
  /** Called when the App closes itself (Done/Cancel); after the overlay is removed. */
  onClose?: () => void
}

function OverlayFrame({ children }: { children: ReactNode }): JSX.Element {
  const frameRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    frameRef.current?.focus({ preventScroll: true })
  }, [])
  return (
    <div
      ref={frameRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-[2147483650] overflow-y-auto bg-bg text-ink outline-none"
    >
      {children}
    </div>
  )
}

function removeStaleHosts(): void {
  for (const stale of document.querySelectorAll<HTMLElement>(`#${HOST_ID}`)) {
    // A host orphaned by an extension update still carries the scroll values
    // it replaced; put them back before removing it or the page stays locked.
    const htmlOverflow = stale.dataset.previousHtmlOverflow
    const bodyOverflow = stale.dataset.previousBodyOverflow
    stale.remove()
    if (htmlOverflow !== undefined) document.documentElement.style.overflow = htmlOverflow
    if (bodyOverflow !== undefined && document.body) document.body.style.overflow = bodyOverflow
  }
}

/** Closes the current overlay without invoking its App callback (replacement/teardown). */
function dropActiveOverlay(): void {
  const current = activeOverlay
  activeOverlay = null
  current?.close()
}

/**
 * Mounts the editor over the page. The supplied CSS must already be scoped to
 * the shadow root (`:root` → `:host`). Existing overlay instances are replaced.
 */
export function openAnnotatorOverlay(
  draftId: string,
  uiCss: string,
  options: OverlayOptions = {},
): void {
  const documentElement = document.documentElement
  // Replace an earlier instance BEFORE capturing page state, or the old
  // overlay's scroll lock would be saved as this overlay's "original" state.
  dropActiveOverlay()
  removeStaleHosts()
  const previousFocus =
    document.activeElement instanceof HTMLElement ? document.activeElement : null
  const previousHtmlOverflow = documentElement.style.overflow
  const previousBodyOverflow = document.body?.style.overflow ?? ''

  const host = document.createElement('div')
  host.id = HOST_ID
  host.style.all = 'initial'
  host.dataset.previousHtmlOverflow = previousHtmlOverflow
  host.dataset.previousBodyOverflow = previousBodyOverflow
  const shadow = host.attachShadow({ mode: 'open' })
  if (uiCss) {
    const style = document.createElement('style')
    style.textContent = uiCss
    shadow.appendChild(style)
  }
  const container = document.createElement('div')
  shadow.appendChild(container)
  documentElement.appendChild(host)

  // Stop the page behind the overlay from scrolling while the editor is open.
  documentElement.style.overflow = 'hidden'
  if (document.body) document.body.style.overflow = 'hidden'

  let closed = false
  const cleanup = (): void => {
    if (closed) return
    closed = true
    try {
      root.unmount()
    } catch {
      /* the page may already be tearing down */
    }
    host.remove()
    documentElement.style.overflow = previousHtmlOverflow
    if (document.body) document.body.style.overflow = previousBodyOverflow
    if (activeOverlay?.host === host) activeOverlay = null
    if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true })
  }
  const root = createRoot(container)
  activeOverlay = { host, close: cleanup }

  const closeFromApp = (): void => {
    cleanup()
    options.onClose?.()
  }

  root.render(
    <OverlayFrame>
      <AnnotatorApp
        bridge={options.bridge ?? chromeAnnotatorBridge}
        search={`?draftId=${encodeURIComponent(draftId)}`}
        onClose={closeFromApp}
        onPinned={options.onPinned}
        syncDocumentLang={false}
      />
    </OverlayFrame>,
  )
}

/** Removes any overlay mounted by this script (also used at launcher boot to
 *  clean up a stale host from a previous content-script instance). */
export function closeAnnotatorOverlay(): void {
  dropActiveOverlay()
  removeStaleHosts()
}

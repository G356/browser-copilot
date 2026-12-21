/**
 * Crosshair hover actions and the direct-capture error toast.
 *
 * Hovering the picker crosshair reveals Mark / Screenshot shortcuts without
 * changing the crosshair's own click-to-copy behaviour. The menu sits in its
 * own shadow root, so the crosshair's press guard never swallows its buttons
 * and page CSS cannot restyle it. The launcher owns the show/hide timing
 * (hover, drag, resize, picker/overlay/capture state).
 *
 * A direct capture failure has no open picker to own a toast, so this module
 * also renders the localized capture-failure toast.
 *
 * @module inpage/picker-hover-actions
 */

import { clampBox, type Box } from '../lib/floating-layout'
import { messagesFor } from '../lib/i18n'

export const PICKER_HOVER_ACTIONS_HOST_ID = 'bc-picker-hover-actions'
export const PICKER_CAPTURE_TOAST_HOST_ID = 'bc-picker-capture-toast'

const HIDE_DELAY_MS = 180
const TOAST_DURATION_MS = 4200
const VIEWPORT_MARGIN = 8
const MENU_GAP = 8
const MENU_FALLBACK_WIDTH = 168
const MENU_FALLBACK_HEIGHT = 52

const MARK_ICON =
  '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>'
const SCREENSHOT_ICON =
  '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3Z"/><circle cx="12" cy="13" r="3"/></svg>'
const ERROR_ICON =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/></svg>'

type PickerLocale = 'en' | 'zh'

export interface PickerHoverActionsOptions {
  /** Tailwind CSS already scoped for a shadow root (`:root` → `:host`). */
  uiCss: string
  getLocale: () => PickerLocale
  onMark: () => void
  onScreenshot: () => void
}

export interface PickerHoverActions {
  /** Reveal the menu anchored to the crosshair's viewport box. */
  show: (anchor: Box) => void
  /** Hide after a short grace period so the pointer can travel into the menu. */
  hideSoon: () => void
  hide: () => void
  isVisible: () => boolean
  /** Report a failed direct capture; `detail` is the worker's error text, if any. */
  showCaptureError: (detail?: string) => void
  destroy: () => void
}

/** Owns the hover menu and capture toast hosts for one launcher instance. */
export function createPickerHoverActions(options: PickerHoverActionsOptions): PickerHoverActions {
  let host: HTMLDivElement | null = null
  let menu: HTMLDivElement | null = null
  let markLabel: HTMLSpanElement | null = null
  let screenshotLabel: HTMLSpanElement | null = null
  let visible = false
  let hideTimer: number | null = null

  let toastHost: HTMLDivElement | null = null
  let toastText: HTMLSpanElement | null = null
  let toastTimer: number | null = null

  const messages = () => messagesFor(options.getLocale() === 'zh' ? 'zh-CN' : 'en')

  const cancelHide = (): void => {
    if (hideTimer === null) return
    window.clearTimeout(hideTimer)
    hideTimer = null
  }

  const hide = (): void => {
    cancelHide()
    visible = false
    if (host) host.style.display = 'none'
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || !visible) return
    event.preventDefault()
    event.stopPropagation()
    hide()
  }

  const applyLabels = (): void => {
    if (!menu) return
    const t = messages()
    menu.setAttribute('aria-label', t.elementPickerHoverGroup)
    const markButton = menu.querySelector<HTMLButtonElement>('[data-hover-act="mark"]')
    if (markButton) {
      markButton.setAttribute('aria-label', t.elementPickerHoverMark)
      markButton.title = t.elementPickerHoverMark
    }
    if (markLabel) markLabel.textContent = t.elementPickerHoverMark
    const screenshotButton = menu.querySelector<HTMLButtonElement>('[data-hover-act="screenshot"]')
    if (screenshotButton) {
      screenshotButton.setAttribute('aria-label', t.elementPickerHoverScreenshot)
      screenshotButton.title = t.elementPickerHoverScreenshot
    }
    if (screenshotLabel) screenshotLabel.textContent = t.elementPickerHoverScreenshot
  }

  const position = (anchor: Box): void => {
    if (!menu) return
    const menuWidth = menu.offsetWidth || MENU_FALLBACK_WIDTH
    const menuHeight = menu.offsetHeight || MENU_FALLBACK_HEIGHT
    const preferredTop = anchor.top - menuHeight - MENU_GAP
    const placed = clampBox(
      {
        left: anchor.left + anchor.width / 2 - menuWidth / 2,
        top: preferredTop >= VIEWPORT_MARGIN ? preferredTop : anchor.top + anchor.height + MENU_GAP,
        width: menuWidth,
        height: menuHeight,
      },
      { width: window.innerWidth, height: window.innerHeight },
      VIEWPORT_MARGIN,
    )
    menu.style.left = `${placed.left}px`
    menu.style.top = `${placed.top}px`
  }

  const hideSoon = (): void => {
    if (!visible || hideTimer !== null) return
    hideTimer = window.setTimeout(() => {
      hideTimer = null
      hide()
    }, HIDE_DELAY_MS)
  }

  const createButton = (act: 'mark' | 'screenshot', icon: string): HTMLButtonElement => {
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset.hoverAct = act
    button.className =
      'inline-flex h-11 items-center justify-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-ink hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent'
    const iconSpan = document.createElement('span')
    iconSpan.className = 'inline-flex shrink-0 items-center'
    iconSpan.innerHTML = icon
    const label = document.createElement('span')
    button.append(iconSpan, label)
    if (act === 'mark') markLabel = label
    else screenshotLabel = label
    return button
  }

  const ensureHost = (): void => {
    if (host?.isConnected) return
    host?.remove()
    host = document.createElement('div')
    host.id = PICKER_HOVER_ACTIONS_HOST_ID
    host.style.all = 'initial'
    const shadow = host.attachShadow({ mode: 'open' })
    if (options.uiCss) {
      const style = document.createElement('style')
      style.textContent = options.uiCss
      shadow.appendChild(style)
    }
    menu = document.createElement('div')
    menu.dataset.role = 'hover-menu'
    menu.setAttribute('role', 'group')
    // Above the marks layer (2147483645) and pinned card (2147483646), level
    // with the crosshair (2147483647; this host mounts after it).
    menu.className =
      'pointer-events-auto fixed z-[2147483647] inline-flex items-center gap-1 rounded-lg border border-border bg-panel/95 p-1 font-sans text-ink shadow-menu backdrop-blur'
    menu.append(createButton('mark', MARK_ICON), createButton('screenshot', SCREENSHOT_ICON))
    shadow.appendChild(menu)

    // The menu is an extension control: page click handlers must not react to
    // choosing Mark/Screenshot (the crosshair's own guard cannot see this host).
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup'] as const) {
      menu.addEventListener(type, (event) => event.stopPropagation())
    }
    menu.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      const target = (event.composedPath?.()[0] ?? event.target) as Element | null
      const button = target?.closest?.('[data-hover-act]')
      if (!button) return
      const act = button.getAttribute('data-hover-act')
      hide()
      if (act === 'mark') options.onMark()
      else if (act === 'screenshot') options.onScreenshot()
    })
    menu.addEventListener('pointerenter', cancelHide)
    menu.addEventListener('pointerleave', hideSoon)
    menu.addEventListener('focusin', cancelHide)
    menu.addEventListener('focusout', (event) => {
      const next = event.relatedTarget as Node | null
      if (!next || !menu?.contains(next)) hideSoon()
    })

    host.style.display = 'none'
    document.documentElement.appendChild(host)
    window.addEventListener('keydown', onKeyDown, true)
  }

  const ensureToastHost = (): void => {
    if (toastHost?.isConnected) return
    toastHost?.remove()
    toastHost = document.createElement('div')
    toastHost.id = PICKER_CAPTURE_TOAST_HOST_ID
    toastHost.style.all = 'initial'
    const shadow = toastHost.attachShadow({ mode: 'open' })
    if (options.uiCss) {
      const style = document.createElement('style')
      style.textContent = options.uiCss
      shadow.appendChild(style)
    }
    const root = document.createElement('div')
    root.className =
      'pointer-events-none fixed inset-x-0 top-4 z-[2147483649] flex justify-center px-4'
    const toast = document.createElement('div')
    toast.setAttribute('role', 'alert')
    toast.className =
      'flex max-w-md items-start gap-2 rounded-lg border border-err bg-err-surface px-3.5 py-2.5 font-sans text-sm text-err shadow-menu'
    const icon = document.createElement('span')
    icon.className = 'mt-0.5 inline-flex shrink-0 items-center'
    icon.innerHTML = ERROR_ICON
    toastText = document.createElement('span')
    toastText.dataset.role = 'capture-error-text'
    toastText.className = 'break-words'
    toast.append(icon, toastText)
    root.appendChild(toast)
    shadow.appendChild(root)
    document.documentElement.appendChild(toastHost)
  }

  return {
    show(anchor) {
      ensureHost()
      applyLabels()
      cancelHide()
      visible = true
      if (!host) return
      host.style.display = 'block'
      position(anchor)
    },
    hideSoon,
    hide,
    isVisible() {
      return visible
    },
    showCaptureError(detail) {
      ensureToastHost()
      const base = messages().elementPickerCaptureFailed
      const trimmed = typeof detail === 'string' ? detail.trim() : ''
      if (toastText) toastText.textContent = trimmed ? `${base} ${trimmed}` : base
      if (toastTimer !== null) window.clearTimeout(toastTimer)
      toastTimer = window.setTimeout(() => {
        toastTimer = null
        toastHost?.remove()
        toastHost = null
        toastText = null
      }, TOAST_DURATION_MS)
    },
    destroy() {
      hide()
      if (toastTimer !== null) {
        window.clearTimeout(toastTimer)
        toastTimer = null
      }
      window.removeEventListener('keydown', onKeyDown, true)
      host?.remove()
      toastHost?.remove()
      host = null
      menu = null
      markLabel = null
      screenshotLabel = null
      toastHost = null
      toastText = null
    },
  }
}

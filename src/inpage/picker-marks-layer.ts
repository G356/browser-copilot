/**
 * Persistent, page-level view of the tab's marked elements.
 *
 * The picker's own overlay disappears when a session ends, which left notes
 * invisible and uneditable afterwards. This layer keeps numbered boxes and
 * clickable note chips on the page while marks exist. Clicking a chip reopens
 * the picker in resume mode with that note focused, so the existing draft
 * store and editor remain the single source of truth.
 *
 * @module inpage/picker-marks-layer
 */

import { messagesFor } from '../lib/i18n'
import type { PickedElement } from '../lib/messages'
import { PICKER_CAPTURE_TOAST_HOST_ID, PICKER_HOVER_ACTIONS_HOST_ID } from './picker-hover-actions'
import { PICKER_PINNED_LAYER_HOST_ID } from './picker-pinned-layer'

export const PICKER_MARKS_LAYER_HOST_ID = 'bc-picker-marks-layer'
/** Extension-owned hosts that a page selector must never resolve to. */
const OUR_HOST_IDS = new Set([
  PICKER_MARKS_LAYER_HOST_ID,
  'bc-element-picker',
  'bc-element-picker-launcher',
  'browser-copilot-floating-host',
  'bc-annotator-overlay',
  PICKER_PINNED_LAYER_HOST_ID,
  PICKER_HOVER_ACTIONS_HOST_ID,
  PICKER_CAPTURE_TOAST_HOST_ID,
])
const OUR_HOST_SELECTOR = [...OUR_HOST_IDS].map((id) => `#${id}`).join(', ')
const PENCIL_ICON =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>'

interface Mark {
  label: number
  selector: string
  note: string
}

interface MarkDom {
  box: HTMLDivElement
  chip: HTMLButtonElement
  element: Element | null
}

export interface PickerMarksLayerOptions {
  /** Tailwind CSS already scoped for a shadow root (`:root` → `:host`). */
  uiCss: string
  getLocale: () => 'en' | 'zh'
  /** Opens the picker with the mark's note editor focused. */
  onEdit: (label: number) => void
}

export interface PickerMarksLayer {
  setMarks: (elements: readonly PickedElement[]) => void
  show: () => void
  hide: () => void
  isVisible: () => boolean
  destroy: () => void
}

function resolveElement(selector: string): Element | null {
  if (!selector) return null
  const roots: ParentNode[] = [document]
  const visit = (root: ParentNode): void => {
    let nodes: NodeListOf<Element>
    try {
      nodes = root.querySelectorAll('*')
    } catch {
      return
    }
    nodes.forEach((el) => {
      if (OUR_HOST_IDS.has(el.id)) return
      const shadow = (el as HTMLElement).shadowRoot
      if (shadow) {
        roots.push(shadow)
        visit(shadow)
      }
    })
  }
  visit(document)
  for (const root of roots) {
    let matches: NodeListOf<Element>
    try {
      matches = root.querySelectorAll(selector)
    } catch {
      continue
    }
    for (const match of matches) {
      if (match.closest(OUR_HOST_SELECTOR)) continue
      return match
    }
  }
  return null
}

function collectMarks(elements: readonly PickedElement[]): Mark[] {
  const marks: Mark[] = []
  const seen = new Set<number>()
  for (const element of elements) {
    const label = element.label
    if (typeof label !== 'number' || !Number.isInteger(label) || label <= 0) continue
    if (seen.has(label) || !element.selector) continue
    seen.add(label)
    marks.push({
      label,
      selector: element.selector,
      note: typeof element.annotation === 'string' ? element.annotation.trim() : '',
    })
  }
  return marks
}

/** Owns one shadow-root layer per page. */
export function createPickerMarksLayer(options: PickerMarksLayerOptions): PickerMarksLayer {
  let marks: Mark[] = []
  let host: HTMLDivElement | null = null
  let notesRoot: HTMLDivElement | null = null
  let boxesRoot: HTMLDivElement | null = null
  let visible = false
  let timer: number | null = null
  let dom = new Map<number, MarkDom>()

  const ensureHost = (): void => {
    if (host?.isConnected) return
    for (const stale of document.querySelectorAll(`#${PICKER_MARKS_LAYER_HOST_ID}`)) stale.remove()
    host = document.createElement('div')
    host.id = PICKER_MARKS_LAYER_HOST_ID
    host.style.all = 'initial'
    const shadow = host.attachShadow({ mode: 'open' })
    if (options.uiCss) {
      const style = document.createElement('style')
      style.textContent = options.uiCss
      shadow.appendChild(style)
    }
    const root = document.createElement('div')
    root.className = 'pointer-events-none fixed inset-0 z-[2147483645]'
    boxesRoot = document.createElement('div')
    notesRoot = document.createElement('div')
    root.append(boxesRoot, notesRoot)
    shadow.appendChild(root)
    notesRoot.addEventListener('click', (event) => {
      const target = (event.composedPath?.()[0] ?? event.target) as Element | null
      const chip = target?.closest?.('[data-mark-label]')
      if (!chip) return
      event.preventDefault()
      event.stopPropagation()
      const label = Number(chip.getAttribute('data-mark-label'))
      if (Number.isFinite(label) && label > 0) options.onEdit(label)
    })
    document.documentElement.appendChild(host)
    host.style.display = 'none'
  }

  const rebuild = (): void => {
    ensureHost()
    if (!boxesRoot || !notesRoot) return
    boxesRoot.replaceChildren()
    notesRoot.replaceChildren()
    dom = new Map()
    const t = messagesFor(options.getLocale() === 'zh' ? 'zh-CN' : 'en')
    for (const mark of marks) {
      const box = document.createElement('div')
      box.className = 'pointer-events-none fixed rounded-sm border-2 border-accent bg-accent-soft'
      boxesRoot.appendChild(box)
      const chip = document.createElement('button')
      chip.type = 'button'
      chip.dataset.markLabel = String(mark.label)
      chip.title = mark.note
        ? `${t.elementPickerMarksEditNote}: ${mark.note}`
        : t.elementPickerMarksAddNote
      chip.setAttribute(
        'aria-label',
        mark.note ? `${t.elementPickerMarksEditNote}: ${mark.note}` : t.elementPickerMarksAddNote,
      )
      chip.className =
        'pointer-events-auto fixed inline-flex max-w-64 items-center gap-1 rounded-md border border-border bg-panel/95 px-1.5 py-1 text-xs text-ink shadow-menu backdrop-blur hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent'
      const badge = document.createElement('span')
      badge.className =
        'inline-flex h-4 min-w-4 items-center justify-center rounded bg-accent px-1 text-[10px] font-semibold text-on-accent'
      badge.textContent = String(mark.label)
      const text = document.createElement('span')
      text.className = 'max-w-48 truncate'
      text.textContent = mark.note || t.elementPickerMarksAddNote
      const icon = document.createElement('span')
      icon.className = 'inline-flex shrink-0 text-muted'
      icon.innerHTML = PENCIL_ICON
      chip.append(badge, text, icon)
      notesRoot.appendChild(chip)
      dom.set(mark.label, { box, chip, element: resolveElement(mark.selector) })
    }
    layout()
  }

  const layout = (): void => {
    if (!visible) return
    for (const mark of marks) {
      const entry = dom.get(mark.label)
      if (!entry) continue
      if (!entry.element?.isConnected) {
        entry.element = resolveElement(mark.selector)
      }
      const el = entry.element
      const rect = el?.getBoundingClientRect()
      if (!el || !rect || (rect.width <= 0 && rect.height <= 0)) {
        entry.box.style.display = 'none'
        entry.chip.style.display = 'none'
        continue
      }
      entry.box.style.display = 'block'
      entry.box.style.top = `${rect.top}px`
      entry.box.style.left = `${rect.left}px`
      entry.box.style.width = `${rect.width}px`
      entry.box.style.height = `${rect.height}px`
      entry.chip.style.display = 'inline-flex'
      const chipWidth = entry.chip.offsetWidth || 110
      const chipHeight = entry.chip.offsetHeight || 24
      const preferredTop =
        rect.top - chipHeight - 6 >= 4 ? rect.top - chipHeight - 6 : rect.bottom + 4
      const top = Math.max(4, Math.min(preferredTop, window.innerHeight - chipHeight - 4))
      const left = Math.max(4, Math.min(rect.left, window.innerWidth - chipWidth - 4))
      entry.chip.style.top = `${top}px`
      entry.chip.style.left = `${left}px`
    }
  }

  const onViewportChange = (): void => {
    layout()
  }

  const startTracking = (): void => {
    if (timer !== null) return
    window.addEventListener('scroll', onViewportChange, true)
    window.addEventListener('resize', onViewportChange)
    // DOM outside our control can reflow without scrolling (lazy images,
    // accordions); redraw at a small cadence while the layer is actually shown.
    timer = window.setInterval(layout, 300)
  }

  const stopTracking = (): void => {
    if (timer === null) return
    window.clearInterval(timer)
    timer = null
    window.removeEventListener('scroll', onViewportChange, true)
    window.removeEventListener('resize', onViewportChange)
  }

  return {
    setMarks(elements) {
      marks = collectMarks(elements)
      dom = new Map()
      if (visible) rebuild()
      else if (host) {
        // Keep stale chips out of the DOM while hidden; show() rebuilds.
        boxesRoot?.replaceChildren()
        notesRoot?.replaceChildren()
      }
    },
    show() {
      if (marks.length === 0) {
        this.hide()
        return
      }
      ensureHost()
      if (!host) return
      if (!visible) {
        visible = true
        host.style.display = 'block'
        startTracking()
      }
      rebuild()
    },
    hide() {
      visible = false
      stopTracking()
      if (host) host.style.display = 'none'
    },
    isVisible() {
      return visible
    },
    destroy() {
      this.hide()
      host?.remove()
      host = null
      notesRoot = null
      boxesRoot = null
      dom = new Map()
      marks = []
    },
  }
}

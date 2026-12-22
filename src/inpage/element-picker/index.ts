/**
 * Element picker — injected into the active page via chrome.scripting.
 *
 * SELF-CONTAINED: this file is serialized and run in the page world by the
 * background script (same pattern as inpage/kernel.ts). It must not import
 * anything at module level and must not close over outer variables. All
 * helpers live below in one function scope, styles are injected as a string
 * into a Shadow DOM, and icons are inline SVG strings carrying lucide's
 * official path data (no React and no webfont exist in the page world).
 *
 * The picker highlights the element under the cursor, locks it on the FIRST
 * PRESS (the page never sees that press, so a popover that closes on
 * click-outside stays open), lets the user switch CSS/XPath, toggle selector
 * options, walk parent/child, and confirm with the card button or Enter. When
 * the built selector still matches several elements, it is pinned to the
 * chosen match (a stepper walks the match set) so the committed selector
 * resolves to exactly one element — unless the caller passed `multiple`, which
 * means the block acts on every match and keeps the broad selector. Text
 * mode pins the same way but has no positional selector form: the field keeps
 * the text and the pin travels as a separate `matchIndex` (0-based into the
 * kernel's text-match order), which `targetFrom` records as the text spec's
 * `nth`. The CSS dialect can also decorate the selector with a trailing
 * Playwright-style `:has-text("…")` text qualifier (the "Include innerText"
 * option), so repeated rows that share markup but differ in copy are
 * selectable; the kernel resolves the same suffix.
 * The chosen selector is reported back through
 * chrome.runtime.sendMessage({ type: 'picker:result', pickerId, selector }).
 *
 * In `verify` mode the picker outlines every match on the page and holds that
 * view for a short beat before replying with the count — the reply raises the
 * editor window, so answering instantly would hide what was verified.
 *
 * Copy mode never draws the card: the dim overlay and the highlight are the
 * whole UI. An ordinary click copies the payload, reports the element to the
 * worker (`picker:selection` → `read_selected_element`) and closes. With
 * `selectOnly` set, the picker opens in mark mode: no top toolbar, only a short
 * Escape hint, and every click toggles an element into an ordered
 * multi-selection without a modifier. Dragging a marquee adds everything fully
 * inside it. Ctrl/Cmd+click (or a drag) also enters mark mode from copy mode.
 * Marks and notes are reported live for MCP while marking; Escape discards the
 * whole mark session and closes the picker.
 *
 * IMPORTANT: this function is serialized via `func.toString()` and run in the
 * page world by chrome.scripting.executeScript. EVERYTHING it uses — styles,
 * icons, helpers — MUST be declared INSIDE the function body. Module-level
 * constants (or imports) become free variables that do not exist in the page
 * world and throw ReferenceError the moment the picker tries to mount, which
 * strands the editor spinner. (Mirrors Automa's self-contained picker bundle.)
 *
 * @module inpage/element-picker
 */

export interface PickerArgs {
  pickerId: string
  mode: 'select' | 'verify' | 'copy'
  /**
   * Copy mode: what the confirm action writes to the clipboard. Mirrors the
   * shared `ElementPickerFormat`; inlined because this file must not import.
   */
  copyFormat?: 'selector' | 'text' | 'html'
  /**
   * `text` captures the aimed element's visible text instead of a selector:
   * the workflow engine resolves it through the kernel's text strategy.
   */
  findBy?: 'cssSelector' | 'xpath' | 'text'
  selector?: string
  /**
   * True when the block acts on EVERY match (loop-elements, get-text with
   * `multiple`): the picker then keeps the broad selector instead of pinning
   * one match.
   */
  multiple?: boolean
  /**
   * Editor UI locale, so the copy this module adds reads the same way as the
   * panel that launched it. The card's pre-existing strings are English-only
   * debt; only new strings are localized.
   */
  locale?: 'en' | 'zh'
  /**
   * Copy mode only: start in mark mode (no copying). Used by the hover Mark
   * shortcut and page-annotation resume; a direct crosshair click always opens
   * the copy picker.
   */
  selectOnly?: boolean
  /**
   * Tailwind-compiled CSS for the new picker chrome. Injected into the shadow
   * root by the caller (a serialized function cannot import its own CSS).
   */
  uiCss?: string
  /**
   * Reopen on the tab's stored marks (edit mode) instead of an empty session.
   * Used by the persistent page-annotation chips.
   */
  resume?: boolean
  /** With `resume`: immediately open this mark's note editor (label). */
  focusNote?: number
}

/** Entry signature used by chrome.scripting.executeScript({ func }). */
type PickerStart = (args: PickerArgs) => Promise<void>

export const startPicker: PickerStart = async (args) => {
  const {
    pickerId,
    mode,
    copyFormat = 'html',
    findBy = 'cssSelector',
    selector: initial = '',
    multiple = false,
    locale = 'en',
    selectOnly = false,
    uiCss = '',
    resume = false,
    focusNote,
  } = args

  // Fetch before building the UI so the resumed marks are in place on the very
  // first paint. The background owns the batch; the page only gets the copy.
  let resumedBatch:
    | {
        batchId?: string
        url?: string
        screenshot?: unknown
        elements?: Array<{
          selector?: unknown
          label?: unknown
          markId?: unknown
          annotation?: unknown
        }>
      }
    | undefined
  if (resume) {
    try {
      const response = (await chrome.runtime.sendMessage({ type: 'picker:getContext' })) as
        { ok?: boolean; batch?: typeof resumedBatch } | undefined
      if (response?.ok && response.batch) resumedBatch = response.batch
    } catch {
      /* the picker still opens as an empty mark session */
    }
  }

  // --- styles (inlined so the serialized function is self-contained) --------
  const PICKER_STYLES = `
:host { all: initial; }
* { box-sizing: border-box; font-family: -apple-system, "Segoe UI", Roboto, sans-serif; }
.pick-root { position: fixed; inset: 0; z-index: 2147483646; pointer-events: none; }
.pick-overlay { position: fixed; inset: 0; background: rgba(0,0,0,0.28); }
.pick-highlight { position: fixed; pointer-events: none; z-index: 2147483647;
  outline: 2px solid #6366f1; outline-offset: 1px; background: rgba(99,102,241,0.12); }
.pick-card { position: fixed; z-index: 2147483648; width: 330px; background: #fff;
  color: #111827; border-radius: 12px; box-shadow: 0 12px 40px rgba(0,0,0,0.28);
  pointer-events: auto; font-size: 13px; }
.pick-card-head { display: flex; align-items: center; padding: 12px 14px 6px; cursor: move; }
.pick-title { font-weight: 700; font-size: 15px; }
.pick-head-actions { margin-left: auto; display: flex; gap: 4px; }
.pick-iconbtn { border: none; background: transparent; width: 28px; height: 28px;
  border-radius: 6px; cursor: pointer; color: #6b7280; display: inline-flex;
  align-items: center; justify-content: center; }
.pick-iconbtn:hover { background: #f3f4f6; color: #111827; }
.pick-body { padding: 6px 14px 14px; }
.pick-row { display: flex; align-items: center; gap: 6px; margin-top: 8px; }
.pick-select { flex: none; border: 1px solid #e5e7eb; border-radius: 8px;
  padding: 6px 8px; background: #f9fafb; font-size: 13px; }
.pick-selector { flex: 1; min-width: 0; border: 1px solid #e5e7eb; border-radius: 8px;
  padding: 6px 8px; font-family: ui-monospace, monospace; font-size: 12px;
  background: #f9fafb; color: #111827; word-break: break-all; }
.pick-btn { border: 1px solid #e5e7eb; background: #fff; border-radius: 8px;
  width: 32px; height: 32px; cursor: pointer; display: inline-flex;
  align-items: center; justify-content: center; color: #374151; flex: none; }
.pick-btn:hover { background: #f3f4f6; }
.pick-btn:disabled { opacity: 0.4; cursor: default; }
.pick-primary { width: 100%; margin-top: 12px; border: none; background: #6366f1;
  color: #fff; font-weight: 600; border-radius: 8px; padding: 10px; cursor: pointer; font-size: 14px; }
.pick-primary:disabled { opacity: 0.5; cursor: default; }
.pick-count { margin-top: 8px; font-size: 12px; color: #6b7280; }
.pick-count b { color: #6366f1; }
.pick-match { display: none; align-items: center; gap: 6px; margin-top: 6px; }
.pick-match-label { flex: 1; text-align: center; font-size: 12px; color: #374151; }
.pick-hint { margin-top: 6px; font-size: 12px; color: #6b7280; }
.pick-settings { margin-top: 10px; border-top: 1px solid #f3f4f6; padding-top: 8px; }
.pick-settings summary { cursor: pointer; color: #6b7280; font-size: 12px; }
.pick-opt { display: flex; align-items: center; gap: 8px; padding: 3px 0; font-size: 12px; }
.pick-note { margin-top: 8px; font-size: 12px; color: #059669; }
.pick-err { margin-top: 8px; font-size: 12px; color: #dc2626; }
.pick-verify-layer { position: fixed; inset: 0; z-index: 2147483647; pointer-events: none; }
.pick-verify-box { position: fixed; pointer-events: none; border-radius: 2px;
  outline: 2px solid #10b981; outline-offset: 1px; background: rgba(16,185,129,0.14); }
.pick-verify-toast { position: fixed; left: 50%; top: 16px; transform: translateX(-50%);
  display: flex; align-items: center; gap: 10px; background: #111827; color: #fff;
  font-size: 13px; padding: 10px 14px; border-radius: 10px; pointer-events: none;
  box-shadow: 0 10px 30px rgba(0,0,0,0.3); }
.pick-verify-toast.is-error { background: #dc2626; }
.pick-verify-toast b { color: #a7f3d0; }
.pick-verify-toast.is-error b { color: #fff; }
.pick-verify-esc { color: #9ca3af; font-size: 12px; }
`

  // --- inline SVG icons (lucide glyphs, stroke markup inlined as strings:
  // the picker runs in the page world where the React component library and
  // any webfont are unavailable, so the official lucide path data is embedded
  // directly — same geometry the lucide-react components render).
  const lucideSvg = (paths: string): string =>
    `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`
  const ICON = {
    close: lucideSvg('<path d="M18 6 6 18"/><path d="m6 6 12 12"/>'),
    up: lucideSvg('<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>'),
    down: lucideSvg('<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>'),
    check: lucideSvg('<path d="M20 6 9 17l-5-5"/>'),
    left: lucideSvg('<path d="m15 18-6-6 6-6"/>'),
    right: lucideSvg('<path d="m9 18 6-6-6-6"/>'),
  }

  // Idempotency guard (Automa's elementSelectorInstance): a previous picker
  // mount (e.g. re-injection, or a re-trigger while one is open) is removed
  // first so cards never stack and listeners never double-bind.
  document.getElementById('bc-element-picker')?.remove()

  // The new copy is bilingual (§3); a table keyed by locale, because the page
  // world has no i18n module to import.
  const STRINGS = {
    hint:
      locale === 'zh'
        ? '按 Enter 选中高亮的元素（无需点击）'
        : 'Press Enter to select the highlighted element (no click needed)',
    matchNav: (index: number, total: number): string =>
      locale === 'zh' ? `第 ${index} / ${total} 个匹配` : `Match ${index} of ${total}`,
    prevMatch: locale === 'zh' ? '上一个匹配' : 'Previous match',
    nextMatch: locale === 'zh' ? '下一个匹配' : 'Next match',
    groupCount: (total: number, index: number): string =>
      locale === 'zh'
        ? `匹配 <b>${total}</b> 个元素 · 使用第 <b>${index}</b> 个`
        : `Matches <b>${total}</b> elements · using <b>#${index}</b>`,
    verifyFound: (total: number): string =>
      locale === 'zh'
        ? `匹配到 <b>${total}</b> 个元素`
        : `<b>${total}</b> element${total === 1 ? '' : 's'} match`,
    verifyMiss: locale === 'zh' ? '未找到匹配元素' : 'Element not found',
    verifyEsc: locale === 'zh' ? '按 Esc 关闭' : 'Press Esc to close',
    textOption: locale === 'zh' ? '文本' : 'Text',
    noText: locale === 'zh' ? '（无可读文本）' : '(no visible text)',
    copiedHtml: (size: string, tag: string): string =>
      locale === 'zh' ? `已复制 <${tag}> 的 ${size} 个字符` : `Copied ${size} chars of <${tag}>`,
    copiedSelector: (size: string): string =>
      locale === 'zh'
        ? `已复制 CSS 选择器（${size} 个字符）`
        : `Copied CSS selector (${size} chars)`,
    copiedText: (size: string, tag: string): string =>
      locale === 'zh'
        ? `已复制 <${tag}> 的文本（${size} 个字符）`
        : `Copied <${tag}> text (${size} chars)`,
    copyFailed: locale === 'zh' ? '复制失败，请重试' : 'Copy failed — please retry',
    selectionLimit: locale === 'zh' ? '最多同时选择 10 个元素' : 'Select up to 10 elements',
    innerTextOption: locale === 'zh' ? 'Include innerText（按文案限定）' : 'Include innerText',
    mark: locale === 'zh' ? '标记' : 'Mark',
    marking: locale === 'zh' ? '标记中' : 'Marking',
    screenshot: locale === 'zh' ? '截图' : 'Screenshot',
    clear: locale === 'zh' ? '清除' : 'Clear',
    close: locale === 'zh' ? '关闭' : 'Close',
    markModeHint:
      locale === 'zh'
        ? '点击元素可多选 · 按 Esc 清空并退出'
        : 'Click elements to select multiple · Press Esc to clear and exit',
    addNote: locale === 'zh' ? '加批注' : 'Add note',
    editNote: locale === 'zh' ? '编辑批注' : 'Edit note',
    noteHint:
      locale === 'zh'
        ? '点别处或 Ctrl/Cmd+Enter 保存 · Esc 取消'
        : 'Click away or Ctrl/Cmd+Enter saves · Esc cancels',
    notePlaceholder: locale === 'zh' ? '写下要怎么修改…' : 'Describe the change…',
    removeConfirm:
      locale === 'zh'
        ? '移除这个标记会丢掉它的批注。继续吗？'
        : 'Removing this mark discards its note. Continue?',
    markedCount: (count: number): string =>
      locale === 'zh' ? `已标记 ${count} 个` : `${count} marked`,
    screenshotFailed: locale === 'zh' ? '截图失败' : 'Screenshot failed',
    screenshotReloadHint:
      locale === 'zh'
        ? '如果刚更新过扩展，请刷新页面后重试'
        : 'If the extension was just updated, refresh the page and try again',
  }

  // --- selector builder (mirrors build-selector.ts; inlined for injection) ---
  interface Opts {
    idName: boolean
    tagName: boolean
    className: boolean
    attr: boolean
    attrNames: string[]
    nthChild: boolean
    innerText: boolean
  }
  const opts: Opts = {
    idName: true,
    tagName: true,
    className: true,
    attr: false,
    attrNames: ['data-testid', 'data-test', 'name', 'type'],
    nthChild: false,
    innerText: false,
  }
  // Playwright-style text qualifier, inlined (mirrors the kernel's): the picker
  // must COUNT decorated selectors correctly, and native querySelectorAll
  // throws on the unknown pseudo, so the suffix is split and filtered in JS.
  const HAS_TEXT_SUFFIX = /:has-text\(\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')\s*\)$/
  const hasTextClause = (sel: string): { base: string; needle: string } | null => {
    const match = HAS_TEXT_SUFFIX.exec(sel)
    if (!match || match.index === 0) return null
    const needle = (match[1] ?? '').slice(1, -1).replace(/\\(.)/g, '$1')
    return needle ? { base: sel.slice(0, match.index), needle } : null
  }
  const matchesHasText = (el: Element, needle: string): boolean =>
    visibleTextOf(el).toLowerCase().includes(needle.toLowerCase())
  // The picker's innerText option caps the quoted copy: long text is noise in a
  // selector, and the kernel's recorded text specs use the same 80-char bound.
  const MAX_HAS_TEXT_CHARS = 80
  const esc = (v: string) =>
    typeof CSS !== 'undefined' && CSS.escape
      ? CSS.escape(v)
      : v.replace(/([^a-zA-Z0-9_-])/g, '\\$1')
  function part(el: Element, forceNth = false): string {
    const tag = el.tagName.toLowerCase()
    if (opts.idName && el.id) return `#${esc(el.id)}`
    let q = ''
    if (opts.className && el.classList.length) {
      q += Array.from(el.classList)
        .filter((c) => c && !/^(css-|jsx-|sc-|ng-|ember)/.test(c) && !/^\d/.test(c))
        .slice(0, 2)
        .map((c) => `.${esc(c)}`)
        .join('')
    }
    if (opts.attr)
      for (const a of opts.attrNames) {
        const v = el.getAttribute(a)
        if (v) {
          q += `[${a}="${v.replace(/"/g, '\\"')}"]`
          break
        }
      }
    if (!q || opts.nthChild || forceNth) {
      const parentEl = el.parentElement
      if (parentEl) {
        const sib = Array.from(parentEl.children).filter(
          (c) => (c as Element).tagName === el.tagName,
        )
        if (sib.length > 1) q += `:nth-of-type(${sib.indexOf(el) + 1})`
      }
    }
    return (opts.tagName ? tag : '') + q
  }
  /** Quote an innerText clause; caps at MAX_HAS_TEXT_CHARS like the kernel's text specs. */
  const decorateHasText = (sel: string, el: Element): string => {
    if (!opts.innerText) return sel
    const text = visibleTextOf(el).slice(0, MAX_HAS_TEXT_CHARS)
    if (!text) return sel
    return `${sel}:has-text("${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}")`
  }
  // Matches of a CSS selector or XPath across all open roots, in root order —
  // shadow elements never appear in document queries, so every count and
  // uniqueness check walks the same root list.
  const matchesOf = (sel: string, xp = false): Element[] => {
    if (!sel) return []
    const out: Element[] = []
    for (const root of openRoots()) {
      if (xp) {
        try {
          const doc = root.nodeType === 9 ? (root as Document) : (root as ShadowRoot).ownerDocument
          if (!doc) continue
          const result = doc.evaluate(sel, root, null, 7, null)
          for (let i = 0; i < result.snapshotLength; i += 1) {
            const node = result.snapshotItem(i)
            if (node && node.nodeType === 1) out.push(node as Element)
          }
        } catch {
          /* bad expression in this root */
        }
      } else {
        try {
          const clause = hasTextClause(sel)
          if (clause) {
            root.querySelectorAll(clause.base).forEach((m) => {
              if (matchesHasText(m, clause.needle)) out.push(m)
            })
          } else {
            root.querySelectorAll(sel).forEach((m) => out.push(m))
          }
        } catch {
          /* bad selector */
        }
      }
    }
    return out
  }
  const isExact = (sel: string, el: Element, xp = false): boolean => {
    const ms = matchesOf(sel, xp)
    return ms.length === 1 && ms[0] === el
  }
  function build(el: Element, forceNth = false): string {
    const direct = part(el, forceNth)
    if (direct.startsWith('#') && matchesOf(direct).length === 1) return direct
    const chain = [direct]
    let node: Element | null = el.parentElement
    let depth = 0
    while (node && depth < 6) {
      const cand = chain.slice().reverse().join(' > ')
      const ms = matchesOf(cand)
      if (ms.length === 1 && ms[0] === el) return cand
      if (opts.idName && node.id) {
        const withId = `#${esc(node.id)} > ${chain.slice().reverse().join(' > ')}`
        if (matchesOf(withId).length === 1) return withId
      }
      chain.push(part(node, forceNth))
      node = node.parentElement
      depth++
    }
    return chain.slice().reverse().join(' > ')
  }
  /** Absolute :nth-child path from body/html; null when a shadow boundary blocks it. */
  function positionalPath(el: Element): string | null {
    const parts: string[] = []
    let node: Element | null = el
    while (node && node.nodeType === 1) {
      const tag = node.tagName.toLowerCase()
      if (tag === 'html' || tag === 'body') {
        parts.unshift(tag)
        break
      }
      const parent: Element | null = node.parentElement
      if (!parent) return null
      let position = 1
      let sibling = node.previousElementSibling
      while (sibling) {
        position += 1
        sibling = sibling.previousElementSibling
      }
      parts.unshift(`${tag}:nth-child(${position})`)
      node = parent
    }
    return parts.length > 0 ? parts.join(' > ') : ''
  }
  /**
   * A selector resolving to exactly `el`. Repeated rows share every ancestor
   * and class, so the short build stays broad; retry with :nth-of-type on the
   * repeated level, then fall back to the absolute :nth-child path. '' when no
   * CSS form is provably unique (the caller must keep the broad selector
   * rather than claim a target).
   */
  function pinnedSelectorFor(el: Element, base: string, index: number, xp: boolean): string {
    if (xp) {
      const wrapped = `(${base})[${index + 1}]`
      return isExact(wrapped, el, true) ? wrapped : ''
    }
    if (isExact(base, el)) return base
    const positional = build(el, true)
    if (isExact(positional, el)) return positional
    const absolute = positionalPath(el)
    return absolute && isExact(absolute, el) ? absolute : ''
  }
  function buildXp(el: Element): string {
    if (el.id) return `//*[@id="${el.id}"]`
    const segs: string[] = []
    let node: Element | null = el
    while (node && node.nodeType === 1) {
      const tag = node.tagName.toLowerCase()
      const pNode: Element | null = node.parentElement
      if (!pNode) {
        segs.unshift(`/${tag}`)
        break
      }
      const same = Array.from(pNode.children).filter(
        (c) => (c as Element).tagName === node!.tagName,
      )
      segs.unshift(same.length === 1 ? `/${tag}` : `/${tag}[${same.indexOf(node) + 1}]`)
      if (pNode.id) {
        segs.unshift(`//*[@id="${pNode.id}"]`)
        break
      }
      node = pNode
    }
    return segs.join('')
  }
  // Collect the document plus every OPEN shadow root (outermost first) so the
  // selector matcher can reach inside web components. The picker host itself
  // is excluded (its open shadow root is our own card). Closed shadow roots
  // are invisible to JS; those targets are driven via chrome.debugger.
  const openRoots = (): ParentNode[] => {
    const roots: ParentNode[] = [document]
    const visit = (root: ParentNode): void => {
      let list: NodeListOf<Element>
      try {
        list = root.querySelectorAll('*')
      } catch {
        return
      }
      list.forEach((el) => {
        if (el === host) return
        const sr = (el as HTMLElement).shadowRoot
        if (sr && sr.nodeType === 11) {
          roots.push(sr)
          visit(sr)
        }
      })
    }
    visit(document)
    return roots
  }
  const count = (sel: string, xp: boolean): number => matchesOf(sel, xp).length

  // --- text strategy (mirrors the kernel's, inlined for injection) -----------
  // Text mode reads the aimed element's rendered text and counts how many
  // elements the kernel would resolve for it. The two must AGREE: the picker's
  // count is the operator's only warning that a text is not unique, and the
  // click replays the same strategy. So the whitespace rule and the "tightest
  // holder wins" rule are copied verbatim, not approximated.
  const collapseText = (text: string): string => text.replace(/[\s\u00a0]+/g, ' ').trim()
  const visibleTextOf = (el: Element): string => {
    const html = el as HTMLElement
    if (typeof html.innerText === 'string' && html.innerText.length > 0) {
      return collapseText(html.innerText)
    }
    const clone = el.cloneNode(true) as HTMLElement
    clone
      .querySelectorAll('script, style, noscript, template, svg, canvas, iframe, object, embed')
      .forEach((node) => node.remove())
    return collapseText(clone.textContent ?? '')
  }
  let textMatchCache: { wanted: string; matches: Element[] } | null = null
  const matchesByText = (wanted: string): Element[] => {
    if (!wanted) return []
    if (textMatchCache && textMatchCache.wanted === wanted) return textMatchCache.matches
    const all: Element[] = []
    for (const root of openRoots()) {
      try {
        root.querySelectorAll('*').forEach((el) => {
          if (el !== host) all.push(el)
        })
      } catch {
        /* the root vanished mid-walk */
      }
    }
    const texts = new Map<Element, string>()
    all.forEach((el) => texts.set(el, visibleTextOf(el)))
    // An element qualifies only when none of its descendants does, so a word
    // never counts the page container that merely holds it.
    const tightest = (holds: (text: string) => boolean): Element[] => {
      const hits = all.filter((el) => holds(texts.get(el) ?? ''))
      return hits.filter((el) => !hits.some((other) => other !== el && el.contains(other)))
    }
    let found = tightest((text) => text === wanted)
    // The kernel only loosens to "includes" when the exact pass found nothing.
    if (found.length === 0) found = tightest((text) => text.includes(wanted))
    textMatchCache = { wanted, matches: found }
    return found
  }

  // --- DOM scaffold (Shadow DOM) ---
  const host = document.createElement('div')
  host.id = 'bc-element-picker'
  host.style.all = 'initial'
  const root = host.attachShadow({ mode: 'open' })
  // New chrome uses Tailwind utilities compiled by the caller; the legacy card
  // below keeps its own stylesheet. Load utilities first so the legacy rules
  // still win for the untouched card.
  if (uiCss) {
    const uiStyle = document.createElement('style')
    uiStyle.textContent = uiCss
    root.appendChild(uiStyle)
  }
  const style = document.createElement('style')
  style.textContent = PICKER_STYLES
  root.appendChild(style)

  const rootEl = document.createElement('div')
  rootEl.className = 'pick-root'
  const overlay = document.createElement('div')
  overlay.className = 'pick-overlay'
  const selectionHighlights = document.createElement('div')
  const highlight = document.createElement('div')
  highlight.className = 'pick-highlight'
  highlight.style.display = 'none'

  const card = document.createElement('div')
  card.className = 'pick-card'
  card.style.left = '16px'
  card.style.bottom = '16px'
  card.innerHTML = `
    <div class="pick-card-head">
      <span class="pick-title">Cogflo</span>
      <div class="pick-head-actions">
        <button class="pick-iconbtn" data-act="cancel" title="Cancel">${ICON.close}</button>
      </div>
    </div>
    <div class="pick-body">
      <div class="pick-row">
        <select class="pick-select" data-role="findby">
          <option value="cssSelector">CSS</option>
          <option value="xpath">XPath</option>
          <option value="text">${STRINGS.textOption}</option>
        </select>
        <button class="pick-btn" data-act="parent" title="Select parent">${ICON.up}</button>
        <button class="pick-btn" data-act="child" title="Select child">${ICON.down}</button>
      </div>
      <div class="pick-row">
        <div class="pick-selector" data-role="selector">(hover an element)</div>
        <button class="pick-btn" data-act="verify" title="Verify">${ICON.check}</button>
      </div>
      <div class="pick-count" data-role="count"></div>
      <div class="pick-match" data-role="matchnav">
        <button class="pick-btn" data-act="prev-match" title="${STRINGS.prevMatch}">${ICON.left}</button>
        <span class="pick-match-label" data-role="matchlabel"></span>
        <button class="pick-btn" data-act="next-match" title="${STRINGS.nextMatch}">${ICON.right}</button>
      </div>
      <details class="pick-settings">
        <summary>Selector settings</summary>
        <label class="pick-opt"><input type="checkbox" data-opt="idName" checked> Include id</label>
        <label class="pick-opt"><input type="checkbox" data-opt="tagName" checked> Include tag name</label>
        <label class="pick-opt"><input type="checkbox" data-opt="className" checked> Include class name</label>
        <label class="pick-opt"><input type="checkbox" data-opt="attr"> Include attributes</label>
        <label class="pick-opt"><input type="checkbox" data-opt="nthChild"> Use nth-child</label>
        <label class="pick-opt"><input type="checkbox" data-opt="innerText"> ${STRINGS.innerTextOption}</label>
      </details>
      <button class="pick-primary" data-act="confirm" disabled>Select Element</button>
      <div class="pick-hint" data-role="hint" style="display:none">${STRINGS.hint}</div>
      <div class="pick-note" data-role="note" style="display:none"></div>
    </div>`
  const TOOL_BUTTON_CLASS =
    'inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted transition-colors hover:bg-hover hover:text-ink disabled:cursor-default disabled:opacity-50'
  const notesLayer = document.createElement('div')
  notesLayer.className = 'pointer-events-none fixed inset-0 z-[2147483648]'
  const marqueeBox = document.createElement('div')
  marqueeBox.className =
    'pointer-events-none fixed z-[2147483647] hidden rounded-sm border-2 border-dashed border-accent bg-accent-soft'
  let commandBar: HTMLDivElement | null = null
  let markHintEl: HTMLDivElement | null = null
  let markButton: HTMLButtonElement | null = null
  let clearButton: HTMLButtonElement | null = null
  let markCountEl: HTMLSpanElement | null = null
  if (mode === 'copy') {
    commandBar = document.createElement('div')
    commandBar.dataset.role = 'command-strip'
    commandBar.className =
      'pointer-events-auto fixed left-1/2 top-3 z-[2147483648] flex max-w-[calc(100vw-16px)] -translate-x-1/2 items-center gap-1 rounded-lg border border-border bg-panel/95 p-1 text-xs text-ink shadow-menu'
    commandBar.innerHTML = `
      <button type="button" data-pick-act="mark" class="${TOOL_BUTTON_CLASS}">${STRINGS.mark}</button>
      <button type="button" data-pick-act="screenshot" class="${TOOL_BUTTON_CLASS}">${STRINGS.screenshot}</button>
      <span data-pick-role="count" class="px-1.5 text-faint"></span>
      <button type="button" data-pick-act="clear" class="${TOOL_BUTTON_CLASS}">${STRINGS.clear}</button>
      <button type="button" data-pick-act="close" title="${STRINGS.close}" aria-label="${STRINGS.close}" class="${TOOL_BUTTON_CLASS} px-1.5">${ICON.close}</button>`
    markButton = commandBar.querySelector<HTMLButtonElement>('[data-pick-act="mark"]')
    clearButton = commandBar.querySelector<HTMLButtonElement>('[data-pick-act="clear"]')
    markCountEl = commandBar.querySelector<HTMLSpanElement>('[data-pick-role="count"]')

    markHintEl = document.createElement('div')
    markHintEl.dataset.role = 'mark-mode-hint'
    markHintEl.setAttribute('role', 'status')
    markHintEl.className =
      'pointer-events-none fixed left-1/2 top-3 z-[2147483648] max-w-[calc(100vw-16px)] -translate-x-1/2 rounded-lg border border-border bg-panel/95 px-3 py-1.5 text-center text-xs text-muted shadow-menu'
    markHintEl.textContent = STRINGS.markModeHint
    markHintEl.style.display = 'none'
  }
  rootEl.append(overlay, selectionHighlights, highlight, card, notesLayer, marqueeBox)
  if (commandBar) rootEl.appendChild(commandBar)
  if (markHintEl) rootEl.appendChild(markHintEl)
  root.appendChild(rootEl)
  document.documentElement.appendChild(host)

  // The picker launcher is another extension control parked on the page. Hide
  // it while picking so the press interceptor cannot lock onto our own button;
  // cleanup() restores it. `visibility` (not `display`) keeps its box, so the
  // floating window it is docked into does not resize and the plugin icon
  // stays put while picking. Verify mode never mounts this card, so it leaves
  // the launcher alone.
  const launcherHost =
    mode === 'verify' ? null : document.getElementById('bc-element-picker-launcher')
  if (launcherHost instanceof HTMLElement) launcherHost.style.visibility = 'hidden'

  const $ = <T extends HTMLElement = HTMLElement>(sel: string) => root.querySelector(sel) as T
  const findBySel = $<HTMLSelectElement>('[data-role="findby"]')
  const selectorEl = $('[data-role="selector"]')
  const countEl = $('[data-role="count"]')
  const matchNavEl = $('[data-role="matchnav"]')
  const matchLabelEl = $('[data-role="matchlabel"]')
  const hintEl = $('[data-role="hint"]')
  const noteEl = $('[data-role="note"]')
  const confirmBtn = $<HTMLButtonElement>('[data-act="confirm"]')
  findBySel.value = findBy

  // Copy mode never draws the card: the overlay and the highlight carry the
  // whole interaction — aimed at on hover, kept on the selected element.
  if (mode === 'copy') card.style.display = 'none'

  let locked: Element | null = null
  let hovered: Element | null = null
  let curSelector = initial
  interface MarkedElement {
    el: Element
    label: number
    markId: string
    note: string
  }
  const marks: MarkedElement[] = []
  /** Copy mode starts copying unless the setting asks to start marking. */
  let markMode = mode === 'copy' && selectOnly
  /** Identity of the current marked batch; created with the first mark. */
  let batchId = ''
  /** Editing recovered marks keeps their previous screenshot, marked stale. */
  let preserveScreenshot = false
  let nextLabel = 1
  let activeNoteLabel: number | null = null
  let screenshotBusy = false
  /** Esc in mark mode is clearing the live session and closing; ignore further input. */
  let leavingMarkMode = false
  let pressOrigin: { x: number; y: number } | null = null
  let pressActive = false
  let marqueeActive = false
  let marqueeJustEnded = false
  let noteWasCancelled = false
  interface MarkDom {
    box: HTMLDivElement
    anchor: HTMLButtonElement
  }
  const markDom = new Map<number, MarkDom>()
  let noteEditorEl: HTMLDivElement | null = null
  let noteEditorMark: MarkedElement | null = null
  /**
   * The broad selector and match set the current pin was chosen from. Present
   * only when the short build matched several elements and pinning produced a
   * unique selector; drives the match stepper.
   */
  let matchGroup: { base: string; members: Element[]; index: number } | null = null
  /**
   * Text mode's pin: the 0-based position of the aimed element inside the
   * kernel's text-match order, committed as `matchIndex` on the result (the
   * field itself keeps holding the text). -1 when nothing is pinned.
   */
  let matchIndex = -1

  const target = () => locked ?? hovered

  /** The Enter hint is an instruction for a target that exists, so it appears
   *  with the first hover and stays while one is aimed at. */
  function updateHint() {
    hintEl.style.display = target() ? 'block' : 'none'
  }

  function highlightEl(el: Element | null, box: HTMLElement = highlight) {
    if (!el || el === host || host.contains(el)) {
      box.style.display = 'none'
      return
    }
    const r = el.getBoundingClientRect()
    box.style.display = 'block'
    box.style.top = `${r.top}px`
    box.style.left = `${r.left}px`
    box.style.width = `${r.width}px`
    box.style.height = `${r.height}px`
  }

  function renderMatchNav() {
    const visible = matchGroup !== null && matchGroup.members.length > 1
    matchNavEl.style.display = visible ? 'flex' : 'none'
    if (!matchGroup) return
    matchLabelEl.textContent = STRINGS.matchNav(matchGroup.index + 1, matchGroup.members.length)
  }

  /** One selector that resolves to exactly `el`, falling back to the short form. */
  const selectorFor = (el: Element): string => {
    const base = build(el)
    return pinnedSelectorFor(el, base, 0, false) || base
  }

  /** Caller-selected clipboard payload for a copy-mode target. */
  const copyValueFor = (el: Element): string =>
    copyFormat === 'selector'
      ? selectorFor(el)
      : copyFormat === 'text'
        ? visibleTextOf(el)
        : el.outerHTML

  /** Caps for the payload the local agent reads back. A tool result is re-sent
   *  every round, so the recording stays small; the worker truncates again. */
  const MAX_REPORTED_TEXT = 2000
  const MAX_REPORTED_HTML = 20_000
  const MAX_SELECTED_ELEMENTS = 10

  function boundsOf(el: Element) {
    const r = el.getBoundingClientRect()
    return { x: r.left, y: r.top, width: r.width, height: r.height }
  }

  function selectionPayload(el: Element, mark?: MarkedElement) {
    const text = visibleTextOf(el)
    const html = el.outerHTML
    return {
      selector: selectorFor(el),
      tag: el.tagName.toLowerCase(),
      ...(el.id ? { id: el.id } : {}),
      ...(el.classList.length ? { classes: Array.from(el.classList).slice(0, 12) } : {}),
      text: text.slice(0, MAX_REPORTED_TEXT),
      html: html.slice(0, MAX_REPORTED_HTML),
      ...(html.length > MAX_REPORTED_HTML ? { htmlTruncated: true } : {}),
      url: location.href,
      title: document.title,
      pickedAt: Date.now(),
      ...(mark
        ? {
            markId: mark.markId,
            label: mark.label,
            annotation: mark.note,
            bounds: boundsOf(el),
          }
        : {}),
    }
  }

  function sendSelection(message: Record<string, unknown>): void {
    try {
      void chrome.runtime.sendMessage(message).catch(() => {})
    } catch {
      /* picking and copying must not depend on messaging being available */
    }
  }

  function sendSelectionAwait(
    message: Record<string, unknown>,
  ): Promise<{ ok: boolean; error?: string }> {
    try {
      return chrome.runtime
        .sendMessage(message)
        .then((response: { ok?: unknown; error?: unknown } | undefined) => {
          if (response?.ok === false) {
            return {
              ok: false,
              ...(typeof response.error === 'string' && response.error
                ? { error: response.error }
                : {}),
            }
          }
          return { ok: true }
        })
        .catch((error: unknown) => ({
          ok: false,
          ...(error instanceof Error && error.message ? { error: error.message } : {}),
        }))
    } catch (error) {
      return Promise.resolve({
        ok: false,
        ...(error instanceof Error && error.message ? { error: error.message } : {}),
      })
    }
  }

  /** Copy mode reports on every pick, whether or not the clipboard accepted it. */
  function reportSelection(el: Element): void {
    sendSelection({ type: 'picker:selection', selection: selectionPayload(el) })
  }

  function newMarkId(prefix: string): string {
    const uuid =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`
    return `${prefix}-${uuid}`
  }

  function ensureBatchId(): string {
    if (!batchId) batchId = newMarkId('batch')
    return batchId
  }

  function markBatch() {
    if (marks.length === 0) return null
    return {
      batchId: ensureBatchId(),
      url: location.href,
      title: document.title,
      updatedAt: Date.now(),
      elements: marks.map((mark) => selectionPayload(mark.el, mark)),
    }
  }

  function reportMarkBatch(): Promise<{ ok: boolean; error?: string }> {
    const batch = markBatch()
    if (!batch) return Promise.resolve({ ok: true })
    return sendSelectionAwait({
      type: 'picker:context',
      batch,
      ...(preserveScreenshot ? { preserveScreenshot: true } : {}),
    })
  }

  function clearStoredContext(): Promise<{ ok: boolean; error?: string }> {
    const previous = batchId
    batchId = ''
    preserveScreenshot = false
    return sendSelectionAwait({
      type: 'picker:clear',
      ...(previous ? { batchId: previous } : {}),
    })
  }

  function updateCommandBar(): void {
    if (commandBar) commandBar.style.display = markMode ? 'none' : 'flex'
    if (markHintEl) markHintEl.style.display = markMode ? 'block' : 'none'
    if (!commandBar) return
    if (markButton) {
      markButton.textContent = markMode ? STRINGS.marking : STRINGS.mark
      markButton.setAttribute('aria-pressed', markMode ? 'true' : 'false')
      markButton.className =
        TOOL_BUTTON_CLASS +
        (markMode ? ' bg-accent-soft text-accent hover:bg-accent-soft hover:text-accent' : '')
    }
    if (markCountEl) markCountEl.textContent = marks.length ? STRINGS.markedCount(marks.length) : ''
    if (clearButton) clearButton.disabled = marks.length === 0 && !batchId && !markMode
  }

  function hasAnnotatedMark(list: MarkedElement[]): boolean {
    return list.some((mark) => mark.note.trim() !== '')
  }

  function confirmDropNotes(dropped: MarkedElement[]): boolean {
    if (!hasAnnotatedMark(dropped)) return true
    try {
      return window.confirm(STRINGS.removeConfirm)
    } catch {
      return true
    }
  }

  function enterMarkMode(): void {
    if (markMode) return
    markMode = true
    batchId = ''
    nextLabel = 1
    marks.splice(0, marks.length)
    activeNoteLabel = null
    updateCommandBar()
    rebuildMarks()
  }

  function addMark(el: Element): boolean {
    if (marks.some((mark) => mark.el === el)) return true
    if (marks.length >= MAX_SELECTED_ELEMENTS) {
      showCopiedToast(STRINGS.selectionLimit, true)
      return false
    }
    ensureBatchId()
    marks.push({
      el,
      label: nextLabel++,
      markId: newMarkId('mark'),
      note: '',
    })
    return true
  }

  function toggleMark(el: Element): void {
    const index = marks.findIndex((mark) => mark.el === el)
    if (index >= 0) {
      const removed = marks[index]
      if (!removed || !confirmDropNotes([removed])) return
      marks.splice(index, 1)
      if (activeNoteLabel === removed.label) activeNoteLabel = null
    } else if (!addMark(el)) {
      return
    }
    locked = null
    hovered = null
    rebuildMarks()
    updateCommandBar()
    if (marks.length === 0) void clearStoredContext()
    else void reportMarkBatch()
  }

  function clearMarks(): void {
    marks.splice(0, marks.length)
    activeNoteLabel = null
    nextLabel = 1
    locked = null
    hovered = null
    rebuildMarks()
    updateCommandBar()
    void clearStoredContext()
  }

  function layoutMarks(): void {
    for (const mark of marks) {
      const dom = markDom.get(mark.label)
      if (!dom) continue
      const el = mark.el
      if (!el.isConnected) {
        dom.box.style.display = 'none'
        dom.anchor.style.display = 'none'
        continue
      }
      const r = el.getBoundingClientRect()
      if (r.width <= 0 && r.height <= 0) {
        dom.box.style.display = 'none'
        dom.anchor.style.display = 'none'
        continue
      }
      dom.box.style.display = 'block'
      dom.box.style.top = `${r.top}px`
      dom.box.style.left = `${r.left}px`
      dom.box.style.width = `${r.width}px`
      dom.box.style.height = `${r.height}px`
      dom.anchor.style.display = 'inline-flex'
      const anchorWidth = dom.anchor.offsetWidth || 100
      const anchorHeight = dom.anchor.offsetHeight || 24
      const top =
        r.top - anchorHeight - 6 >= 4
          ? r.top - anchorHeight - 6
          : Math.min(window.innerHeight - anchorHeight - 4, r.bottom + 4)
      dom.anchor.style.top = `${Math.max(4, Math.min(top, window.innerHeight - anchorHeight - 4))}px`
      dom.anchor.style.left = `${Math.max(4, Math.min(r.left, window.innerWidth - anchorWidth - 4))}px`
    }
    if (noteEditorEl && noteEditorMark && noteEditorMark.el.isConnected) {
      positionNoteEditor(noteEditorMark.el)
    }
  }

  function positionNoteEditor(el: Element): void {
    if (!noteEditorEl) return
    const r = el.getBoundingClientRect()
    const width = noteEditorEl.offsetWidth || 288
    const height = noteEditorEl.offsetHeight || 120
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8))
    let top = r.bottom + 8
    if (top + height > window.innerHeight - 8) top = Math.max(8, r.top - height - 8)
    noteEditorEl.style.left = `${left}px`
    noteEditorEl.style.top = `${top}px`
  }

  function finishNoteEditor(save: boolean): void {
    if (activeNoteLabel === null) return
    const mark = marks.find((entry) => entry.label === activeNoteLabel)
    const textarea = noteEditorEl?.querySelector('textarea')
    const value = textarea?.value ?? ''
    const previous = mark?.note ?? ''
    activeNoteLabel = null
    noteEditorEl = null
    noteEditorMark = null
    if (save && mark) {
      mark.note = value.replace(/\r\n?/g, '\n').trim().slice(0, 1000)
    }
    noteWasCancelled = false
    rebuildMarks()
    updateCommandBar()
    if (save && mark && mark.note !== previous) void reportMarkBatch()
  }

  function openNoteEditor(label: number): void {
    if (activeNoteLabel !== null) finishNoteEditor(true)
    const mark = marks.find((entry) => entry.label === label)
    if (!mark) return
    activeNoteLabel = label
    noteWasCancelled = false
    rebuildMarks()
  }

  function mountNoteEditor(): void {
    if (activeNoteLabel === null) return
    const mark = marks.find((entry) => entry.label === activeNoteLabel)
    if (!mark || !mark.el.isConnected) return
    const editor = document.createElement('div')
    editor.className =
      'pointer-events-auto fixed z-[2147483649] w-72 max-w-[calc(100vw-16px)] rounded-lg border border-border bg-panel p-2 text-xs text-ink shadow-menu'
    const textarea = document.createElement('textarea')
    textarea.value = mark.note
    textarea.maxLength = 1000
    textarea.rows = 3
    textarea.placeholder = STRINGS.notePlaceholder
    textarea.setAttribute('aria-label', STRINGS.editNote)
    textarea.className =
      'h-20 w-full resize-none rounded-md border border-border bg-sunken p-1.5 text-xs text-ink outline-none'
    const hint = document.createElement('div')
    hint.className = 'mt-1 text-[11px] text-faint'
    hint.textContent = STRINGS.noteHint
    editor.append(textarea, hint)
    notesLayer.appendChild(editor)
    noteEditorEl = editor
    noteEditorMark = mark
    positionNoteEditor(mark.el)

    let composing = false
    let closed = false
    const close = (save: boolean): void => {
      if (closed) return
      closed = true
      finishNoteEditor(save)
    }
    textarea.addEventListener('compositionstart', () => {
      composing = true
    })
    textarea.addEventListener('compositionend', () => {
      composing = false
    })
    textarea.addEventListener('keydown', (e) => {
      e.stopPropagation()
      if (composing || e.isComposing || e.keyCode === 229) return
      if (e.key === 'Escape') {
        e.preventDefault()
        noteWasCancelled = true
        close(false)
        return
      }
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        close(true)
      }
    })
    textarea.addEventListener('keyup', (e) => e.stopPropagation())
    textarea.addEventListener('blur', () => {
      if (noteWasCancelled) {
        noteWasCancelled = false
        close(false)
      } else {
        close(true)
      }
    })
    textarea.focus({ preventScroll: true })
    textarea.setSelectionRange(textarea.value.length, textarea.value.length)
  }

  function rebuildMarks(): void {
    if (mode !== 'copy') return
    selectionHighlights.replaceChildren()
    notesLayer.replaceChildren()
    markDom.clear()
    noteEditorEl = null
    noteEditorMark = null
    for (const mark of marks) {
      const box = document.createElement('div')
      box.className = 'pick-highlight'
      box.dataset.role = 'selected-highlight'
      selectionHighlights.appendChild(box)
      const anchor = document.createElement('button')
      anchor.type = 'button'
      anchor.dataset.noteLabel = String(mark.label)
      anchor.className =
        'pointer-events-auto fixed inline-flex max-w-64 items-center gap-1 rounded-md border border-border bg-panel/95 px-1.5 py-1 text-xs text-ink shadow-menu backdrop-blur hover:bg-hover'
      const badge = document.createElement('span')
      badge.className =
        'inline-flex h-4 min-w-4 items-center justify-center rounded bg-accent px-1 text-[10px] font-semibold text-on-accent'
      badge.textContent = String(mark.label)
      const preview = document.createElement('span')
      preview.className = 'max-w-48 truncate'
      preview.textContent = mark.note || STRINGS.addNote
      anchor.title = mark.note ? `${STRINGS.editNote}: ${mark.note}` : STRINGS.addNote
      anchor.append(badge, preview)
      notesLayer.appendChild(anchor)
      markDom.set(mark.label, { box, anchor })
    }
    layoutMarks()
    if (activeNoteLabel !== null) mountNoteEditor()
  }

  /** Copy mode has no card: selected boxes persist while the aim gets a preview. */
  function refreshCopy() {
    if (activeNoteLabel !== null) {
      layoutMarks()
      return
    }
    rebuildMarks()
    const aimed = target()
    highlightEl(aimed && !marks.some((mark) => mark.el === aimed) ? aimed : null)
  }

  // --- marquee -------------------------------------------------------------
  const MARQUEE_THRESHOLD = 4

  /** The page background is a marquee start, never a copy/mark target. */
  function isPageRoot(el: Element | null): boolean {
    if (!el) return false
    const tag = el.tagName.toLowerCase()
    return tag === 'html' || tag === 'body' || tag === 'head'
  }

  function insideOurOverlay(el: Element): boolean {
    if (el === host || host.contains(el)) return true
    let node: Element | null = el
    while (node) {
      if (
        node.id === 'bc-element-picker-launcher' ||
        node.id === 'bc-element-picker' ||
        node.id === 'browser-copilot-floating-host'
      ) {
        return true
      }
      node = node.parentElement
    }
    return false
  }

  function isAncestorAcrossShadow(ancestor: Element, child: Element): boolean {
    let node: Node | null = child
    while (node) {
      if (node === ancestor) return true
      if (node.parentNode) {
        node = node.parentNode
        continue
      }
      const shadow = node as ShadowRoot
      if (shadow.host) {
        node = shadow.host
        continue
      }
      break
    }
    return false
  }

  /** Elements a marquee would mark: fully inside, rendered, meaningful, one per branch. */
  function marqueeTargets(rect: {
    left: number
    top: number
    right: number
    bottom: number
  }): Element[] {
    const all: Element[] = []
    for (const openRoot of openRoots()) {
      try {
        openRoot.querySelectorAll('*').forEach((entry) => all.push(entry))
      } catch {
        /* the root vanished mid-walk */
      }
    }
    const interactiveTags = new Set([
      'a',
      'button',
      'input',
      'select',
      'textarea',
      'label',
      'summary',
      'details',
      'video',
      'audio',
    ])
    const replacedTags = new Set(['img', 'svg', 'canvas', 'video', 'picture', 'object', 'embed'])
    const skippedTags = new Set([
      'html',
      'body',
      'head',
      'script',
      'style',
      'meta',
      'link',
      'title',
      'noscript',
      'template',
    ])
    const meaningful: Element[] = []
    for (const el of all) {
      if (insideOurOverlay(el)) continue
      const tag = el.tagName.toLowerCase()
      if (skippedTags.has(tag)) continue
      const r = el.getBoundingClientRect()
      if (r.width <= 0 || r.height <= 0) continue
      if (
        r.left < rect.left - 1 ||
        r.top < rect.top - 1 ||
        r.right > rect.right + 1 ||
        r.bottom > rect.bottom + 1
      ) {
        continue
      }
      let computed: CSSStyleDeclaration
      try {
        computed = getComputedStyle(el)
      } catch {
        continue
      }
      if (
        computed.display === 'none' ||
        computed.visibility === 'hidden' ||
        computed.visibility === 'collapse' ||
        computed.opacity === '0'
      ) {
        continue
      }
      const hasDirectText = Array.from(el.childNodes).some(
        (node) => node.nodeType === 3 && (node.textContent || '').trim().length > 0,
      )
      const role = (el.getAttribute('role') || '').toLowerCase()
      const interactive =
        interactiveTags.has(tag) ||
        role === 'button' ||
        role === 'link' ||
        role === 'checkbox' ||
        role === 'radio' ||
        role === 'option' ||
        role === 'tab' ||
        el.hasAttribute('contenteditable')
      const background = computed.backgroundColor
      const painted =
        (background !== '' && background !== 'transparent' && background !== 'rgba(0, 0, 0, 0)') ||
        (computed.backgroundImage && computed.backgroundImage !== 'none') ||
        computed.boxShadow !== 'none' ||
        parseFloat(computed.borderTopWidth) > 0 ||
        parseFloat(computed.borderLeftWidth) > 0
      if (!interactive && !hasDirectText && !replacedTags.has(tag) && !painted) continue
      meaningful.push(el)
    }
    return meaningful.filter(
      (el) => !meaningful.some((other) => other !== el && isAncestorAcrossShadow(other, el)),
    )
  }

  function applyMarqueeTargets(targets: Element[]): void {
    if (targets.length === 0) return
    if (!markMode) {
      markMode = true
      batchId = ''
      nextLabel = 1
      marks.splice(0, marks.length)
    }
    // Mark mode is multi-select by default: a marquee appends its targets and
    // never needs Shift to keep the elements that are already marked.
    let truncated = false
    for (const el of targets) {
      if (marks.some((mark) => mark.el === el)) continue
      if (marks.length >= MAX_SELECTED_ELEMENTS) {
        truncated = true
        break
      }
      addMark(el)
    }
    locked = null
    hovered = null
    rebuildMarks()
    updateCommandBar()
    void reportMarkBatch()
    if (truncated) showCopiedToast(STRINGS.selectionLimit, true)
  }

  function marqueeRect(clientX: number, clientY: number) {
    if (!pressOrigin) return null
    const left = Math.min(pressOrigin.x, clientX)
    const top = Math.min(pressOrigin.y, clientY)
    return {
      left,
      top,
      right: Math.max(pressOrigin.x, clientX),
      bottom: Math.max(pressOrigin.y, clientY),
    }
  }

  function updateMarqueeBox(clientX: number, clientY: number): void {
    const rect = marqueeRect(clientX, clientY)
    if (!rect) return
    marqueeBox.style.display = 'block'
    marqueeBox.style.left = `${rect.left}px`
    marqueeBox.style.top = `${rect.top}px`
    marqueeBox.style.width = `${rect.right - rect.left}px`
    marqueeBox.style.height = `${rect.bottom - rect.top}px`
  }

  function stopMarquee(): void {
    marqueeActive = false
    marqueeBox.style.display = 'none'
    marqueeBox.style.left = '0px'
    marqueeBox.style.top = '0px'
    marqueeBox.style.width = '0px'
    marqueeBox.style.height = '0px'
  }

  function refresh() {
    if (mode === 'copy') return refreshCopy()
    const el = target()
    if (!el) return
    const dialect = findBySel.value
    const textMode = dialect === 'text'
    const xp = dialect === 'xpath'
    const rawBase = textMode ? visibleTextOf(el) : xp ? buildXp(el) : build(el)
    // The innerText decoration joins the CSS dialect only: XPath has its own
    // text() axes and Text mode IS the text strategy.
    const base = textMode || xp ? rawBase : decorateHasText(rawBase, el)
    const baseMatches = textMode ? matchesByText(base) : matchesOf(base, xp)
    // A `multiple` caller wants the broad selector (every match). Otherwise
    // the aim is ONE element, so pin the committed selector to the match the
    // user actually pointed at — a broad selector would act on the first
    // visible match and silently pick a different row. Text has no positional
    // form: the field keeps holding the text and the pin travels alongside as
    // `matchIndex` (recorded as the kernel text spec's `nth`), so repeated
    // identical texts are individually selectable.
    matchGroup = null
    matchIndex = -1
    let nextSelector = base
    const index = baseMatches.indexOf(el)
    if (!multiple && baseMatches.length > 1 && index >= 0) {
      if (textMode) {
        matchGroup = { base, members: baseMatches, index }
        matchIndex = index
      } else {
        const pinned = pinnedSelectorFor(baseMatches[index] as Element, base, index, xp)
        if (pinned) {
          matchGroup = { base, members: baseMatches, index }
          nextSelector = pinned
        }
      }
    }
    curSelector = nextSelector
    selectorEl.textContent = curSelector || (textMode ? STRINGS.noText : '')
    const n = textMode ? matchesByText(curSelector).length : count(curSelector, xp)
    countEl.innerHTML = matchGroup
      ? STRINGS.groupCount(matchGroup.members.length, matchGroup.index + 1)
      : n === 1
        ? 'Matches <b>1</b> element'
        : `Matches <b>${n}</b> elements`
    confirmBtn.disabled = !curSelector || n < 1
    renderMatchNav()
    highlightEl(el)
    updateHint()
  }
  /** Move the pin within the current broad match set (wrapping). */
  function stepMatch(delta: number) {
    if (!matchGroup) return
    const dialect = findBySel.value
    const xp = dialect === 'xpath'
    const textMode = dialect === 'text'
    const total = matchGroup.members.length
    const nextIndex = (matchGroup.index + delta + total) % total
    const nextEl = matchGroup.members[nextIndex]
    if (!nextEl) return
    // Text mode: the field keeps holding the text — the pin is the index
    // itself, committed as `matchIndex` (there is no unique CSS/XPath form of
    // "the second element saying this").
    if (textMode) {
      matchGroup.index = nextIndex
      matchIndex = nextIndex
      locked = nextEl
      countEl.innerHTML = STRINGS.groupCount(total, nextIndex + 1)
      confirmBtn.disabled = false
      renderMatchNav()
      highlightEl(nextEl)
      updateHint()
      return
    }
    const pinned = pinnedSelectorFor(nextEl, matchGroup.base, nextIndex, xp)
    // No unique form for that member: keep the broad selector and stay put
    // rather than showing a selector that means something else.
    if (!pinned) return
    matchGroup.index = nextIndex
    locked = nextEl
    curSelector = pinned
    selectorEl.textContent = curSelector
    countEl.innerHTML = STRINGS.groupCount(total, nextIndex + 1)
    confirmBtn.disabled = false
    renderMatchNav()
    highlightEl(nextEl)
    updateHint()
  }

  // Verify mode: outline every match on the page, hold that view for a beat,
  // then answer. The editor raises its own window the moment the reply lands
  // (element-pick.ts focusEditorWindow), so answering immediately would hide
  // the page before the operator could see what matched.
  if (mode === 'verify' && initial) {
    const VERIFY_HOLD_MS = 3000
    // A pathological selector must not paint thousands of boxes; the reply
    // still carries the full count.
    const MAX_VERIFY_BOXES = 50
    const matched =
      findBy === 'text' ? matchesByText(initial) : matchesOf(initial, findBy === 'xpath')
    // The select-mode scaffold (dark overlay, card, single highlight) has no
    // role here; only the match boxes and the result toast should show.
    rootEl.remove()

    const layer = document.createElement('div')
    layer.className = 'pick-verify-layer'
    matched.slice(0, MAX_VERIFY_BOXES).forEach((el) => {
      const r = el.getBoundingClientRect()
      const box = document.createElement('div')
      box.className = 'pick-verify-box'
      box.style.top = `${r.top}px`
      box.style.left = `${r.left}px`
      box.style.width = `${r.width}px`
      box.style.height = `${r.height}px`
      layer.appendChild(box)
    })
    const toast = document.createElement('div')
    toast.className = `pick-verify-toast${matched.length > 0 ? '' : ' is-error'}`
    toast.innerHTML = `<span>${
      matched.length > 0 ? STRINGS.verifyFound(matched.length) : STRINGS.verifyMiss
    }</span><span class="pick-verify-esc">${STRINGS.verifyEsc}</span>`
    layer.appendChild(toast)
    root.appendChild(layer)

    let answered = false
    function answer(): void {
      if (answered) return
      answered = true
      clearTimeout(timer)
      window.removeEventListener('keydown', onVerifyKey, true)
      void chrome.runtime.sendMessage({
        type: 'picker:result',
        pickerId,
        selector: initial,
        count: matched.length,
        verified: true,
      })
      host.remove()
    }
    // Escape dismisses the preview without waiting out the hold; the count is
    // already known, so it answers rather than cancels.
    function onVerifyKey(e: KeyboardEvent): void {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopImmediatePropagation()
      answer()
    }
    const timer = setTimeout(answer, VERIFY_HOLD_MS)
    window.addEventListener('keydown', onVerifyKey, true)
    return
  }

  // Deepest element under a mouse event, crossing OPEN shadow boundaries.
  // composedPath()[0] is the real target inside an open shadow root; for a
  // closed root the path is truncated to the host, matching elementFromPoint.
  const eventTarget = (e: MouseEvent): Element | null => {
    const path = e.composedPath?.()
    const first = path && path[0]
    if (first instanceof Element) return first
    return document.elementFromPoint?.(e.clientX, e.clientY) ?? null
  }
  // Our own UI (the picker card lives in `host`'s open shadow root): any event
  // whose path passes through `host` belongs to the card. Takes `Event` because
  // the keyboard commit asks the same question.
  const isOurUi = (e: Event): boolean => {
    const path = e.composedPath?.()
    if (path && path.indexOf(host) !== -1) return true
    const t = e.target as Node | null
    return !!t && host.contains(t)
  }
  /**
   * The launcher that ARMED this picker is ours too. Without this, the click
   * that follows the arming press is treated as the first selection, and the
   * crosshair copies its own shadow markup. Arming and picking must be two
   * separate events: a press that comes from the launcher can never select.
   */
  const isLauncherPress = (e: Event): boolean => {
    const path = e.composedPath?.()
    if (!path) return false
    return path.some((node) => node instanceof Element && node.id === 'bc-element-picker-launcher')
  }
  const onMove = (e: MouseEvent) => {
    if (mode === 'copy') {
      if (locked || activeNoteLabel !== null || marqueeActive) return
      const aimed = eventTarget(e)
      hovered =
        aimed &&
        (aimed === card || card.contains(aimed) || host.contains(aimed) || isPageRoot(aimed))
          ? null
          : aimed
      highlightEl(hovered && !marks.some((mark) => mark.el === hovered) ? hovered : null)
      return
    }
    if (locked) return
    const aimed = eventTarget(e)
    hovered =
      aimed && (aimed === card || card.contains(aimed) || host.contains(aimed)) ? null : aimed
    // A hover aims the pick exactly like a lock does, so it goes through the
    // same refresh — the Enter commit needs `confirmBtn` to be truthful about
    // what is currently selectable.
    if (hovered) refresh()
    else {
      highlightEl(null)
      updateHint()
    }
  }
  // Locking happens on the FIRST press, and the page must never learn about
  // that press: the popovers users need to pick inside close on their own
  // click-outside handler, which runs on pointerdown/mousedown — before any
  // click-level interceptor. `window` capture is the first station of the
  // capture path, so swallowing there beats every document-level directive;
  // stopImmediatePropagation (not stopPropagation) also silences listeners
  // already bound to this node, and preventDefault suppresses the focus shift
  // that focusout-based dismissals key on. Page timers closing a popover are
  // still page timers — this only promises the page never sees THIS press.
  const swallowPress = (e: Event) => {
    e.preventDefault()
    e.stopImmediatePropagation()
  }
  const lockTo = (e: MouseEvent) => {
    const el = eventTarget(e)
    if (!el || el === host || host.contains(el)) return
    // In copy/mark mode the page background is where a marquee starts, never
    // something to mark: selecting <html>/<body> would replace real marks with
    // a full-page target. The workflow picker keeps its old permissive aim.
    if (mode === 'copy' && isPageRoot(el)) return
    locked = el
    if (mode !== 'copy') refresh()
  }
  /** Copy/mark mode: remember where a drag began so a long press can marquee. */
  const beginPress = (e: MouseEvent): void => {
    if (mode !== 'copy' || screenshotBusy) return
    if (isOurUi(e) || isLauncherPress(e)) return
    if (!pressActive) {
      pressOrigin = { x: e.clientX, y: e.clientY }
      pressActive = true
    }
  }
  // The trailing mousedown/click of a press we already locked on must not
  // re-lock: by then the page may have moved the DOM under the cursor.
  let sawPointerPress = false
  let sawMousePress = false
  let sawAdditiveContextMenu = false
  const onPointerDown = (e: MouseEvent) => {
    if (isLauncherPress(e)) {
      swallowPress(e)
      return
    }
    sawPointerPress = true
    sawAdditiveContextMenu = false
    // A fresh press is always a new gesture; only the trailing click of the
    // drag just finished must stay suppressed.
    marqueeJustEnded = false
    // Card presses are let through before anything else — the old guard order
    // killed the card's own confirm/cancel handlers and stranded the spinner.
    if (isOurUi(e)) return
    swallowPress(e)
    lockTo(e)
    beginPress(e)
  }
  const onMouseDown = (e: MouseEvent) => {
    if (isLauncherPress(e)) {
      swallowPress(e)
      return
    }
    sawMousePress = true
    if (!sawPointerPress) marqueeJustEnded = false
    if (isOurUi(e)) return
    swallowPress(e)
    if (!sawPointerPress) {
      lockTo(e)
      beginPress(e)
    }
  }
  const onClick = (e: MouseEvent) => {
    if (isLauncherPress(e)) {
      e.preventDefault()
      e.stopImmediatePropagation()
      return
    }
    const pressed = sawPointerPress || sawMousePress
    const contextMenuHandled = sawAdditiveContextMenu
    sawPointerPress = false
    sawMousePress = false
    sawAdditiveContextMenu = false
    if (isOurUi(e)) return
    swallowPress(e)
    if (marqueeJustEnded) {
      marqueeJustEnded = false
      return
    }
    if (contextMenuHandled) return
    // A click with no press at all (a synthetic `el.click()`) still picks.
    if (!pressed) lockTo(e)
    // Copy mode has no confirm button, so the click is the whole gesture.
    // Handling it at click (not pointerdown) keeps the press swallowed:
    // cleanup() unbinds the listeners, and any later event of the same press
    // would otherwise reach the page and activate it.
    if (mode === 'copy') commitCopy(e)
  }
  // On macOS Ctrl+click is a right-click: the browser emits contextmenu instead
  // of click, so the additive commit must accept that native gesture too.
  const onContextMenu = (e: MouseEvent) => {
    if (isOurUi(e)) return
    swallowPress(e)
    if (mode !== 'copy' || (!e.ctrlKey && !e.metaKey)) return
    const pressed = sawPointerPress || sawMousePress
    sawPointerPress = false
    sawMousePress = false
    sawAdditiveContextMenu = true
    if (!pressed) lockTo(e)
    commitCopy(e)
  }

  /** A drag past the threshold becomes a marquee; a shorter press stays a click. */
  const onDragMove = (e: MouseEvent): void => {
    if (mode !== 'copy' || !pressActive || !pressOrigin) return
    if (!marqueeActive) {
      const dx = e.clientX - pressOrigin.x
      const dy = e.clientY - pressOrigin.y
      if (Math.sqrt(dx * dx + dy * dy) <= MARQUEE_THRESHOLD) return
      marqueeActive = true
      if (!markMode) {
        markMode = true
        batchId = ''
        nextLabel = 1
        marks.splice(0, marks.length)
        activeNoteLabel = null
        updateCommandBar()
      }
      locked = null
      hovered = null
      highlightEl(null)
    }
    updateMarqueeBox(e.clientX, e.clientY)
  }

  const onDragEnd = (e: MouseEvent): void => {
    if (mode !== 'copy') return
    if (!pressActive) return
    const wasMarquee = marqueeActive
    const origin = pressOrigin
    pressActive = false
    pressOrigin = null
    if (!wasMarquee || !origin) return
    const rect = {
      left: Math.min(origin.x, e.clientX),
      top: Math.min(origin.y, e.clientY),
      right: Math.max(origin.x, e.clientX),
      bottom: Math.max(origin.y, e.clientY),
    }
    stopMarquee()
    marqueeActive = false
    locked = null
    hovered = null
    highlightEl(null)
    marqueeJustEnded = true
    if (rect) {
      const targets = marqueeTargets(rect)
      applyMarqueeTargets(targets)
    }
  }

  const onWindowBlur = (): void => {
    if (mode !== 'copy' || screenshotBusy) return
    if (marqueeActive) stopMarquee()
    pressActive = false
    pressOrigin = null
    marqueeJustEnded = false
  }

  function waitForPaint(): Promise<void> {
    return new Promise((resolve) => {
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      } else {
        setTimeout(resolve, 40)
      }
    })
  }

  /**
   * Copy-mode screenshot with an empty context: hide all picker UI and ask the
   * worker to capture the source tab and open the editor overlay. Captures that
   * should carry marks go through the crosshair Screenshot shortcut instead.
   * Failure restores the picker.
   */
  async function captureScreenshot(): Promise<void> {
    if (mode !== 'copy' || screenshotBusy) return
    screenshotBusy = true
    if (activeNoteLabel !== null) finishNoteEditor(true)
    host.style.display = 'none'
    if (launcherHost instanceof HTMLElement) launcherHost.style.visibility = 'hidden'
    await waitForPaint()
    let response: { ok?: boolean; error?: string } | undefined
    try {
      response = (await chrome.runtime.sendMessage({
        type: 'picker:capture',
        viewport: { width: window.innerWidth, height: window.innerHeight },
      })) as { ok?: boolean; error?: string } | undefined
    } catch {
      response = undefined
    }
    if (response?.ok) {
      cleanup()
      return
    }
    host.style.display = ''
    screenshotBusy = false
    showCopiedToast(
      response?.error
        ? `${STRINGS.screenshotFailed}: ${response.error}`
        : `${STRINGS.screenshotFailed}: ${STRINGS.screenshotReloadHint}`,
      true,
    )
  }

  /**
   * Copy mode: an ordinary click copies and closes. Mark mode (or a modified
   * click, which enters it) toggles the element into the multi-selection; no
   * modifier is needed once mark mode is active. A drag is finalized by
   * `finishMarquee`, never here.
   */
  function commitCopy(e?: MouseEvent): void {
    if (mode !== 'copy' || screenshotBusy) return
    const additive = e?.ctrlKey === true || e?.metaKey === true
    const el = target()
    if (!el || isPageRoot(el)) {
      locked = null
      hovered = null
      return
    }
    if (!markMode && !additive) {
      const value = copyValueFor(el)
      // Capture the element BEFORE touching the clipboard: a clipboard refusal
      // (or a focus change) must never cost us the element the user picked.
      reportSelection(el)
      const tag = el.tagName.toLowerCase()
      const size = value.length.toLocaleString()
      void (async () => {
        const copied = await copyPlainText(value)
        cleanup()
        showCopiedToast(
          copied
            ? copyFormat === 'selector'
              ? STRINGS.copiedSelector(size)
              : copyFormat === 'text'
                ? STRINGS.copiedText(size, tag)
                : STRINGS.copiedHtml(size, tag)
            : STRINGS.copyFailed,
          !copied,
        )
      })()
      return
    }
    if (!markMode) enterMarkMode()
    toggleMark(el)
    locked = null
    hovered = null
    updateHint()
  }

  /**
   * Mirrors src/lib/clipboard.ts. This function is serialized into the page, so
   * it cannot import the shared helper; execCommand runs inside the click
   * gesture and needs no clipboardWrite permission.
   */
  async function copyPlainText(value: string): Promise<boolean> {
    // Preferred route: the async Clipboard API runs inside the user gesture and
    // does NOT focus anything, so a dropdown stays open and the user can pick
    // the next element. Falls back to the execCommand textarea when the page's
    // permissions policy or context refuses it.
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value)
        return true
      }
    } catch {
      /* fall through to the textarea */
    }
    const previous = document.activeElement
    const field = document.createElement('textarea')
    field.value = value
    field.setAttribute('readonly', '')
    // The textarea only exists to run execCommand inside the gesture; it must
    // not keep the focus afterwards (a blur-closed dropdown would close on this
    // focusout). `select()` inevitably focuses it, so restore below.
    field.setAttribute('tabindex', '-1')
    field.style.position = 'fixed'
    field.style.top = '0'
    field.style.opacity = '0'
    ;(document.body ?? document.documentElement).appendChild(field)
    field.select()
    try {
      return document.execCommand('copy')
    } catch {
      return false
    } finally {
      field.remove()
      if (previous instanceof HTMLElement && previous.isConnected) {
        previous.focus({ preventScroll: true })
      }
    }
  }

  /** Brief confirmation (or failure) after the picker has closed. */
  function showCopiedToast(text: string, isError = false): void {
    document.getElementById('bc-element-picker-toast')?.remove()
    const toastHost = document.createElement('div')
    toastHost.id = 'bc-element-picker-toast'
    toastHost.style.all = 'initial'
    const toastRoot = toastHost.attachShadow({ mode: 'open' })
    toastRoot.innerHTML = `
      <style>
        :host { all: initial; }
        .toast { position: fixed; left: 50%; top: 16px; transform: translateX(-50%);
          display: flex; align-items: center; gap: 8px; background: #111827; color: #fff;
          font: 13px -apple-system, "Segoe UI", Roboto, sans-serif; padding: 10px 14px;
          border-radius: 10px; box-shadow: 0 10px 30px rgba(0,0,0,0.3);
          pointer-events: none; z-index: 2147483648; max-width: 70vw; }
        .toast.is-error { background: #dc2626; }
        .check { color: #a7f3d0; display: inline-flex; flex: none; }
        .toast.is-error .check { color: #fff; }
      </style>
      <div class="toast${isError ? ' is-error' : ''}"><span class="check">${
        isError ? ICON.close : ICON.check
      }</span><span data-role="toast-text"></span></div>`
    const label = toastRoot.querySelector('[data-role="toast-text"]')
    if (label) label.textContent = text
    document.documentElement.appendChild(toastHost)
    setTimeout(() => toastHost.remove(), isError ? 4200 : 1800)
  }

  /** Select mode: the card's commit, shared by the button and the Enter key. */
  function confirmPick() {
    // The button's disabled state is the single authority on what is pickable
    // (an empty selector, or one matching nothing, must not be committed).
    if (confirmBtn.disabled) return
    void chrome.runtime.sendMessage({
      type: 'picker:result',
      pickerId,
      selector: curSelector,
      findBy: findBySel.value,
      multiple,
      // Text mode only: which of the repeated texts was aimed at. The block
      // records it as the text spec's `nth`, which is what makes "one of
      // several identical texts" selectable.
      ...(matchIndex >= 0 && findBySel.value === 'text' ? { matchIndex } : {}),
    })
    cleanup()
  }
  /** Copy mode is a local action: closing it must not message an editor. */
  /**
   * Mark mode is a live session: marks and notes are reported as they are made
   * so MCP can read them while the picker is open. Esc is the cancel action —
   * it discards every mark and note, clears the stored batch, and closes.
   */
  function exitMarkModeClearing(): void {
    if (leavingMarkMode) return
    leavingMarkMode = true
    // Clear the live session immediately, tell the worker to drop the stored
    // batch and persistent layer, then close the picker.
    const hadContext = marks.length > 0 || batchId !== '' || preserveScreenshot
    marks.splice(0, marks.length)
    activeNoteLabel = null
    nextLabel = 1
    locked = null
    hovered = null
    rebuildMarks()
    updateCommandBar()
    if (hadContext) void clearStoredContext()
    cleanup()
  }

  function cancelPick() {
    cleanup()
    if (mode !== 'copy') {
      void chrome.runtime.sendMessage({ type: 'picker:cancel', pickerId })
    }
  }
  const onKey = (e: KeyboardEvent) => {
    if (screenshotBusy) return
    const path = e.composedPath?.() ?? []
    const editingText = path.some(
      (node) =>
        node instanceof HTMLTextAreaElement ||
        node instanceof HTMLInputElement ||
        (node instanceof HTMLElement && node.isContentEditable),
    )
    if (editingText) return
    if (e.key === 'Escape') {
      if (markMode) {
        exitMarkModeClearing()
        return
      }
      cancelPick()
      return
    }
    // Enter commits without ever pressing the page — the click-free path for a
    // popover that any press would disturb. Inside the card a focused button
    // keeps its native activation, so committing here too would double-send.
    if (e.key !== 'Enter' || isOurUi(e)) return
    swallowPress(e)
    if (mode === 'copy') {
      commitCopy()
      return
    }
    confirmPick()
  }

  if (commandBar) {
    commandBar.addEventListener('click', (e) => {
      e.stopPropagation()
      const btn = (e.target as Element | null)?.closest?.('[data-pick-act]') as HTMLElement | null
      if (!btn) return
      const act = btn.dataset.pickAct
      if (act === 'mark') {
        enterMarkMode()
      } else if (act === 'screenshot') {
        void captureScreenshot()
      } else if (act === 'clear') {
        clearMarks()
      } else if (act === 'close') {
        cancelPick()
      }
    })
  }
  notesLayer.addEventListener('click', (e) => {
    const btn = (e.target as Element | null)?.closest?.('[data-note-label]') as HTMLElement | null
    if (!btn) return
    e.preventDefault()
    e.stopPropagation()
    const label = Number(btn.dataset.noteLabel)
    if (Number.isFinite(label)) openNoteEditor(label)
  })

  card.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')
    if (!btn) return
    const act = btn.dataset.act
    if (act === 'cancel') {
      cancelPick()
      return
    }
    if (act === 'confirm') {
      confirmPick()
      return
    }
    if (act === 'parent') {
      const el = target()
      if (el?.parentElement) {
        locked = el.parentElement
        refresh()
      }
    }
    if (act === 'child') {
      const el = target()
      const kid = el?.firstElementChild
      if (kid) {
        locked = kid
        refresh()
      }
    }
    if (act === 'prev-match' || act === 'next-match') {
      stepMatch(act === 'prev-match' ? -1 : 1)
      return
    }
    if (act === 'verify') {
      const dialect = findBySel.value
      const n =
        dialect === 'text'
          ? matchesByText(curSelector).length
          : count(curSelector, dialect === 'xpath')
      noteEl.style.display = 'block'
      noteEl.style.color = n > 0 ? '#059669' : '#dc2626'
      noteEl.textContent = n > 0 ? `Verified: ${n} element(s) match` : 'Element not found'
    }
  })
  findBySel.addEventListener('change', refresh)
  root.querySelectorAll<HTMLInputElement>('[data-opt]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const key = cb.dataset.opt as keyof Opts
      if (key === 'attrNames') return
      ;(opts as unknown as Record<string, unknown>)[key] = cb.checked
      refresh()
    })
  })

  // make the card draggable
  let dragDx = 0,
    dragDy = 0,
    dragging = false
  const head = card.querySelector('.pick-card-head') as HTMLElement
  head.addEventListener('mousedown', (e) => {
    if ((e.target as HTMLElement).closest('button')) return
    dragging = true
    const r = card.getBoundingClientRect()
    dragDx = e.clientX - r.left
    dragDy = e.clientY - r.top
  })
  window.addEventListener(
    'mousemove',
    (e) => {
      if (!dragging) return
      card.style.left = `${e.clientX - dragDx}px`
      card.style.top = `${e.clientY - dragDy}px`
      card.style.bottom = 'auto'
    },
    true,
  )
  window.addEventListener(
    'mouseup',
    () => {
      dragging = false
    },
    true,
  )

  /** Rebind stored marks by selector; unresolvable marks are skipped. */
  function restoreSavedMarks(saved: NonNullable<typeof resumedBatch>): void {
    if (saved.url && saved.url !== location.href) return
    // A copy-mode pick is a legacy single selection, not a marked batch; never
    // turn it into preloaded marks when the mark session resumes.
    if (typeof saved.batchId === 'string' && saved.batchId.startsWith('legacy-')) return
    const rawElements = Array.isArray(saved.elements) ? saved.elements : []
    interface Restorable {
      el: Element
      label: number
      markId: string
      note: string
    }
    const found: Restorable[] = []
    for (const raw of rawElements) {
      if (!raw || typeof raw.selector !== 'string' || !raw.selector) continue
      let el: Element | undefined
      try {
        el = matchesOf(raw.selector, false).find((entry) => entry !== host && !host.contains(entry))
      } catch {
        el = undefined
      }
      if (!el) continue
      const rawLabel =
        typeof raw.label === 'number' && Number.isInteger(raw.label) && raw.label > 0
          ? raw.label
          : 0
      found.push({
        el,
        label: rawLabel,
        markId: typeof raw.markId === 'string' && raw.markId ? raw.markId : newMarkId('mark'),
        note:
          typeof raw.annotation === 'string'
            ? raw.annotation.replace(/\r\n?/g, '\n').trim().slice(0, 1000)
            : '',
      })
    }
    if (found.length === 0) return

    // Keep stored labels when unique; assign fresh ones only to collisions or
    // legacy marks. nextLabel always continues above the whole set so new
    // marks never reuse a visible number.
    const used = new Set<number>()
    let maxLabel = 0
    for (const entry of found) {
      if (entry.label > 0 && !used.has(entry.label)) {
        used.add(entry.label)
        maxLabel = Math.max(maxLabel, entry.label)
      } else {
        entry.label = 0
      }
    }
    for (const entry of found) {
      if (entry.label === 0) {
        maxLabel += 1
        entry.label = maxLabel
        used.add(entry.label)
      }
    }
    for (const entry of found.slice(0, MAX_SELECTED_ELEMENTS)) {
      marks.push(entry)
    }
    nextLabel = maxLabel + 1
    batchId = typeof saved.batchId === 'string' ? saved.batchId : batchId
    preserveScreenshot = Boolean(saved.screenshot)
    markMode = true
    updateCommandBar()
    rebuildMarks()
    if (typeof focusNote === 'number' && marks.some((mark) => mark.label === focusNote)) {
      openNoteEditor(focusNote)
    }
  }

  if (resume && resumedBatch) restoreSavedMarks(resumedBatch)

  function cleanup() {
    document.removeEventListener('mousemove', onMove, true)
    window.removeEventListener('pointerdown', onPointerDown, true)
    window.removeEventListener('mousedown', onMouseDown, true)
    window.removeEventListener('mousemove', onDragMove, true)
    window.removeEventListener('mouseup', onDragEnd, true)
    window.removeEventListener('pointermove', onDragMove, true)
    window.removeEventListener('pointerup', onDragEnd, true)
    window.removeEventListener('pointercancel', onWindowBlur, true)
    window.removeEventListener('blur', onWindowBlur)
    window.removeEventListener('click', onClick, true)
    window.removeEventListener('contextmenu', onContextMenu, true)
    window.removeEventListener('keydown', onKey, true)
    window.removeEventListener('scroll', onViewportChange, true)
    window.removeEventListener('resize', onViewportChange)
    host.remove()
    if (launcherHost instanceof HTMLElement && launcherHost.isConnected) {
      launcherHost.style.visibility = ''
    }
  }
  const onViewportChange = (): void => {
    if (mode === 'copy') layoutMarks()
  }
  // Hover stays on document (mousemove must reach the page to highlight, and a
  // hover cannot close a click-outside popover); only the press is intercepted,
  // and keys are intercepted at window capture for the same reason.
  document.addEventListener('mousemove', onMove, true)
  window.addEventListener('pointerdown', onPointerDown, true)
  window.addEventListener('mousedown', onMouseDown, true)
  // A canceled pointerdown suppresses compatibility mouse events, so the drag
  // itself must follow pointer events; mouse listeners keep synthetic tests and
  // older engines working (each handler is idempotent).
  window.addEventListener('pointermove', onDragMove, true)
  window.addEventListener('pointerup', onDragEnd, true)
  window.addEventListener('pointercancel', onWindowBlur, true)
  window.addEventListener('mousemove', onDragMove, true)
  window.addEventListener('mouseup', onDragEnd, true)
  window.addEventListener('blur', onWindowBlur)
  window.addEventListener('click', onClick, true)
  window.addEventListener('contextmenu', onContextMenu, true)
  window.addEventListener('keydown', onKey, true)
  window.addEventListener('scroll', onViewportChange, true)
  window.addEventListener('resize', onViewportChange)
  updateCommandBar()
}

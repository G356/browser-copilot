/**
 * Tailwind class strings shared by the in-page screenshot editor. Centralised
 * so the floating toolbar, style row and the load-failure card cannot drift.
 *
 * All colors come from the semantic theme tokens; the annotation palette itself
 * is applied as functional inline values from `model.ts` (image content colors,
 * independent of the UI theme).
 *
 * @module annotator/ui
 */

export const FLOATING_BAR =
  'flex items-center gap-0.5 rounded-xl border border-border bg-panel p-1 text-ink shadow-menu'

export const STYLE_BAR =
  'flex items-center gap-2 rounded-xl border border-border bg-panel px-2.5 py-1.5 text-ink shadow-menu'

export const ICON_BUTTON_BASE =
  'group relative inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors disabled:cursor-default disabled:opacity-40'

export const ICON_BUTTON_IDLE = 'border-transparent text-muted hover:bg-hover hover:text-ink'

export const ICON_BUTTON_ACTIVE = 'border-accent bg-accent-soft text-accent'

export const CONFIRM_BUTTON =
  'group relative inline-flex h-8 w-8 items-center justify-center rounded-lg border border-accent bg-accent text-on-accent transition-colors hover:bg-accent-strong disabled:cursor-default disabled:opacity-40'

export const TOOLTIP =
  'pointer-events-none absolute -top-8 left-1/2 z-10 -translate-x-1/2 whitespace-nowrap rounded-md bg-ink px-2 py-1 text-[11px] font-medium text-bg opacity-0 shadow-menu transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100'

export const STYLE_BUTTON_BASE =
  'inline-flex h-7 w-7 items-center justify-center rounded-md border transition-colors disabled:cursor-default disabled:opacity-40'

export const STYLE_BUTTON_ACTIVE = 'border-accent bg-accent-soft text-accent'

export const STYLE_BUTTON_IDLE = 'border-transparent text-muted hover:bg-hover hover:text-ink'

export const SWATCH_BUTTON_BASE =
  'relative inline-flex h-5 w-5 items-center justify-center rounded-full border border-border transition-transform hover:scale-110 disabled:cursor-default disabled:opacity-50'

export const SWATCH_SELECTED = 'outline-2 outline-offset-2 outline-accent'

export const CONTROL_BUTTON =
  'inline-flex h-8 items-center justify-center rounded-lg border border-border bg-panel px-3 text-[13px] font-medium text-ink transition-colors hover:bg-hover disabled:cursor-default disabled:opacity-50'

export const BANNER_BASE =
  'pointer-events-none max-w-lg rounded-lg border px-3 py-2 text-[13px] leading-relaxed shadow-menu'

export const BANNER_ERROR = 'border-err bg-err-surface text-err'

export const BANNER_WARN = 'border-warn bg-warn-surface text-warn'

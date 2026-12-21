/**
 * Tailwind class strings shared by the annotator controls. Kept in one module
 * so the primary/secondary button look cannot drift between the header, the
 * crop stage and the toolbar.
 *
 * @module annotator/ui
 */

export const PRIMARY_BUTTON =
  'inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-accent bg-accent px-3.5 text-[13px] font-semibold text-on-accent transition-colors hover:bg-accent-strong disabled:cursor-default disabled:opacity-50'

export const SECONDARY_BUTTON =
  'inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-border bg-panel px-3.5 text-[13px] font-medium text-ink transition-colors hover:bg-hover disabled:cursor-default disabled:opacity-50'

export const TOOL_BUTTON_BASE =
  'inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors disabled:cursor-default disabled:opacity-40'

export const TOOL_BUTTON_ACTIVE = 'border-accent bg-accent-soft text-accent'

export const TOOL_BUTTON_IDLE = 'border-transparent text-muted hover:bg-hover hover:text-ink'

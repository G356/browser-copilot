/**
 * Side panel listing the marked elements so their notes can be edited before
 * the screenshot is saved. Notes are plain text, capped at 1,000 characters,
 * and persisted on the elements of the saved batch.
 *
 * @module annotator/NotesPanel
 */

import type { Messages } from '../lib/i18n'
import type { PickedElement } from '../lib/messages'
import { MAX_ANNOTATION_CHARS, normalizeAnnotation } from '../lib/picked-context'
import { elementLabel } from './model'

export interface NotesPanelProps {
  t: Messages
  elements: readonly PickedElement[]
  disabled: boolean
  onElementsChange: (elements: PickedElement[]) => void
}

export function NotesPanel({ t, elements, disabled, onElementsChange }: NotesPanelProps) {
  const updateNote = (index: number, value: string): void => {
    onElementsChange(
      elements.map((element, elementIndex) =>
        elementIndex === index ? { ...element, annotation: value } : element,
      ),
    )
  }

  return (
    <aside
      aria-label={t.annotatorNotesTitle}
      className="flex w-full flex-col rounded-lg border border-border bg-panel lg:w-80 lg:shrink-0"
    >
      <div className="border-b border-border px-3 py-2">
        <h2 className="text-sm font-semibold text-ink">{t.annotatorNotesTitle}</h2>
      </div>
      <div className="flex max-h-[calc(100vh-12rem)] flex-col gap-3 overflow-y-auto p-3">
        {elements.length === 0 ? (
          <p className="text-[13px] leading-relaxed text-muted">{t.annotatorNoNotes}</p>
        ) : null}
        {elements.map((element, index) => {
          const label = elementLabel(element, index)
          const inputId = `annotator-note-${index}`
          const previewText = element.text.trim()
          return (
            <div key={element.markId ?? `${label}-${index}`} className="flex flex-col gap-1.5">
              <label
                htmlFor={inputId}
                className="flex min-w-0 items-center gap-2 text-xs text-muted"
              >
                <span
                  aria-hidden="true"
                  className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-accent px-1.5 text-[11px] font-semibold text-on-accent"
                >
                  {label}
                </span>
                <span
                  className="shrink-0 font-mono text-[11px] text-muted"
                  title={element.selector}
                >
                  &lt;{element.tag}&gt;
                </span>
                {previewText.length > 0 ? (
                  <span className="truncate" title={previewText}>
                    {previewText}
                  </span>
                ) : null}
              </label>
              <textarea
                id={inputId}
                value={element.annotation ?? ''}
                maxLength={MAX_ANNOTATION_CHARS}
                rows={2}
                disabled={disabled}
                placeholder={t.annotatorTextInputPlaceholder}
                onChange={(event) => updateNote(index, event.target.value)}
                onBlur={(event) => {
                  const normalized = normalizeAnnotation(event.target.value, MAX_ANNOTATION_CHARS)
                  if (normalized !== (element.annotation ?? '')) updateNote(index, normalized)
                }}
                className="w-full resize-y rounded-md border border-border bg-sunken px-2 py-1.5 text-[13px] text-ink outline-none placeholder:text-faint transition-colors focus:border-accent disabled:cursor-default disabled:opacity-60"
              />
            </div>
          )
        })}
      </div>
    </aside>
  )
}

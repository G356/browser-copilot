/**
 * Screenshot editor: loads a draft from the background, walks through crop →
 * annotate, flattens/copies the image, and commits or discards the draft. It
 * renders inside the in-page overlay hosted by the element-picker launcher;
 * tests mount it directly.
 *
 * @module annotator/App
 */

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { Check, CircleAlert, Copy, LoaderCircle } from 'lucide-react'
import { messagesFor, type Locale } from '../lib/i18n'
import type { PickedBounds, PickedElement, PickedScreenshotDraft } from '../lib/messages'
import { AnnotateStage } from './AnnotateStage'
import { chromeAnnotatorBridge, readDraftId, type AnnotatorBridge } from './bridge'
import { CropStage } from './CropStage'
import { flattenScreenshot } from './encode'
import { loadImageElement, type ImageLoader, type RasterImage } from './image'
import {
  annotationReducer,
  buildElementOverlays,
  buildSavePayload,
  createAnnotationState,
  fullImageCrop,
  hasAnnotationEdits,
  isFullImageCrop,
} from './model'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from './ui'

export interface AnnotatorAppProps {
  /** Injectable transport for tests; defaults to `chrome.runtime.sendMessage`. */
  bridge?: AnnotatorBridge
  /** Injectable image decoder for tests; defaults to an `<img>` load. */
  loadImage?: ImageLoader
  /** Overrides `window.location.search` (tests). */
  search?: string
  /** Overrides `window.close()` (tests). */
  onClose?: () => void
  /**
   * True in the standalone extension page; false when mounted as an in-page
   * overlay, where the page's own `<html lang>` must not be rewritten.
   */
  syncDocumentLang?: boolean
  /**
   * The overlay supplies its own shell and background; the page keeps running
   * underneath, so only the standalone page adds the beforeunload guard.
   */
  guardUnload?: boolean
}

const defaultLoadImage: ImageLoader = loadImageElement

function closeWindow(): void {
  if (typeof window !== 'undefined') window.close()
}

function detectLocale(): Locale {
  if (typeof navigator !== 'undefined' && navigator.language?.toLowerCase().startsWith('zh')) {
    return 'zh-CN'
  }
  return 'en'
}

function failureDetail(error: unknown): { detail?: string } {
  if (error instanceof Error && error.message) return { detail: error.message }
  return {}
}

export function AnnotatorApp({
  bridge = chromeAnnotatorBridge,
  loadImage = defaultLoadImage,
  search,
  onClose = closeWindow,
  syncDocumentLang = true,
  guardUnload = true,
}: AnnotatorAppProps) {
  const draftId = useMemo(
    () => readDraftId(search ?? (typeof window !== 'undefined' ? window.location.search : '')),
    [search],
  )
  const [locale, setLocale] = useState<Locale>(detectLocale)
  const t = useMemo(() => messagesFor(locale), [locale])
  const [loading, setLoading] = useState(true)
  const [failure, setFailure] = useState<{ detail?: string } | null>(null)
  const [draft, setDraft] = useState<PickedScreenshotDraft | null>(null)
  const [image, setImage] = useState<RasterImage | null>(null)
  const [phase, setPhase] = useState<'crop' | 'annotate'>('crop')
  const [crop, setCrop] = useState<PickedBounds>({ x: 0, y: 0, width: 1, height: 1 })
  const [elements, setElements] = useState<PickedElement[]>([])
  const [annotationState, dispatch] = useReducer(
    annotationReducer,
    undefined,
    createAnnotationState,
  )
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [saveError, setSaveError] = useState<{ detail?: string } | null>(null)
  const [copyState, setCopyState] = useState<'idle' | 'copying' | 'copied' | 'failed' | 'insecure'>(
    'idle',
  )
  const closeTimerRef = useRef<number | null>(null)
  const copyTimerRef = useRef<number | null>(null)

  useEffect(() => {
    if (syncDocumentLang) document.documentElement.lang = locale
  }, [locale, syncDocumentLang])

  // Load the draft once: fetch, decode the image, then initialize crop/elements.
  useEffect(() => {
    let cancelled = false
    if (!draftId) {
      setLoading(false)
      setFailure({})
      return
    }
    void (async () => {
      try {
        const result = await bridge.getDraft(draftId)
        if (cancelled) return
        if (!result.ok) {
          setLoading(false)
          setFailure(result.error ? { detail: result.error } : {})
          return
        }
        let loadedImage: RasterImage
        try {
          loadedImage = await loadImage(result.draft.image.dataUrl, {
            width: result.draft.image.width,
            height: result.draft.image.height,
          })
        } catch {
          if (!cancelled) {
            setLoading(false)
            setFailure({})
          }
          return
        }
        if (cancelled) return
        setDraft(result.draft)
        setImage(loadedImage)
        setElements(result.draft.elements)
        setCrop(fullImageCrop({ width: loadedImage.width, height: loadedImage.height }))
        setLocale(result.draft.locale === 'zh' ? 'zh-CN' : 'en')
        setPhase('crop')
        setLoading(false)
      } catch (error) {
        if (cancelled) return
        setLoading(false)
        setFailure(failureDetail(error))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [draftId, bridge, loadImage])

  useEffect(
    () => () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current)
        closeTimerRef.current = null
      }
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
        copyTimerRef.current = null
      }
    },
    [],
  )

  const imageSize = useMemo(
    () => (image ? { width: image.width, height: image.height } : null),
    [image],
  )
  const overlays = useMemo(
    () =>
      imageSize && draft ? buildElementOverlays(elements, draft.viewport, imageSize, crop) : [],
    [elements, draft, imageSize, crop],
  )
  const elementsDirty = useMemo(() => {
    const original = draft?.elements ?? []
    if (elements.length !== original.length) return true
    return elements.some(
      (element, index) => (element.annotation ?? '') !== (original[index]?.annotation ?? ''),
    )
  }, [elements, draft])
  const cropDirty = imageSize ? !isFullImageCrop(crop, imageSize) : false
  const dirty = !saved && (cropDirty || elementsDirty || hasAnnotationEdits(annotationState))

  useEffect(() => {
    if (!guardUnload || !dirty || saved) return
    const handler = (event: BeforeUnloadEvent): void => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [dirty, saved, guardUnload])

  const handleCopy = useCallback(async (): Promise<void> => {
    if (!draft || !image || saving || saved) return
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current)
      copyTimerRef.current = null
    }
    if (typeof window !== 'undefined' && window.isSecureContext === false) {
      setCopyState('insecure')
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null
        setCopyState('idle')
      }, 3600)
      return
    }
    setCopyState('copying')
    try {
      const sceneOverlays = buildElementOverlays(
        elements,
        draft.viewport,
        { width: image.width, height: image.height },
        crop,
      )
      const encoded = await flattenScreenshot({
        image,
        crop,
        overlays: sceneOverlays,
        annotations: annotationState.annotations,
        boxesShown: annotationState.boxesShown,
      })
      const ack = await bridge.copyImage(encoded.dataUrl)
      if (!ack.ok) throw new Error(ack.error ?? 'clipboard rejected the image')
      setCopyState('copied')
    } catch {
      setCopyState('failed')
    }
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null
      setCopyState('idle')
    }, 2800)
  }, [draft, image, saving, saved, elements, crop, annotationState, bridge])

  const handleSave = useCallback(async (): Promise<void> => {
    if (!draft || !image || !draftId || saving || saved) return
    setSaving(true)
    setSaveError(null)
    try {
      const sceneOverlays = buildElementOverlays(
        elements,
        draft.viewport,
        { width: image.width, height: image.height },
        crop,
      )
      const encoded = await flattenScreenshot({
        image,
        crop,
        overlays: sceneOverlays,
        annotations: annotationState.annotations,
        boxesShown: annotationState.boxesShown,
      })
      const save = buildSavePayload({
        draft,
        crop,
        elements,
        overlays: sceneOverlays,
        annotations: annotationState.annotations,
        boxesShown: annotationState.boxesShown,
        encoded,
      })
      const ack = await bridge.save(draftId, save)
      if (!ack.ok) {
        setSaveError(ack.error ? { detail: ack.error } : {})
        return
      }
      setSaved(true)
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = window.setTimeout(() => {
        closeTimerRef.current = null
        onClose()
      }, 700)
    } catch (error) {
      setSaveError(failureDetail(error))
    } finally {
      setSaving(false)
    }
  }, [draft, image, draftId, saving, saved, elements, crop, annotationState, bridge, onClose])

  const handleCancel = useCallback(async (): Promise<void> => {
    if (saving || saved) return
    const shouldConfirm = phase === 'annotate' || dirty
    if (
      shouldConfirm &&
      typeof window !== 'undefined' &&
      !window.confirm(t.annotatorUnsavedConfirm)
    ) {
      return
    }
    try {
      if (draftId) await bridge.cancel(draftId)
    } catch {
      // Closing the tab is the fallback even when the worker cannot be reached.
    } finally {
      onClose()
    }
  }, [saving, saved, phase, dirty, t, draftId, bridge, onClose])

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-bg text-ink">
        <LoaderCircle className="h-6 w-6 animate-spin text-accent" aria-hidden="true" />
        <span role="status" className="sr-only">
          {t.annotatorTitle}
        </span>
      </div>
    )
  }

  if (!draft || !image) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-bg px-4 text-ink">
        <div
          role="alert"
          className="flex w-full max-w-md flex-col gap-3 rounded-lg border border-err bg-err-surface p-5"
        >
          <div className="flex items-start gap-2 text-sm text-err">
            <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <p className="leading-relaxed">{t.annotatorLoadFailed}</p>
          </div>
          {failure?.detail ? (
            <p className="text-xs break-words text-muted">{failure.detail}</p>
          ) : null}
          <div className="flex justify-end">
            <button type="button" onClick={() => void handleCancel()} className={SECONDARY_BUTTON}>
              {t.annotatorCancel}
            </button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="flex min-h-screen flex-col bg-bg text-ink">
      <header className="border-b border-border bg-panel">
        <div className="mx-auto flex w-full max-w-[1600px] flex-wrap items-center gap-3 px-4 py-3">
          <div className="min-w-0 flex-1">
            <h1 className="text-base font-semibold text-ink">{t.annotatorTitle}</h1>
            <p className="truncate text-xs text-muted" title={draft.sourceUrl}>
              {draft.sourceTitle || draft.sourceUrl}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {copyState !== 'idle' ? (
              <span
                role={copyState === 'failed' ? 'alert' : 'status'}
                className={copyState === 'failed' ? 'text-xs text-err' : 'text-xs text-muted'}
              >
                {copyState === 'copying'
                  ? t.annotatorCopying
                  : copyState === 'copied'
                    ? t.annotatorCopied
                    : copyState === 'insecure'
                      ? t.annotatorCopyInsecure
                      : t.annotatorCopyFailed}
              </span>
            ) : null}
            <button
              type="button"
              onClick={() => void handleCopy()}
              disabled={saving || saved || copyState === 'copying'}
              className={SECONDARY_BUTTON}
            >
              {copyState === 'copying' ? (
                <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Copy className="h-4 w-4" aria-hidden="true" />
              )}
              {t.annotatorCopyImage}
            </button>
            <button
              type="button"
              onClick={() => void handleCancel()}
              disabled={saving || saved}
              className={SECONDARY_BUTTON}
            >
              {t.annotatorCancel}
            </button>
            {phase === 'annotate' ? (
              <button
                type="button"
                onClick={() => void handleSave()}
                disabled={saving || saved}
                className={PRIMARY_BUTTON}
              >
                {saving ? (
                  <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Check className="h-4 w-4" aria-hidden="true" />
                )}
                {saving ? t.annotatorSaving : t.annotatorSave}
              </button>
            ) : null}
          </div>
        </div>
      </header>

      {phase === 'crop' ? (
        <CropStage
          t={t}
          image={image}
          crop={crop}
          onCropChange={setCrop}
          onContinue={() => setPhase('annotate')}
        />
      ) : (
        <AnnotateStage
          t={t}
          image={image}
          crop={crop}
          overlays={overlays}
          state={annotationState}
          dispatch={dispatch}
          elements={elements}
          onElementsChange={setElements}
          saving={saving}
          saved={saved}
          saveError={saveError}
        />
      )}
    </div>
  )
}

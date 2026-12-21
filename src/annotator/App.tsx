/**
 * In-page Feishu-style screenshot editor: loads the draft from the background
 * worker, runs the full-screen select → annotate stage, and handles four
 * actions: Download (local file, overlay stays open), Pin (flatten once, save
 * the MCP batch only, hand the image to the page's pinned-card callback, close),
 * X/Cancel (discard draft, close immediately) and Confirm (flatten once, then
 * concurrently save the MCP batch and copy the image to the clipboard; close
 * when both succeed).
 *
 * The overlay host unmounts this component through `onClose`; tests mount it
 * directly with an injected bridge/image loader.
 *
 * @module annotator/App
 */

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { CircleAlert, LoaderCircle } from 'lucide-react'
import { messagesFor, type Locale } from '../lib/i18n'
import type {
  PickedBounds,
  PickedElement,
  PickedScreenshotDraft,
  PickedScreenshotSave,
} from '../lib/messages'
import {
  chromeAnnotatorBridge,
  readDraftId,
  type AnnotatorAck,
  type AnnotatorBridge,
} from './bridge'
import { triggerImageDownload } from './download'
import { EditorStage } from './EditorStage'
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
  type EncodedScreenshot,
} from './model'
import { BANNER_BASE, BANNER_ERROR, BANNER_WARN, CONTROL_BUTTON } from './ui'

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
   * Pin to page: receives the flattened image data URL after the MCP batch is
   * saved, right before the overlay closes. The launcher shows the page card.
   */
  onPinned?: (imageDataUrl: string) => void
  /**
   * True in the standalone extension page; false when mounted as an in-page
   * overlay, where the page's own `<html lang>` must not be rewritten.
   */
  syncDocumentLang?: boolean
  /**
   * Standalone pages guard against accidental unload while there are unsaved
   * edits; the overlay shell locks the page and closes itself.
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

/** Converts a rejected bridge call into an ack so both actions settle together. */
function settleAck(promise: Promise<AnnotatorAck>): Promise<AnnotatorAck> {
  return promise.catch((error: unknown): AnnotatorAck => {
    const detail = failureDetail(error).detail
    return detail ? { ok: false, error: detail } : { ok: false }
  })
}

export function AnnotatorApp({
  bridge = chromeAnnotatorBridge,
  loadImage = defaultLoadImage,
  search,
  onClose = closeWindow,
  onPinned,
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
  const [phase, setPhase] = useState<'select' | 'annotate'>('select')
  const [crop, setCrop] = useState<PickedBounds>({ x: 0, y: 0, width: 1, height: 1 })
  const [elements, setElements] = useState<PickedElement[]>([])
  const [annotationState, dispatch] = useReducer(
    annotationReducer,
    undefined,
    createAnnotationState,
  )
  const [confirming, setConfirming] = useState(false)
  const [pinning, setPinning] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [saved, setSaved] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)
  const [saveError, setSaveError] = useState<{ detail?: string } | null>(null)
  const [downloadError, setDownloadError] = useState<{ detail?: string } | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (syncDocumentLang) document.documentElement.lang = locale
  }, [locale, syncDocumentLang])

  // Load the draft once: fetch, decode the image, then initialize the capture.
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
        setPhase('select')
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

  /** Flattens the current crop/annotations/boxes once into the save payload. */
  const flattenCurrent = useCallback(async (): Promise<{
    encoded: EncodedScreenshot
    save: PickedScreenshotSave
  } | null> => {
    if (!draft || !image || !imageSize) return null
    const sceneOverlays = buildElementOverlays(elements, draft.viewport, imageSize, crop)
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
    return { encoded, save }
  }, [draft, image, imageSize, elements, crop, annotationState])

  const handleConfirm = useCallback(async (): Promise<void> => {
    if (!draft || !image || !draftId || confirming || pinning || downloading || saved) return
    setConfirming(true)
    setSaveError(null)
    try {
      const flattened = await flattenCurrent()
      if (!mountedRef.current) return
      if (!flattened) {
        setConfirming(false)
        return
      }
      // Start the clipboard write immediately after flattening (while the click's
      // user activation still holds) and save the MCP batch concurrently.
      const copyPromise = settleAck(bridge.copyImage(flattened.encoded.dataUrl))
      const savePromise = settleAck(bridge.save(draftId, flattened.save))
      const [copyAck, saveAck] = await Promise.all([copyPromise, savePromise])
      if (!mountedRef.current) return
      if (!saveAck.ok) {
        setSaveError(saveAck.error ? { detail: saveAck.error } : {})
        setConfirming(false)
        return
      }
      setSaved(true)
      setConfirming(false)
      if (copyAck.ok) {
        onClose()
        return
      }
      // The MCP batch is already saved: stop editing, keep the overlay open with
      // a clear notice so the user can download or close. Never save again.
      setCopyFailed(true)
    } catch (error) {
      if (!mountedRef.current) return
      setSaveError(failureDetail(error))
      setConfirming(false)
    }
  }, [
    draft,
    image,
    draftId,
    confirming,
    pinning,
    downloading,
    saved,
    flattenCurrent,
    bridge,
    onClose,
  ])

  /**
   * Pin to page: flatten once and save the MCP batch only (never the clipboard),
   * then hand the image to the launcher's card callback and close. A save failure
   * keeps the editor open with the retryable save error.
   */
  const handlePin = useCallback(async (): Promise<void> => {
    if (!draft || !image || !draftId || confirming || pinning || downloading || saved) return
    setPinning(true)
    setSaveError(null)
    try {
      const flattened = await flattenCurrent()
      if (!mountedRef.current) return
      if (!flattened) {
        setPinning(false)
        return
      }
      const saveAck = await settleAck(bridge.save(draftId, flattened.save))
      if (!mountedRef.current) return
      if (!saveAck.ok) {
        setSaveError(saveAck.error ? { detail: saveAck.error } : {})
        setPinning(false)
        return
      }
      setSaved(true)
      setPinning(false)
      // The MCP batch is saved: the pin callback must run before the overlay is
      // removed, then closing follows. A broken callback must not keep the
      // already-saved editor open.
      try {
        onPinned?.(flattened.encoded.dataUrl)
      } catch {
        // The batch is saved and the overlay should still close.
      } finally {
        onClose()
      }
    } catch (error) {
      if (!mountedRef.current) return
      setSaveError(failureDetail(error))
      setPinning(false)
    }
  }, [
    draft,
    image,
    draftId,
    confirming,
    pinning,
    downloading,
    saved,
    flattenCurrent,
    bridge,
    onPinned,
    onClose,
  ])

  const handleDownload = useCallback(async (): Promise<void> => {
    if (!draft || !image || confirming || pinning || downloading) return
    setDownloading(true)
    setDownloadError(null)
    try {
      const flattened = await flattenCurrent()
      if (!flattened || !mountedRef.current) return
      triggerImageDownload(flattened.encoded.dataUrl, flattened.encoded.mimeType)
    } catch (error) {
      if (mountedRef.current) setDownloadError(failureDetail(error))
    } finally {
      if (mountedRef.current) setDownloading(false)
    }
  }, [draft, image, confirming, pinning, downloading, flattenCurrent])

  /** X / Esc / load-failure Close: immediate, no browser confirm dialog. */
  const handleCancel = useCallback(async (): Promise<void> => {
    if (confirming || pinning || downloading) return
    if (saved) {
      onClose()
      return
    }
    try {
      if (draftId) await bridge.cancel(draftId)
    } catch {
      // Closing the overlay is the fallback even when the worker cannot be reached.
    } finally {
      onClose()
    }
  }, [confirming, pinning, downloading, saved, draftId, bridge, onClose])

  const handleSelectCrop = useCallback((nextCrop: PickedBounds): void => {
    setCrop(nextCrop)
    setPhase('annotate')
  }, [])

  if (loading) {
    return (
      <div className="fixed inset-0 z-0 flex items-center justify-center bg-bg text-ink">
        <LoaderCircle className="h-6 w-6 animate-spin text-accent" aria-hidden="true" />
        <span role="status" className="sr-only">
          {t.annotatorLoading}
        </span>
      </div>
    )
  }

  if (!draft || !image) {
    return (
      <div className="fixed inset-0 z-0 flex items-center justify-center bg-bg px-4 text-ink">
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
            <button type="button" onClick={() => void handleCancel()} className={CONTROL_BUTTON}>
              {t.annotatorClose}
            </button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <>
      <EditorStage
        t={t}
        draft={draft}
        image={image}
        phase={phase}
        crop={crop}
        overlays={overlays}
        elements={elements}
        onElementsChange={setElements}
        state={annotationState}
        dispatch={dispatch}
        onSelectCrop={handleSelectCrop}
        onConfirm={() => void handleConfirm()}
        onPin={() => void handlePin()}
        onDownload={() => void handleDownload()}
        onCancel={() => void handleCancel()}
        confirming={confirming}
        pinning={pinning}
        downloading={downloading}
        saved={saved}
      />

      <div className="pointer-events-none fixed inset-x-0 top-4 z-30 flex flex-col items-center gap-2 px-4">
        {saveError ? (
          <div role="alert" className={`${BANNER_BASE} ${BANNER_ERROR}`}>
            <div className="flex items-start gap-2">
              <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div className="min-w-0">
                <p>{t.annotatorSaveFailed}</p>
                {saveError.detail ? (
                  <p className="mt-0.5 text-xs break-words opacity-90">{saveError.detail}</p>
                ) : null}
              </div>
            </div>
          </div>
        ) : null}
        {downloadError ? (
          <div role="alert" className={`${BANNER_BASE} ${BANNER_ERROR}`}>
            <div className="flex items-start gap-2">
              <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div className="min-w-0">
                <p>{t.annotatorDownloadFailed}</p>
                {downloadError.detail ? (
                  <p className="mt-0.5 text-xs break-words opacity-90">{downloadError.detail}</p>
                ) : null}
              </div>
            </div>
          </div>
        ) : null}
        {saved && copyFailed ? (
          <div role="alert" className={`${BANNER_BASE} ${BANNER_WARN}`}>
            <div className="flex items-start gap-2">
              <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <p>{t.annotatorCopyFailedNotice}</p>
            </div>
          </div>
        ) : null}
      </div>
    </>
  )
}

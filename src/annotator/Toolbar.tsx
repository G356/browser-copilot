/**
 * Floating Feishu-style toolbar and style row for the screenshot editor.
 *
 * Icon-only buttons carry aria-label + a hover/focus tooltip. The active drawing
 * tool toggles back to select/move when clicked again. The style row appears
 * under the main bar while a shape/pen/text tool is active: three stroke widths
 * plus the color palette for shapes/pen, colors only for text.
 *
 * @module annotator/Toolbar
 */

import type { ReactNode } from 'react'
import {
  ArrowRight,
  Check,
  Circle,
  Download,
  Eye,
  EyeOff,
  LoaderCircle,
  Move,
  Pencil,
  Pin,
  Square,
  Type,
  Undo2,
  X,
} from 'lucide-react'
import type { Messages } from '../lib/i18n'
import {
  SHAPE_COLORS,
  STROKE_WIDTHS,
  type AnnotationColor,
  type AnnotationTool,
  type ShapeStyle,
  type StrokeWidth,
} from './model'
import {
  CONFIRM_BUTTON,
  FLOATING_BAR,
  ICON_BUTTON_ACTIVE,
  ICON_BUTTON_BASE,
  ICON_BUTTON_IDLE,
  STYLE_BAR,
  STYLE_BUTTON_ACTIVE,
  STYLE_BUTTON_BASE,
  STYLE_BUTTON_IDLE,
  SWATCH_BUTTON_BASE,
  SWATCH_SELECTED,
  TOOLTIP,
} from './ui'

export type DrawingTool = 'move' | 'rect' | 'ellipse' | 'arrow' | 'pen' | 'text'

export interface ToolbarProps {
  t: Messages
  tool: AnnotationTool
  editingDisabled: boolean
  onSelectTool: (tool: DrawingTool) => void
  canUndo: boolean
  onUndo: () => void
  boxesShown: boolean
  onToggleBoxes: () => void
  shapeStyle: ShapeStyle
  onShapeStyleChange: (style: ShapeStyle) => void
  textColor: AnnotationColor
  onTextColorChange: (color: AnnotationColor) => void
  confirming: boolean
  pinning: boolean
  downloading: boolean
  saved: boolean
  onPin: () => void
  onDownload: () => void
  onCancel: () => void
  onConfirm: () => void
}

interface IconButtonProps {
  label: string
  tooltip?: string
  pressed?: boolean
  active?: boolean
  disabled?: boolean
  primary?: boolean
  onClick: () => void
  children: ReactNode
}

function IconButton({
  label,
  tooltip,
  pressed,
  active = false,
  disabled = false,
  primary = false,
  onClick,
  children,
}: IconButtonProps) {
  const className = primary
    ? CONFIRM_BUTTON
    : `${ICON_BUTTON_BASE} ${active ? ICON_BUTTON_ACTIVE : ICON_BUTTON_IDLE}`
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      className={className}
    >
      {children}
      <span aria-hidden="true" className={TOOLTIP}>
        {tooltip ?? label}
      </span>
    </button>
  )
}

type ColorLabelKey =
  | 'annotatorColorRed'
  | 'annotatorColorOrange'
  | 'annotatorColorYellow'
  | 'annotatorColorGreen'
  | 'annotatorColorBlue'
  | 'annotatorColorBlack'
  | 'annotatorColorWhite'

type StrokeLabelKey = 'annotatorStrokeThin' | 'annotatorStrokeMedium' | 'annotatorStrokeThick'

const COLOR_LABEL_KEYS: Record<AnnotationColor, ColorLabelKey> = {
  red: 'annotatorColorRed',
  orange: 'annotatorColorOrange',
  yellow: 'annotatorColorYellow',
  green: 'annotatorColorGreen',
  blue: 'annotatorColorBlue',
  black: 'annotatorColorBlack',
  white: 'annotatorColorWhite',
}

const STROKE_LABEL_KEYS: Record<StrokeWidth, StrokeLabelKey> = {
  thin: 'annotatorStrokeThin',
  medium: 'annotatorStrokeMedium',
  thick: 'annotatorStrokeThick',
}

/** Check-mark ink that stays readable on every swatch (palette is functional). */
function swatchCheckColor(color: AnnotationColor): string {
  return color === 'white' || color === 'yellow' ? '#111827' : '#ffffff'
}

export function Toolbar({
  t,
  tool,
  editingDisabled,
  onSelectTool,
  canUndo,
  onUndo,
  boxesShown,
  onToggleBoxes,
  shapeStyle,
  onShapeStyleChange,
  textColor,
  onTextColorChange,
  confirming,
  pinning,
  downloading,
  saved,
  onPin,
  onDownload,
  onCancel,
  onConfirm,
}: ToolbarProps) {
  const busy = confirming || pinning || downloading
  const isShapeTool = tool === 'rect' || tool === 'ellipse' || tool === 'arrow' || tool === 'pen'
  const isStyleTool = isShapeTool || tool === 'text'
  const tools: { tool: DrawingTool; icon: ReactNode; label: string }[] = [
    {
      tool: 'move',
      icon: <Move className="h-4 w-4" aria-hidden="true" />,
      label: t.annotatorToolMove,
    },
    {
      tool: 'rect',
      icon: <Square className="h-4 w-4" aria-hidden="true" />,
      label: t.annotatorToolRect,
    },
    {
      tool: 'ellipse',
      icon: <Circle className="h-4 w-4" aria-hidden="true" />,
      label: t.annotatorToolEllipse,
    },
    {
      tool: 'arrow',
      icon: <ArrowRight className="h-4 w-4" aria-hidden="true" />,
      label: t.annotatorToolArrow,
    },
    {
      tool: 'pen',
      icon: <Pencil className="h-4 w-4" aria-hidden="true" />,
      label: t.annotatorToolPen,
    },
    {
      tool: 'text',
      icon: <Type className="h-4 w-4" aria-hidden="true" />,
      label: t.annotatorToolText,
    },
  ]
  const boxesLabel = boxesShown ? t.annotatorHideBoxes : t.annotatorShowBoxes
  const cancelLabel = saved ? t.annotatorClose : t.annotatorCancel
  const confirmLabel = confirming ? t.annotatorSaving : t.annotatorConfirm
  const pinLabel = pinning ? t.annotatorPinning : t.annotatorPin

  return (
    <>
      <div role="toolbar" aria-label={t.annotatorAnnotateTitle} className={FLOATING_BAR}>
        {tools.map((item) => {
          const active = tool === item.tool
          return (
            <IconButton
              key={item.tool}
              label={item.label}
              pressed={active}
              active={active}
              disabled={editingDisabled}
              onClick={() => onSelectTool(item.tool)}
            >
              {item.icon}
            </IconButton>
          )
        })}
        <IconButton label={t.annotatorUndo} disabled={editingDisabled || !canUndo} onClick={onUndo}>
          <Undo2 className="h-4 w-4" aria-hidden="true" />
        </IconButton>
        <span aria-hidden="true" className="mx-1 h-5 w-px bg-border" />
        <IconButton
          label={boxesLabel}
          pressed={boxesShown}
          active={boxesShown}
          disabled={editingDisabled}
          onClick={onToggleBoxes}
        >
          {boxesShown ? (
            <Eye className="h-4 w-4" aria-hidden="true" />
          ) : (
            <EyeOff className="h-4 w-4" aria-hidden="true" />
          )}
        </IconButton>
        <span aria-hidden="true" className="mx-1 h-5 w-px bg-border" />
        <IconButton label={pinLabel} disabled={editingDisabled} onClick={onPin}>
          {pinning ? (
            <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <Pin className="h-4 w-4" aria-hidden="true" />
          )}
        </IconButton>
        <IconButton label={t.annotatorDownload} disabled={busy} onClick={onDownload}>
          <Download className="h-4 w-4" aria-hidden="true" />
        </IconButton>
        <IconButton label={cancelLabel} disabled={busy} onClick={onCancel}>
          <X className="h-4 w-4" aria-hidden="true" />
        </IconButton>
        <IconButton
          label={confirmLabel}
          disabled={editingDisabled || saved}
          primary
          onClick={onConfirm}
        >
          {confirming ? (
            <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <Check className="h-4 w-4" aria-hidden="true" />
          )}
        </IconButton>
      </div>

      {isStyleTool ? (
        <div className={STYLE_BAR}>
          {isShapeTool ? (
            <>
              <div
                role="group"
                aria-label={t.annotatorStrokeGroup}
                className="flex items-center gap-0.5"
              >
                {STROKE_WIDTHS.map((entry) => {
                  const label = t[STROKE_LABEL_KEYS[entry.id]]
                  const active = shapeStyle.strokeWidth === entry.id
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      aria-label={label}
                      aria-pressed={active}
                      title={label}
                      disabled={editingDisabled}
                      onClick={() => onShapeStyleChange({ ...shapeStyle, strokeWidth: entry.id })}
                      className={`${STYLE_BUTTON_BASE} ${active ? STYLE_BUTTON_ACTIVE : STYLE_BUTTON_IDLE}`}
                    >
                      <span
                        aria-hidden="true"
                        className="block w-4 rounded-full bg-current"
                        style={{ height: entry.value }}
                      />
                    </button>
                  )
                })}
              </div>
              <span aria-hidden="true" className="h-4 w-px bg-border" />
            </>
          ) : null}
          <div
            role="group"
            aria-label={t.annotatorColorGroup}
            className="flex items-center gap-1.5"
          >
            {SHAPE_COLORS.map((entry) => {
              const label = t[COLOR_LABEL_KEYS[entry.id]]
              const selected = isShapeTool ? shapeStyle.color === entry.id : textColor === entry.id
              return (
                <button
                  key={entry.id}
                  type="button"
                  aria-label={label}
                  aria-pressed={selected}
                  title={label}
                  disabled={editingDisabled}
                  onClick={() => {
                    if (isShapeTool) onShapeStyleChange({ ...shapeStyle, color: entry.id })
                    else onTextColorChange(entry.id)
                  }}
                  className={`${SWATCH_BUTTON_BASE} ${selected ? SWATCH_SELECTED : ''}`}
                  style={{ backgroundColor: entry.value }}
                >
                  {selected ? (
                    <Check
                      aria-hidden="true"
                      className="h-3 w-3"
                      strokeWidth={3}
                      style={{ color: swatchCheckColor(entry.id) }}
                    />
                  ) : null}
                </button>
              )
            })}
          </div>
        </div>
      ) : null}
    </>
  )
}

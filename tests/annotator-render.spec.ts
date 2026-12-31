/**
 * Canvas rendering of free annotations: Feishu-style stroke widths, palette
 * colors, ellipses and text colors. The live preview and the exported image use
 * this renderer, so these calls are the saved pixels too.
 */
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SHAPE_STYLE,
  SHAPE_COLORS,
  type ArrowAnnotation,
  type EditorAnnotation,
  type EllipseAnnotation,
  type PenAnnotation,
  type RectAnnotation,
  type TextAnnotation,
} from '../src/annotator/model'
import { renderAnnotationScene } from '../src/annotator/render'
import type { RasterImage } from '../src/annotator/image'

type StrokeEvent = { strokeStyle: string; lineWidth: number; kind: 'stroke' | 'strokeRect' }
type FillEvent = { fillStyle: string; globalAlpha: number; kind: 'fillRect' | 'fill' }

function makeContext(): {
  ctx: CanvasRenderingContext2D
  strokes: StrokeEvent[]
  fills: FillEvent[]
  ellipses: number[][]
  texts: { fillStyle: string; text: string }[]
  dashes: number[][]
} {
  const strokes: StrokeEvent[] = []
  const fills: FillEvent[] = []
  const ellipses: number[][] = []
  const texts: { fillStyle: string; text: string }[] = []
  const dashes: number[][] = []
  const ctx = {
    strokeStyle: '',
    fillStyle: '',
    globalAlpha: 1,
    lineWidth: 1,
    font: '',
    lineCap: '',
    lineJoin: '',
    textAlign: '',
    textBaseline: '',
    save() {},
    restore() {},
    setTransform() {},
    clearRect() {},
    drawImage() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    quadraticCurveTo() {},
    arc() {},
    ellipse(...args: number[]) {
      ellipses.push(args)
    },
    setLineDash(dash: number[]) {
      dashes.push(dash)
    },
    measureText(text: string) {
      return { width: text.length * 10 }
    },
    stroke() {
      strokes.push({
        kind: 'stroke',
        strokeStyle: String(this.strokeStyle),
        lineWidth: Number(this.lineWidth),
      })
    },
    fill() {
      fills.push({
        kind: 'fill',
        fillStyle: String(this.fillStyle),
        globalAlpha: Number(this.globalAlpha),
      })
    },
    fillRect() {
      fills.push({
        kind: 'fillRect',
        fillStyle: String(this.fillStyle),
        globalAlpha: Number(this.globalAlpha),
      })
    },
    strokeRect() {
      strokes.push({
        kind: 'strokeRect',
        strokeStyle: String(this.strokeStyle),
        lineWidth: Number(this.lineWidth),
      })
    },
    fillText(text: string) {
      texts.push({ fillStyle: String(this.fillStyle), text })
    },
  }
  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    strokes,
    fills,
    ellipses,
    texts,
    dashes,
  }
}

const IMAGE: RasterImage = {
  source: {} as CanvasImageSource,
  width: 100,
  height: 100,
}
const CROP = { x: 0, y: 0, width: 100, height: 100 }

function render(annotations: EditorAnnotation[]) {
  const fake = makeContext()
  renderAnnotationScene(
    fake.ctx,
    {
      image: IMAGE,
      crop: CROP,
      overlays: [],
      annotations,
      boxesShown: false,
    },
    { scaleX: 1, scaleY: 1 },
  )
  return fake
}

const RED = SHAPE_COLORS.find((entry) => entry.id === 'red')!.value
const BLUE = SHAPE_COLORS.find((entry) => entry.id === 'blue')!.value

describe('annotation rendering styles', () => {
  it('draws an ellipse with the chosen color and medium stroke', () => {
    const ellipse: EllipseAnnotation = {
      id: 'e',
      kind: 'ellipse',
      x: 10,
      y: 20,
      width: 60,
      height: 40,
      style: DEFAULT_SHAPE_STYLE,
    }
    const result = render([ellipse])
    expect(result.ellipses[0]).toEqual([40, 40, 30, 20, 0, 0, Math.PI * 2])
    expect(result.fills).toEqual([])
    expect(result.strokes).toEqual([{ kind: 'stroke', strokeStyle: RED, lineWidth: 4 }])
  })

  it('uses the style on rectangles and arrows and falls back to the old indigo for legacy records', () => {
    const rect: RectAnnotation = {
      id: 'r',
      kind: 'rect',
      x: 10,
      y: 10,
      width: 30,
      height: 20,
      style: { color: 'blue', strokeWidth: 'thick' },
    }
    const arrow: ArrowAnnotation = {
      id: 'a',
      kind: 'arrow',
      x1: 15,
      y1: 50,
      x2: 70,
      y2: 70,
      style: { color: 'green', strokeWidth: 'thin' },
    }
    const styled = render([rect, arrow])
    expect(styled.strokes).toContainEqual({ kind: 'strokeRect', strokeStyle: BLUE, lineWidth: 7 })
    expect(styled.strokes).toContainEqual({ kind: 'stroke', strokeStyle: '#22c55e', lineWidth: 2 })
    // Outline only: no translucent fill inside the rectangle.
    expect(styled.fills.some((fill) => fill.globalAlpha < 1)).toBe(false)
    expect(styled.fills.some((fill) => fill.kind === 'fillRect')).toBe(false)
    // No white outline underlay around strokes or arrow heads.
    expect(styled.strokes.some((stroke) => stroke.strokeStyle === '#ffffff')).toBe(false)
    expect(styled.fills.some((fill) => fill.fillStyle === '#ffffff')).toBe(false)

    const legacy: RectAnnotation = { id: 'legacy', kind: 'rect', x: 0, y: 0, width: 20, height: 20 }
    expect(render([legacy]).strokes).toEqual([
      { kind: 'strokeRect', strokeStyle: '#6366f1', lineWidth: 4 },
    ])
  })

  it('draws picked colors for pens and text colors without a text border', () => {
    const pen: PenAnnotation = {
      id: 'p',
      kind: 'pen',
      points: [
        { x: 5, y: 5 },
        { x: 40, y: 40 },
      ],
      style: { color: 'orange', strokeWidth: 'medium' },
    }
    const text: TextAnnotation = {
      id: 't',
      kind: 'text',
      x: 5,
      y: 60,
      text: 'note',
      style: { color: 'blue' },
    }
    const result = render([pen, text])
    expect(result.strokes).toEqual([{ kind: 'stroke', strokeStyle: '#f97316', lineWidth: 4 }])
    expect(result.texts).toContainEqual({ fillStyle: BLUE, text: 'note' })

    // A pen dot is a plain colored circle, and text has no outline stroke.
    const dot: PenAnnotation = {
      id: 'dot',
      kind: 'pen',
      points: [{ x: 20, y: 20 }],
      style: { color: 'red', strokeWidth: 'medium' },
    }
    const dotResult = render([dot, text])
    expect(dotResult.strokes).toEqual([])
    expect(dotResult.fills).toContainEqual({ kind: 'fill', fillStyle: RED, globalAlpha: 1 })
  })

  it('never draws a dashed selection box around annotations', () => {
    const rect: RectAnnotation = {
      id: 'r',
      kind: 'rect',
      x: 10,
      y: 10,
      width: 30,
      height: 20,
      style: DEFAULT_SHAPE_STYLE,
    }
    const result = render([rect])
    expect(result.dashes).toEqual([])
    expect(result.strokes.filter((stroke) => stroke.kind === 'strokeRect')).toHaveLength(1)
  })
})

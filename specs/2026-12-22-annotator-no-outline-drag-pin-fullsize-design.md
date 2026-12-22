# 固定截图按原尺寸显示、标注无边框无虚线框、拖动选区与标注

- 日期：2026-12-22
- 状态：已实现（2026-12-22）
- 相关：`specs/2026-12-22-picker-revert-marks-and-pin-size-design.md`

## 1. 用户确认

用户提出三项调整：

1. 截图点了 Pin 之后，图片会被缩小，希望不要缩小。
2. 截图中使用框选、画笔等工具时，线条不要有边框，也不要有方形的虚线框。
3. 框选后，需要支持拖动框选的框，或画笔画的图形、写的文字，都支持拖动改变位置。

## 2. 根因与行为

### 2.1 Pin 后图片不缩小

- 上一轮卡片图片用 `max-h-[100vh] max-w-[100vw]` 做上限；在 Retina 屏幕上截图按设备像素生成（最长边被缩到 1920），自然尺寸大于 CSS 视口，于是被视口上限缩小。另外卡片是 `fixed` 自动宽度 + 内部 `flex` 按钮，图片作为 flex 子项默认 `flex-shrink: 1`，卡片可用宽度不足时也会被压小。
- 修复：
  - 卡片图片改为 `block h-auto w-auto max-h-none max-w-none shrink-0 object-contain`，完全按自然尺寸显示，不做任何缩小。
  - 卡片加 `w-max max-w-none box-content`，内部按钮 `shrink-0`，卡片宽度始终等于图片自然宽度，不裁剪、不压缩。
  - 卡片定位（默认右上、拖动、窗口 resize）只调整 `left/top`，不改变尺寸：图片放得下时夹在视口内（边距 16px）；图片比视口大时，允许卡片超出视口，位置范围在「右/下边贴边距」到「左/上边距」之间，拖到哪都能看到对应边缘。
  - 放大预览同样去掉 `max-h-[90vh] max-w-[90vw]` 缩小上限，按自然尺寸显示；超出视口时预览层可滚动。
  - `cardSize()` 优先使用图片 `naturalWidth/naturalHeight`（图片加载前仍回退到卡片测量值/占位 280×220）。

### 2.2 标注线条无边框、无方形虚线框

- `src/annotator/render.ts`：
  - 去掉箭头（箭杆与箭头）、矩形、椭圆、画笔（含单点圆点）的白色 `OUTLINE` 底衬描边，只画用户选择的纯色线条；矩形/椭圆保留原有的淡色填充。
  - 去掉文字标注块四周的靛蓝描边（保留深色半透明底以便阅读）。
  - 删除选中标注的方形虚线框 `drawSelectionRing`（`setLineDash([7, 5])` + `strokeRect`）以及 `AnnotationRenderOptions` 的 `interactive` / `selectedId` 字段；预览与导出共用同一套无边框绘制。
  - 选中元素框（`drawElementBox` / `drawElementCallout`）与选区遮罩/手柄（`renderCropScene`）不属于绘图工具线条，保持不变。

### 2.3 拖动选区框、画笔、文字与形状

- `src/annotator/EditorStage.tsx` 的 annotate 阶段指针命中顺序统一为「已有标注 → 选区框 → 当前工具」：
  - 任意工具下，按下时命中已有标注（文字/箭头/矩形/椭圆/画笔）即进入移动拖动，松手写入 `replace`（可撤销）；点击但不拖动时保持选中，不产生位移。
  - 文字工具下点击已有文字但不拖动，仍进入文字编辑（区分点击与拖动，阈值 `DRAG_THRESHOLD_PX` 屏幕像素）；双击文字在任意工具下也可编辑。
  - 未命中标注时：选择工具在选区内部空白处拖动选区框；任意工具（含画笔/形状/文字）在选区外的暗色区域拖动也可移动选区框；选区 8 个手柄在任意工具下仍可缩放。
  - 选区框移动时标注随截图保持原位（`rebase`），`Esc` 取消拖动恢复原选区与标注坐标。
- `src/annotator/model.ts`：
  - `hitTestAnnotation` 的文字命中范围改用与其它标注一致的 `tolerance`（原先固定 2px），使缩放显示下更容易点中文字。
  - 编辑器按显示缩放换算命中容差：`Math.max(8, 8 / fit.scale)`（保持约 8 屏幕像素的命中宽度），使画笔/箭头在 Retina 缩略显示时也容易拖住。

## 3. 实现范围

- `src/inpage/picker-pinned-layer.ts`、`tests/picker-pinned-layer.spec.ts`
- `src/annotator/render.ts`、`src/annotator/encode.ts`、`tests/annotator-render.spec.ts`
- `src/annotator/EditorStage.tsx`、`src/annotator/model.ts`、`tests/annotator-editor.spec.tsx`、`tests/annotator-model.spec.ts`
- 文档：README en/zh、CHANGELOG、memory

## 4. 验收

- 单测：Pin 卡片/预览图片类不含任何缩小上限（`max-h-[100vh]`/`max-w-[100vw]`/`max-h-[90vh]`/`max-w-[90vw]`）且含 `max-w-none shrink-0`，拖动/定位行为回归；渲染结果不含 `#ffffff` 描边与选中虚线框，文字无描边；任意工具下拖动画笔/文字/矩形移动、文字工具点击文字编辑而拖动移动、画笔工具下拖动选区外暗区移动选区框、选区框移动后标注保持图像位置。
- 真机：Pin 后卡片按原图尺寸显示不缩小；框选/画笔/文字无白色边框、无选中虚线方框；选择/画笔/文字工具下拖动选区框、画笔笔画、文字均可改变位置。

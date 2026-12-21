# 截图批注：Pin 到页面、移动选区框、准星 hover 动作

- 日期：2026-12-21
- 状态：已实现（2026-12-21）
- 相关：`specs/2026-12-21-feishu-screenshot-interaction-design.md`、`specs/2026-12-21-element-picker-annotations-design.md`

## 1. 需求与用户确认

在飞书式截图交互之后，用户提出三项补充：

1. 截图后工具栏有「固定到页面（Pin）」按钮；Pin 后 MCP 可以直接读到这张截图内容。
2. 截图框选完成后，选区框还能被移动。
3. 页面准星 hover 时展示「标记」和「截图」两个按钮；点哪个就直接用哪个功能。

用户对设计稿的选择：

- **Pin**：点 Pin 立即把当前截图（含标注/元素框）提交给 MCP，关闭编辑器，在原页面显示一张可拖动的小预览卡；卡片有关闭，点卡片可放大。同一时间保留一张，新 Pin 替旧；刷新页面后卡片消失，但 MCP 仍可读。
- **悬停**：保留十字准星单击 = 原来的复制行为；悬停出现「标记 / 截图」两个按钮；点截图自动带上当前批次里已有的标记。
- **移动框**：支持移动；同时按飞书提供 8 个缩放手柄（本轮一并实现，因为选区移动和缩放共用同一套坐标逻辑）。

## 2. 移动 / 缩放选区框

- 选区锁定后（进入标注阶段）边框上显示 8 个手柄（四角 + 四边中点）和移动能力。
- **移动**：选择工具（未激活绘制工具）下，在选区内空白处按住拖动，整个选区在整张截图范围内移动；拖到截图边缘停住。命中已有自由标注时仍移动标注，不移动选区。单击空白仍取消选中（不产生移动）。
- **缩放**：拖任意手柄改变选区边界；最小边长沿用 `MIN_CROP_SIZE`（32px；若初始选区本身更小则不允许再缩小到其初始尺寸以下），不能超出截图。角手柄同时改两边，边手柄只改一边。
- 无论工具是否激活，手柄都可拖动（手柄在画布之上）；选区移动只在选择工具下生效，避免和绘制冲突。
- 坐标：元素框/批注/选区 UI 继续相对当前 `crop`；自由标注必须留在原图像位置。当 crop 原点改变时，把当前标注、undo/redo 历史中所有标注按 `(-dx,-dy)` 平移（**不 clamp**，允许暂时在 crop 外被裁剪）。新增模型函数 `shiftAnnotation` 和 reducer action `rebase`。crop 移动到新位置后可在旧位置之外保留标注，之后移回时重新显示。
- 历史：做标注撤销时 crop 不变；但撤销/重做快照中的标注坐标也要与当前 crop 对齐（因此 rebase 会同步平移 `past`/`future`）。选区移动/缩放本身不进入撤销栈。
- 手柄/边框/尺寸 badge/工具栏随 crop 实时更新；save payload 的 `crop` 与 `visibleLabels` 反映最终选区。
- 文本编辑框打开时，先提交文本再开始移动/缩放；`saved`/`confirming`/`pinning`/`downloading` 下不允许移动/缩放。
- 新增纯函数：`moveCrop(start, image, dx, dy)`、`resizeCrop(start, image, handle, dx, dy)`、`shiftAnnotation(annotation, dx, dy)`，以及 `CropHandle` 类型。均需单测。

## 3. Pin 到页面

- 截图工具栏增加 Pin 图标按钮（`annotatorPin` / `annotatorPinning`）。与 ✓ 的区别：**Pin 只提交到 MCP，不写剪贴板**；✓ 继续复制 + 提交。
- Pin 流程：flatten 一次 → `annotator.save` → 保存成功则调用 launcher 的 pin 回调（携带合成图 data URL），关闭编辑器；保存失败则留在编辑器、显示现有保存错误并可重试。
- 页面预览由 launcher 的 page-level 层负责（新模块 `src/inpage/picker-pinned-layer.ts`，Tailwind + 语义 token，shadow DOM）：
  - 单张卡片，默认在视口右上侧，可拖动（不超出视口）；有关闭按钮；点击卡片（非拖动）打开放大预览；放大预览可点背景/关闭按钮/Esc 收起。
  - 卡片带 `elementPickerPinnedLabel`、关闭/放大/关闭预览的本地化 aria-label。
  - 新 Pin 替换旧卡片。页面刷新后卡片不再恢复（按用户确认），但 MCP 批次仍在 session storage。
  - 卡片/放大预览在 picker、编辑器或新的截图捕获期间必须隐藏，避免出现在下一次截图里；结束后恢复。用于其他截图里的 UI 也不应出现在屏幕截图。
  - 卡片关闭仅移除页面预览，不回滚 MCP 批次。
- 编辑器接线：`overlay.tsx` 的 `OverlayOptions` 增加 `onPinned?: (imageDataUrl: string) => void`；`AnnotatorApp` 增加同名可选 prop；`onPinned` 必须在 `onClose` 之前被调用。`launcher` 的 `openOverlayForDraft` 传入回调以把图交给 pinned layer。

## 4. 准星 hover 动作

- 页面准星（`#bc-element-picker-launcher`）保持原有点击行为：单击仍进入旧复制流程（或设置里的直接标记模式）。**新增** hover 菜单：
  - 鼠标进入准星时，准星附近出现两个按钮：「标记」「截图」（图标 + 短标签；`elementPickerHoverMark` / `elementPickerHoverScreenshot`）。移入菜单不消失，离开准星和菜单后延迟隐藏。使用 `elementPickerHoverGroup` 作为 group aria-label。
  - 菜单要有可读标签、键盘可达（按钮可聚焦）、用 Tailwind/语义 token、Shadow DOM；放到准星上方，空间不足放下方，并在视口内钳制。
  - 菜单打开时若准星被拖动/窗口尺寸变化/进入 picker/编辑器/捕获，隐藏。
  - **标记**：打开 picker 并直接处于标记模式；已有当前标记时 resume 它们（`selectOnly: true, resume: true`）。没有标记时为空标记模式。
  - **截图**：不打开 picker，直接进入截图流程（先隐藏准星、hover 菜单、页面标记层、pinned 卡片，再捕获当前可见页面并打开编辑器）。
- 直接截图（从 hover）与 picker 内截图共用后台捕获和编辑器打开路径：
  - 在现有 `picker:capture` 消息增加 `useExistingBatch?: boolean`（或等价字段）。为 true 且没有 batchId 时，后台读取该 tab 现有批次（保留 elements 与截图元数据）再捕获；没有批次则创建全新上下文。不能清空已有标记。
  - 捕获期间页面上的标记框、批注气泡、准星、hover 菜单、pinned 卡片都必须隐藏；编辑器关闭后恢复。捕获失败时恢复所有 UI，并展示本地化错误（`elementPickerCaptureFailed`，可附后台错误详情）。
  - 新截图保存后批次的截图替换为此图；MCP `read_selected_context` 能读到已有标记 + 新截图。
- 用户明确选择保留「点准星复制」；hover 菜单不替代它。picker 内部原有的 Mark/Screenshot 工具栏继续保留，不作为本次改动范围。

## 5. 模块与文件边界

- Lead：`src/annotator/model.ts`（移动/缩放、rebase、shift）、`tests/annotator-model.spec.ts`、`src/lib/i18n.ts` 新 key、spec/docs。
- Annotator UI（teammate）：`src/annotator/EditorStage.tsx`（移动/缩放手柄）、`App.tsx`、`Toolbar.tsx`、`overlay.tsx`（Pin 接线与 onPinned）、`tests/annotator-editor.spec.tsx`、`tests/annotator-overlay.spec.tsx`。
- Page/launcher（teammate）：`src/inpage/element-picker-launcher.ts`（hover 菜单、直接截图、Pin 回调、隐藏/恢复）、新 `src/inpage/picker-hover-actions.ts`、新 `src/inpage/picker-pinned-layer.ts`、`src/inpage/picker-marks-layer.ts` 如需、`src/background/picker-bridge.ts`（保留现有批次）、`src/lib/messages.ts`（捕获消息字段）、对应测试（launcher / bridge / 新模块）。不要改 `src/lib/i18n.ts`。
- 共享文件只允许 Lead 改 `i18n.ts`、README、CHANGELOG、memory。两个 teammate 不得 commit/push。

## 5.1 实现备注

- 选区框的 8 个手柄目前是鼠标/指针操作（`data-crop-handle`），未提供键盘缩放；选区移动/缩放不进标注撤销栈，但标注和其 undo/redo 快照会随 crop 原点 rebase。文本编辑框打开时，点手柄会先提交文本，下一次拖动才缩放。
- Pin 卡片不持久化在页面内（刷新即消失，按用户选择），但截图在 session 批次里，MCP 仍可读；同一时间仅一张。卡片/放大预览/页面标记/准星/悬停菜单在截图捕获、picker、编辑器打开期间隐藏；放大预览打开时隐藏准星和悬停菜单。
- 悬停菜单与准星本身同一 z-index 层（2147483647）；Vite/Tailwind 会把更大的 z-index 钳到 2147483647，所以放大预览的“模态”依赖隐藏准星/悬停菜单，而不是靠更高的 z-index。Pin 卡片根为 2147483646，位于页面标记层（2147483645）之上。准星点击复制行为、picker 内原有 Mark/Screenshot 工具栏均保留。
- 从 hover 点截图若当前批次来自旧版复制选择（`legacy-<tab>`）或 URL 不同，后台视为空上下文重新捕获，避免不可保存的旧记录。
- 悬停点 Mark 会在有标记时恢复已有标记（resume），并在 picker 内直接处于标记模式。

## 6. 验收

- 单测：模型 crop 移动/缩放/shift/rebase；编辑器手柄、标注保持图像位置、保存 payload；Pin 保存但不复制、失败重试、关闭/回调；overlay onPinned；launcher hover 菜单、标记/截图入口、直接截图带已有标记、Pin 卡片拖动/放大/关闭、隐藏与恢复；后台 useExistingBatch。
- 真机：unpacked dist + Chromium：拖选后移动/缩放选区且标注、元素框、MCP 截图坐标一致；hover 准星 → 标记（带已有标记）/截图（带已有标记）都能用；点准星仍复制；Pin 后浮层关闭、页面出现可拖动/放大/关闭的小卡片，`read_selected_context` 能直接返回该截图的 text+image；刷新后卡片消失但 MCP 仍可读；新截图/Picker 期间页面卡片和标记不进入屏幕捕获；无控制台错误。

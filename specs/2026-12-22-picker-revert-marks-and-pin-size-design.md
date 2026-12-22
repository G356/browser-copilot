# 回退标记批注、准星 hover 仅保留截图、固定截图按原比例显示

- 日期：2026-12-22
- 状态：已实现（2026-12-22）
- 相关：`specs/2026-12-22-mark-mode-live-esc-clear-design.md`、`specs/2026-12-22-mark-mode-click-hint-design.md`、`specs/2026-12-21-picker-pin-frame-hover-design.md`、`specs/2026-12-21-element-picker-annotations-design.md`

## 1. 用户确认

用户提出三项调整：

1. 悬停十字准星时出现的「标记」按钮删除，回到之前「直接点击准星进入标记」的方式；hover 只保留「截图」按钮。
2. 标记时不要批注，回到 3 天前（提交 `853594b`，2026-12-17）代码时的标记功能。
3. 截图功能保留；截图 Pin 到页面后，预览图片不能缩小，要保持等比例；Pin 之后本地 MCP 可以直接读取这张截图。

## 2. 行为

### 2.1 准星 hover 只保留截图

- 悬停准星只显示一个「截图」按钮（`elementPickerHoverScreenshot`），不再有「标记」按钮、`onMark` 回调与相关文案。
- 悬停菜单的 group aria-label 直接复用「截图」文案；菜单宽度按单按钮回退值定位。
- 点击准星本身重新受设置页 `elementPickerSelectOnly`（「选中但不复制」）控制：
  - 关：`mode:'copy', selectOnly:false`，普通点击复制并关闭。
  - 开：`mode:'copy', selectOnly:true`，首次点击只选中并上报 `picker:selection { selections: [...] }` 且保持打开，Ctrl/Cmd+点击增删，普通点击或 Esc 关闭。
- 恢复设置页的「选中但不复制（Ctrl/Cmd+点击添加或移除元素，普通点击关闭）」开关；开启时隐藏「点击后复制的内容」下拉。`elementPicker.status` / `elementPicker.set` 的 `selectOnly` 重新被 launcher 读取并生效。

### 2.2 标记回退到 `853594b`

- `src/inpage/element-picker/index.ts` 整体回到 `853594b` 版本（保留该提交里的文本 `matchIndex` 与 `:has-text` innerText 功能，仅保留品牌标题 `Cogflo`）。
- 删除 12-21/12-22 引入的标记模式增强：批注（notes）、顶部命令条、marquee 框选、页面常驻标记层 `picker-marks-layer`、实时上下文协议 `picker:context` / `picker:clear` / `picker:getContext`、`resume` / `focusNote`、`picker:capture` 的 `useExistingBatch`。
- 后台 `picker-bridge.ts` 只保留截图/编辑器相关协议（`picker:capture`、`annotator.getDraft/save/cancel`、`picker:selection`）；`elementPicker.marks` 广播与状态响应中的 `marks` 移除。
- 删除不再使用的 `picker-marks-layer.ts` 及其测试、标记模式测试 `element-picker-marks.spec.ts`，恢复 `tests/element-picker.spec.ts` 到 `853594b` 版本。

### 2.3 固定截图不缩小、保持等比例、Pin 后可被 MCP 读取

- `picker-pinned-layer.ts` 的卡片图片去掉 `max-h-[220px] max-w-[280px]` 的固定缩小上限，改为按图片自然尺寸显示（`h-auto w-auto object-contain`，仅以视口宽高为上限，保证不超出屏幕且始终保持宽高比，不拉伸变形）。
- 放大预览同样保持自然比例（`h-auto w-auto object-contain`，以 90vw/90vh 为上限），小图按原尺寸显示。
- 卡片默认定位在图片加载完成后按实际尺寸重新计算并夹取到视口内；加载前用占位尺寸。
- Pin 链路保持：`annotator.save` → `savePickedScreenshot` 写入该 tab 的 `PickedBatch.screenshot` → `read_selected_context` 返回 text + image 内容块。直接截图（hover Screenshot）会先清掉旧的复制选择批次，再以新的 batchId 保存截图，因此 Pin 后无需额外操作即可被 MCP 读取。

## 3. 实现范围

- `src/inpage/element-picker/index.ts`（回退到 `853594b` + 品牌标题）
- `src/inpage/element-picker-launcher.ts`（恢复 `selectOnly`、移除 hover Mark/marks layer，保留截图/overlay/pinned）
- `src/inpage/picker-hover-actions.ts`（仅截图按钮）
- `src/inpage/picker-pinned-layer.ts`（原尺寸等比显示）
- `src/background/picker-bridge.ts`、`src/background/index.ts`、`src/lib/messages.ts`（移除标记上下文协议，保留截图保存与 MCP 读取）
- `src/lib/i18n.ts`、`src/sidepanel/SettingsTab.tsx`（恢复 Select without copying 开关与文案）
- 删除 `src/inpage/picker-marks-layer.ts`、`tests/picker-marks-layer.spec.ts`、`tests/element-picker-marks.spec.ts`
- 测试：`tests/element-picker.spec.ts`（回退）、`tests/element-picker-launcher.spec.ts`、`tests/picker-hover-actions.spec.ts`、`tests/picker-bridge-capture.spec.ts`、`tests/picker-pinned-layer.spec.ts`
- 文档：README en/zh、CHANGELOG、本 spec、旧 spec 指针、memory

## 4. 验收

- 单测：准星点击按 `selectOnly` 打开 copy 选择器、Ctrl/Cmd+点击与 `picker:selection` 行为回归；hover 菜单只有 Screenshot；直接截图不带 `useExistingBatch` 且隐藏/恢复页面控件；Pin 保存后 `read_selected_context` 返回 image 块；Pin 卡片图片类不含固定缩小上限并保持 `w-auto h-auto object-contain`。
- 真机：hover 准星只出现截图按钮；设置页开关打开后点准星进入选中不复制多选，关闭后点击复制；Pin 后卡片显示原比例截图且不缩小，MCP `read_selected_context` 返回该截图。

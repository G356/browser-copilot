# 标记模式：默认多选、点击切换、隐藏顶部工具栏

- 日期：2026-12-22
- 状态：已实现（2026-12-22）；**随后由 [2026-12-22-mark-mode-live-esc-clear-design.md](./2026-12-22-mark-mode-live-esc-clear-design.md) 修订：直接点击准星恒定复制、标记模式 Esc 清空标记和批注后退出、设置页移除“直接进入标记模式”开关；本文中“Esc 退出保留标记”“直接点击按设置进入标记模式”的描述已被取代。**
- 相关：`specs/2026-12-21-element-picker-annotations-design.md`、`specs/2026-12-21-picker-pin-frame-hover-design.md`

## 1. 用户反馈

标记模式下：

1. 点击元素就是选中，不应需要 Ctrl/Cmd 才能多选。
2. 不展示顶部工具栏，只提示按 Esc 退出。

用户此前已确认：准星单击仍保留“复制元素并关闭”的旧行为；标记模式通过悬停菜单的 **Mark**、设置里的“直接进入标记模式”、Ctrl/Cmd+点击、拖动框选或批注气泡进入。

## 2. 行为

### 2.1 默认多选（点击切换）

- 在标记模式下，普通单击任意元素就把该元素加入当前有序选择，不需要 Ctrl/Cmd。
- 单击已经选中的元素则把它从选择中移除（切换）；如果要移除的标记带有批注，沿用现有确认提示（改成“移除标记会丢掉批注”的措辞）。
- 单击页面空白不改变选择；不触发页面点击或复制。
- 拖动框选在标记模式下同样默认追加：只把完全落在框内、尚未标记的元素加进来，不再因为没按 Shift 就清空已有标记。框选本身不会取消已有标记。
- 复制模式（未进入标记模式）的普通单击行为不变：复制元素并关闭。Ctrl/Cmd+点击、拖动框选仍可从复制模式进入标记模式；进入后普通点击即多选。
- 键盘 Enter 在标记模式下与点击一致（切换当前悬停/锁定元素；没有目标时无操作）。
- 上限仍为 10 个；批注编辑、持久标记层、批次上报和 MCP 读取契约不变。

### 2.2 隐藏顶部工具栏

- 进入标记模式（点击 Mark、selectOnly 直接打开、hover Mark、恢复已有标记、Ctrl/Cmd+点击或拖动进入）后，隐藏顶部命令条（Mark / Screenshot / Clear / Close 及计数）。
- 在其位置显示一条**不可交互**的提示（`pointer-events: none`，不遮挡页面点击）：
  - 中文：`点击元素可多选 · 按 Esc 键退出`
  - English: `Click elements to select multiple · Press Esc to exit`
- 提示带 `data-role="mark-mode-hint"`、`role="status"`，使用语义 token 与现有命令条一致的浮层样式。
- 按 Esc 退出选择器；标记保留（已实时上报并由页面标记层显示）。若正在编辑批注，Esc 仍只取消该次批注编辑，不退出标记模式。
- 复制模式尚未进入标记时，顶部命令条保持原样（Mark / Screenshot / Clear / Close）；进入标记模式后它即隐藏。之后需要截图时：按 Esc 退出，再悬停准星点 **Screenshot**（截图会带上当前批次标记）。
- 标记模式下不再提供 in-picker 的 Screenshot / Clear 按钮；单元素取消通过再次点击元素完成（不做“清空全部”的新按钮，本轮不新增）。

## 3. 实现范围

- `src/inpage/element-picker/index.ts`：新增本地 STRINGS（markModeHint、移除确认措辞）、标记模式提示元素、命令条/提示显隐、点击与框选的多选语义；删除已无调用的 `replaceMarks`；`captureScreenshot` 的 copy-mode 入口仍保留（不带标记；带标记的截图由准星 hover 的 Screenshot 走后台直接捕获）。
- 测试：`tests/element-picker-marks.spec.ts`、`tests/element-picker.spec.ts` 更新为默认多选、切换、框选追加、标记模式隐藏命令条与提示；复制模式和 hover 截图回归。
- 文档：README en/zh、CHANGELOG、新 spec 及旧 spec 指针。
- 不修改后台、annotator 浮层、hover/pin 模块和 MCP 协议。

## 3.1 实现备注

- 进入标记模式后命令条整体 `display: none`；顶部提示为 `role="status"` 的不可交互文本，不展示计数。
- 点击/Enter 在标记模式下一律走 `toggleMark`（无需修饰键）；复制模式的普通点击仍复制并关闭，Ctrl/Cmd+点击仍作为进入标记模式的另一条路径保留。
- 框选默认追加（不再需要 Shift），移除旧 `replaceMarks` 替换路径与“重新框选替换旧选择”的确认；移除带批注的标记仍会确认，措辞改为“移除这个标记会丢掉它的批注”。
- 标记模式不再显示 in-picker 的 Screenshot / Clear / Close 按钮；picker 内 `captureScreenshot` 只保留 copy-mode 的空上下文入口；带当前标记的截图仍通过准星 hover 的 Screenshot 走后台直接捕获（`useExistingBatch`）。
- 复制模式命令条上的 Mark / Screenshot / Clear / Close 保持原样（Clear 在复制模式下通常禁用），本轮不新增“清空全部”入口。

## 4. 验收

- 单测：标记模式首次点击加入；无需 Ctrl 再点第二/第三个元素加入；再点已选元素移除；移除带批注元素弹出确认；框选追加；命令条隐藏且提示文案含 Esc；Esc 退出后批注/标记保留；复制模式点击仍复制并关闭；复制模式命令条仍可见；hover Mark 打开的选择器默认处于标记模式并显示提示。
- 真机：unpacked 扩展下，hover Mark 进入标记后无顶部工具栏、顶部只有 Esc/多选提示；单击两个元素得到两个编号框，再点其中一个取消；Esc 退出后标记层仍在，hover Screenshot 截图带上剩余标记，MCP 可读。

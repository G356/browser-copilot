# 工作流提示词编辑：长文本输入时表单滚动条跳回顶部

- 日期：2026-12-21
- 状态：已实现（2026-12-21）
- 相关：`src/workflow-editor/blocks/shared/Field.tsx`、`tests/textarea-auto-grow.spec.tsx`、`memory/2026-12-21.md`

## 问题

在工作流编辑器里编辑 AI agent 算子的「提示词 *」等自动增高的多行文本字段时，文本很长会让整个编辑表单（`.wf-edit-block`）出现滚动条。用户滚到底部继续修改提示词，每输入一个字符，表单滚动条都会跳回顶部，看不到正在修改的位置。同一 bug 影响所有使用共享 `TextArea` 的表单字段（描述、选择器、JSON 等），不只是提示词。

## 根因

`Field.TextArea` 在每次 `value` 变化时自动调整高度：

1. `el.style.height = 'auto'` —— 把 textarea 临时折叠回 `rows` 的高度；
2. `el.style.height = ${el.scrollHeight}px` —— 再展开到新内容高度。

真实 Chromium 中，第 1 步使祖先滚动容器（`.wf-edit-block`）的内容高度瞬间变短。若其当前 `scrollTop` 已接近底部，浏览器会把 `scrollTop` 钳制到新的最大值（长提示词下即顶部附近）。第 2 步恢复 textarea 高度后，`scrollTop` 不会自动恢复，于是用户看到的滚动条回到顶部。

该 reset 是浏览器布局行为，jsdom 不做布局，所以单测看不出来；真实 unpacked dist + Chromium 探针可稳定复现：`scrollTop` 在输入后从 1406 变为 0。

## 方案

只改共享 `TextArea` 的自动增高逻辑，不动表单布局或滚动容器：

- 用 `useLayoutEffect` 执行增高，在浏览器绘制前完成测量与恢复，避免可见闪动。
- 在把高度设为 `auto` 之前，记录 textarea 自身的 `scrollTop` 以及所有当前 `scrollTop > 0` 的祖先元素的 `scrollTop`。
- 写入最终高度后，同步恢复这些 `scrollTop`。祖先的新内容高度已恢复，浏览器不会再把恢复值钳制回 0（除非内容确实变短到该值超出新上限，此时按新上限显示底部）。
- 不引入新的样式方案、不修改 `editor.css`、不触碰其他表单字段的滚动或聊天输入框的增高逻辑。

## 验收

- 新增 jsdom 组件测试：模拟「折叠测量时浏览器钳制祖先 `scrollTop`」的布局结果，断言输入后祖先与 textarea 的 `scrollTop` 保持原值、textarea 仍长出正确高度；修复前该用例失败。
- 真实 Chromium（unpacked `dist`）探针：80 行提示词的表单滚到底部，末尾追加字符后 `.wf-edit-block` 的 `scrollTop` 保持在底部（±8px），提示词内容正确追加。
- 现有 `TextArea` 相关用例（`/` 变量菜单、表单往返）保持通过；`typecheck`、`test`、`build`、`format:check` 通过。

## 实测

真实 Chromium（unpacked `dist`）+ 80 行提示词表单，光标放在末尾后滚到底部（`scrollTop=1406`），追加「（追加）」：

- 修复前：输入后 `scrollTop` 变为 `0`（表单回到顶部）。
- 修复后：输入后 `scrollTop` 仍为 `1406`，提示词末尾内容正确追加。
- 新增 jsdom 用例在旧实现上 2/2 失败，在新实现上 2/2 通过。

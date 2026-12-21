# 设置：本地 Agent 接入卡片默认收起

- 日期：2026-12-21
- 状态：已实现（2026-12-21）
- 相关：`src/sidepanel/SettingsTab.tsx`、`specs/2026-12-21-settings-help-icons-design.md`

## 目标

设置页的「本地 Agent 接入」卡片在默认状态占用了一整块设置区域，却只在配置本地编码 Agent 时才会用到。改成默认收起，点击卡片标题后再展开显示卡片内容。

## 交互

- 卡片标题变成可点击的折叠开关：左侧 `▸`/`▾` 指示当前状态，后面是标题「本地 Agent 接入」；右侧的 ⓘ 说明图标保持在开关之外。
- 初始状态 `localAgentOpen = false`：不渲染开关、连接状态、窗口分配/绑定区和「配置接入」按钮，整张卡片只占一行标题。
- 点击标题（或聚焦后按 Enter/Space）展开/收起：
  - 开关为真实 `<button>`，带 `aria-expanded`；展开时 `aria-controls="local-agent-settings-body"` 指向卡片正文；
  - 正文沿用原有内容：允许 localhost 页面控制浏览器的开关、连接状态与错误、Agent 绑定、配置接入按钮；启用开关后「配置接入」按钮照旧出现；
  - 点击 ⓘ 只打开说明浮层，不切换卡片的展开状态；
  - 展开/收起不做持久化：重新打开面板回到默认收起；同一面板会话内切换标签页保留当前展开状态（SettingsTab 始终挂载）。
- 仅改这一张卡片；其它设置卡片的折叠状态、说明图标和内容保持不变。

## 验证

- 真实 Chromium（unpacked `dist`）探针：
  - 打开设置页时卡片为收起状态（`aria-expanded="false"`，正文不存在），卡片内开关与「配置接入」按钮不在页面文本中；其它设置卡片仍可见。
  - 悬停 ⓘ 显示 `settingsLocalAgentIntro` 说明且不会展开卡片。
  - 点击标题展开：正文出现，开关为 `role="switch"`；启用开关后「配置接入」按钮出现；再次点击收起。
  - 键盘 Enter 可展开/收起。
  - 截图保存在 `tmp/local-agent-collapse-shots/`（`local-agent-collapsed.png`、`local-agent-expanded.png`）。
- 原有设置说明图标探针保持全部通过。
- `pnpm typecheck`、`pnpm test`（574 文件、6530 用例）、`pnpm format:check`、改动文件 eslint、`pnpm build` 通过；CI 全量验证。

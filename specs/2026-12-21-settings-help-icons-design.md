# 设置页说明收进 ⓘ 图标

- 日期：2026-12-21
- 状态：已实现（2026-12-21）
- 相关：`src/sidepanel/components/InfoHint.tsx`、`src/sidepanel/SettingsTab.tsx`、`src/sidepanel/ModelsTab.tsx`、`src/sidepanel/TeamSharingCard.tsx`、`src/sidepanel/update/UpdateSettingsCard.tsx`、`src/sidepanel/FeedbackCard.tsx`、`src/lib/i18n.ts`、`tests/settings-help-hint.spec.tsx`

## 目标

设置页（「设置」与「模型设置」两个标签，以及其中的团队共享、更新、反馈卡片）把每个模块和字段的说明描述直接平铺在页面里，页面显得拥挤、难以扫读。改成：说明收进对应标题/字段旁的 **ⓘ** 信息图标，**hover** 或**点击**图标才显示说明。

不是所有文字都要藏起来：

- **收进图标**：模块说明（卡片标题下那段介绍）与字段/分组的描述性说明。
- **保持可见**：当前状态（当前目录、当前模型、连接状态、检查结果等）、错误提示、安全警告（API Key 明文、本地 Agent 的浏览器控制警告、公开仓库/只读令牌警告、浏览器存储不可用等）、操作指引/链接（创建令牌、导出适配器、未打包版本提示等）以及动态内容（如「将下发：…」「已添加 N 个模型」「本次已选择 N 个模型」）。这些不是装饰性描述，隐藏会增加误操作风险。

## 交互

新增共享组件 `InfoHint`（`src/sidepanel/components/InfoHint.tsx`）：

- 触发器是一个真实 `<button>`，显示 lucide `Info` 图标；`aria-label` 使用新 key `settingsHelpButton`（en：`Show description for {topic}`，zh-CN：`查看「{topic}」说明`），并带 `aria-expanded` / `aria-controls` / `aria-describedby`。
- **hover** 图标立即显示说明浮层；鼠标离开图标或浮层后约 120ms 关闭，允许用户把鼠标移进浮层阅读或选择文字。
- **点击** 固定/取消固定：点击后浮层保持打开，再次点击、点击浮层之外或按 `Esc` 关闭。触摸设备同样可点开。
- 浮层通过 `createPortal` 挂到 `body`，`position: fixed` 定位在图标下方（下方空间不足时改到上方），水平方向夹在视口内；宽度 `min(18rem, 100vw - 16px)`，`max-height` 按可用空间限制并可在内部滚动；设置面板滚动或窗口缩放时跟随图标。
- 样式只用 Tailwind 语义 token 类（`bg-panel-2`、`border-border`、`text-ink` 等）；按钮类用 `!` 覆盖侧栏未分层的 `button` 基线样式（与 `src/ui/Switch.tsx` 同一做法），不改 `styles.css`。
- 图标不嵌套在 `<label>` 内；需要图标与 `<label>` 并排时，把标签和图标放进同一个 flex 行，避免点击图标误触输入框/开关。`NumberInput` 没有 `id` 时用 `aria-label` 保持关联。

## 覆盖范围

### 设置（SettingsTab）

| 位置                    | 收进图标                                                                                                                                                           | 保留可见                                                                                |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| 故障恢复                | `settingsRecoveryIntro`                                                                                                                                            | 按钮                                                                                    |
| 下载目录                | `settingsDownloadDirIntro`；Locate 按钮旁 `settingsDownloadDirLocateHint`                                                                                          | 当前目录/未配置状态、下载提示、自动保存开关                                             |
| 本地 Agent 接入         | `settingsLocalAgentIntro`；`AgentBindingsCard` 的 `settingsLocalAgentBindingsHint`；对话框内 `settingsLocalAgentAllowReloadHint`、`settingsLocalAgentMcpHint`      | 连接状态、错误、`settingsLocalAgentWarning`、导出路径/导出提示、MCP 路径占位/已导出提示 |
| 元素选择器              | `settingsElementPickerIntro`                                                                                                                                       | 两个开关、格式下拉                                                                      |
| 无人值守目标窗口        | 标题旁 `settingsWindowPolicyHelp`；并行窗口上限旁的 `settingsMaxRunWindowsHelp`                                                                                    | 下拉框、当前值                                                                          |
| 模型上下文与工具        | 标题旁 `settingsContextIntro`；三个折叠区标题旁分别 `settingsSystemPromptHint`、`settingsToolsHint`、`settingsOperatorToolsHint` + `settingsOperatorToolsReadOnly` | 各折叠区状态（默认/自定义、N/M 已启用）、工具开关、警告                                 |
| 历史记录保留上限        | 标题旁 `settingsHistoryRetentionHint`                                                                                                                              | 四个数字输入                                                                            |
| 页面读取权限            | `settingsPageAccessIntro`                                                                                                                                          | 检测按钮与检测结果                                                                      |
| 存储位置                | `settingsStorageIntro`                                                                                                                                             | 当前模式/目录、错误、待写数量、目录不可用提示                                           |
| 安装信息                | `settingsInstallInfoIntro`；打开扩展程序页按钮旁 `settingsInstallOpenHint`                                                                                         | 版本/安装方式/ID/地址列表、按钮                                                         |
| 团队共享                | 标题旁 `settingsTeamIntro`；GitHub 令牌标签旁 `settingsTeamTokenHint`                                                                                              | 已连接列表、公开/只读警告、创建令牌链接、错误                                           |
| 更新                    | 标题旁 `updateSettingsHint`                                                                                                                                        | 版本、检查结果、错误/重试、手动更新提示、最后检查时间、按钮                             |
| 反馈                    | 标题旁 `feedbackIntro`                                                                                                                                             | 按钮                                                                                    |
| 更新卡片之外的状态/错误 | —                                                                                                                                                                  | 全部保留                                                                                |

### 模型设置（ModelsTab）

| 位置                   | 收进图标                                                                                                                           | 保留可见                                                                                    |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| 模型服务               | 标题旁 `settingsProvidersIntro`                                                                                                    | 提供商卡片、资源状态、空状态、预设选择                                                      |
| 编辑提供商对话框       | Base URL 标签旁 `settingsBaseUrlHint`；模型标签旁 `settingsModelActiveHint`                                                        | 预设说明（随预设动态变化）、免费模型工具调用警告、API Key 本地存储说明、添加/已添加模型计数 |
| 图片识别模型           | 标题旁 `settingsImageModelIntro`；OCR 语言标签旁 `settingsOcrLanguageIntro`；编辑对话框内模型标签旁 `settingsImageModelSelectHint` | 当前选择、模型数量、Tesseract/模型错误提示                                                  |
| AI 接管模型（AI 调试） | 标题旁 `settingsTakeoverModelIntro`；编辑对话框内模型标签旁 `settingsTakeoverModelSelectHint`                                      | 当前选择、模型数量                                                                          |

## 验证

- 新增 `tests/settings-help-hint.spec.tsx`：InfoHint 初始不渲染浮层；hover 显示；离开后延迟关闭；点击固定；再次点击/外部点击/`Esc` 关闭；可访问名中英文正确。并静态渲染 `FeedbackCard` / `TeamSharingCard` / `UpdateSettingsCard`，断言卡片说明不再出现在页面正文中，同时 ⓘ 按钮存在；关键状态与链接仍在。
- 现有 `FeedbackCard` / `TeamSharingCard` / `UpdateSettingsCard` / `ModelsTab` / `settings-*` UI 测试保持通过。
- 真实 Chromium（unpacked `dist`）探针：打开设置与模型设置页截图；hover 图标出现说明；点击图标后移开鼠标仍显示；点击外部与 Esc 关闭；说明不再平铺；状态、警告、链接仍直接可见。
- `pnpm typecheck`、`pnpm test`、`pnpm format:check`、改动文件 eslint、`pnpm build` 通过；CI 全量验证。

## 实测（2026-12-21）

- `tests/settings-help-hint.spec.tsx` 6/6 通过（初始隐藏、hover 显示/延迟关闭、点击固定、二次点击/外部点击/Esc 关闭、键盘激活、中文可访问名）；相关设置类 UI 测试 8 个文件 64/64 通过。
- 全量 `pnpm test`：574 个文件、6530 个用例全部通过；`pnpm typecheck`、`pnpm format:check`、改动文件 `eslint`、`pnpm build` 全绿。
- 真实 Chromium 探针（unpacked `dist`，`tmp/settings-help-probe.mjs`，临时产物不入库）：
  - 设置页与模型设置页的静态说明（故障恢复、下载目录、本地 Agent、元素选择器、窗口策略、系统提示词、工具、算子工具、历史保留、页面读取权限、存储位置、安装信息、团队共享、更新、反馈、模型服务、OCR 语言、AI 接管模型）不再出现在平铺文本中；标题、当前状态（如「暂未配置下载目录。」）、自动保存开关、「创建令牌」链接、空状态与安全警告仍直接可见。
  - hover ⓘ 显示说明，指针移入浮层后保持打开，移出后关闭；点击固定后移开鼠标仍显示；再次点击、点击外部、Esc 均关闭；底部图标的浮层翻转后仍在视口内。
  - 三个折叠区（系统提示词/工具/工作流算子工具）标题旁都有 ⓘ，展开工具区后说明仍不回流到正文；算子工具的浮层同时包含只读说明。
  - 模型编辑对话框内「接口地址」「模型」说明已收进图标，密钥本地存储安全提示仍可见；对话框可通过 Esc 关闭。
  - 截图保存在 `tmp/settings-help-shots/`（`settings-top.png`、`settings-hover.png`、`settings-click.png`、`models-hover.png`、`models-dialog.png`）。

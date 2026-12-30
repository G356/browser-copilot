# 聊天工具调用详情

- 日期：2026-12-30
- 状态：已实现；自动化验证通过，真实 Chrome 入口验收 BLOCKED
- 相关：`src/sidepanel/ChatTab.tsx`、`src/background/agent.ts`、`src/background/restore.ts`

## 问题

聊天中的工具卡片展开后只重复显示一行结果摘要；`load_tools` 等没有专用摘要的调用甚至只显示工具名。模型实际传入的参数和后台收到的原始结果没有进入面板事件，历史恢复也只保留 `← name: summary`，因此用户无法排查调用了什么、返回了什么。

## 方案

不新增第二套工具执行或审计数据源，直接扩展现有 `tool.start` / `tool.result` / `restore` 展示协议：

1. `tool.start` 携带脱敏、限长后的格式化参数，运行中的卡片即可展开查看。
2. `tool.result` 携带同一份参数与完整工具输出；提前返回的阻止、拒绝、参数错误分支也必须带上已有结果。
3. `restore` 从已保存的 assistant `tool_calls` 与 tool 消息恢复参数和原始结果；旧记录没有这些字段时维持现有摘要，不伪造详情。
4. 卡片摘要行不变，展开后增加“参数”和“结果”两个代码区块。JSON 自动缩进，非 JSON 原文展示；空内容显示对应空状态。超过展示预算的字符串和总长度会截断并标注。
5. 参数中的敏感键、`get_secret`、密码/验证码目标对应的输入值必须遮盖；`run_plan` 等嵌套步骤使用同一套目标判断。只有无法确认目标的旧 ref 调用保守隐藏输入值，普通 CSS selector 等目标字段仍保留。模型上下文和已保存 transcript 不变，只处理发往面板的展示副本。
6. 历史恢复没有实时快照，因此优先使用参数中已 hydrate 的 `target` / `label` / `type`；无法恢复目标信息的旧 `fill` 调用不展示原始值。

## 边界

- 不改工具执行逻辑、模型请求格式、历史会话列表和工作流运行日志。
- 不把完整页面快照无上限地送入 React 面板；展示预算仅用于 UI，不影响后台保存的原始结果。
- 子 Agent 事件通过现有转发自动继承详情，不另建通道。

## 验证

- 纯函数测试：参数 JSON 格式化、畸形 JSON 的可识别敏感键、结果 JSON 脱敏、长度限制、历史 tool_call 关联。
- 组件测试：运行中可查看参数，完成后展开同时看到参数和完整结果；收起再展开保留；恢复历史后仍可查看；旧记录没有参数时显示兼容空状态。
- 后台事件测试：`load_tools` 的真实 agent turn 同时发出参数与结果；密码 `fill` 与嵌套 `run_plan` 的摘要、参数和事件均不含测试明文；原始模型 transcript 保持不变。
- 已通过：`tsc --noEmit` + `tsc --noEmit -p tsconfig.tests.json`；`env -u NODE_OPTIONS corepack pnpm test`（577 个文件、6583 项）；`prettier --check .`；`vite build`；在仅含 HEAD + 本次改动的干净临时副本中 `eslint .`（0 error，8 个既有 warning）。
- Runner：`tsc --noEmit -p server/tsconfig.json` 通过；单 worker `vitest run` 共 16 个文件、125 项通过。默认并发首次有一个 checkpoint 延迟落盘用例失败，单独重跑和单 worker 全量复跑均通过，未修改该模块。
- 默认测试命令在 WorkBuddy 注入的 Node shim 下会因失效的 `/tmp/workbuddy-sandbox-broker-*.sock` 在收集前报 `ECONNREFUSED`；仅对测试进程取消 `NODE_OPTIONS` 后原始 `pnpm test` 通过，未修改仓库或共享安全配置。
- 本机直接 `eslint .` 会扫描未忽略的 `tmp/` 嵌套工程和 `dist-firefox/`，因此用上述干净副本代表 CI 的无生成物工作树；未修改共享 ESLint 配置。
- 真实扩展：BLOCKED。正式版 Chrome 159 忽略 `--load-extension`；扩展管理页可开启开发者模式，但原生目录选择器无法通过当前系统辅助功能权限自动操作；`Extensions.loadUnpacked` 在该正式版返回 `Method not available`；Playwright Chromium 下载停在 40% 后终止。未能从真实聊天入口点击验证。临时验证脚本、报告和截图仅保留在 `tmp/`。

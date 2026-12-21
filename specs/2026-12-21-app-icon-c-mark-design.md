# 应用图标换新：C 形电路标志（铺满画框）

- 日期：2026-12-21
- 状态：已实现（2026-12-21）
- 相关：`scripts/generate-icons.mjs`、`scripts/assets/icon-source.png`、`public/icons/`、`website/icons/`、`website/og-image.svg`、`tests/app-icon.spec.ts`
- 前序：`specs/2026-12-21-app-icon-refresh-design.md`（同日中午的圆形脑电路版本，已被本次取代）

## 目标

用户提供了一张新的 1280×1280 标志（白底、蓝色「C」形电路、右上角「AI生成」水印），要求以它为项目 icon，并**撑满整个画框**。本次替换同日早些时候的蓝底脑电路图标，所有图标位置保持不变：

- 扩展清单 16 / 32 / 48 / 128、工具栏、管理页、侧边栏与编辑器 favicon、悬浮按钮与通知；
- 官网、文档站 favicon / 页头 / 页脚（`website/icons`）；
- `website/og-image.svg` 内嵌的分享图标。

## 源图清理与满画框裁切

- 原图：1280×1280 JPEG。蓝色标志的外接框（按蓝色通道判定）约 x=224..1034、y=205..1075，宽 811、高 871，宽高比约 0.931；「AI生成」水印在标志之外的右上角（约 x=1000..1237、y=42..134）。
- **白底转透明**：标志只有蓝与白两色，蓝色部分的红通道很低（内部 R 约 0–60，背景 R ≥ 235）。以红通道作 alpha：R ≤ 85 完全不透明，R ≥ 235 完全透明，中间线性过渡；再按白底解除混色 `F = (P − (1−α)·255) / α`，保留抗锯齿边缘。
- **水印门控**：以 `(B − R) > 20` 提取蓝色种子并膨胀 4px 作为门控，alpha 只保留门控内像素；灰色水印在门控外，不进入母版。
- **紧贴外接框**：取 alpha>8 的外接框；以 `max(宽, 高) = 871` 为边长做正方形裁切，让标志上下贴边。左右只剩标志自身比例带来的约 3% 透明空隙（不做非等比拉伸，避免变形）。按预乘 alpha + Lanczos 缩为 512×512 RGBA PNG，写入 `scripts/assets/icon-source.png`。
- 母版中标志高度占满 100%，宽度约 93.8%（母版 alpha 外接框 x=15..497），水印区域与水印文字完全不在母版内。

## 生成

- [`scripts/generate-icons.mjs`](../../scripts/generate-icons.mjs) 简化为：解码母版 → 16/32/48/128 预乘面积平均下采样 → 同时写 `public/icons/` 与 `website/icons/`。圆形脑图标使用的「白色覆盖率对比」步骤随旧素材一起移除；新标志没有需要提亮的白色前景。
- `tests/app-icon.spec.ts` 继续锁定四档尺寸、8-bit RGBA、`public` 与 `website` 副本一致，以及 512 RGBA 母版。
- `website/og-image.svg` 的 base64 `<image>` 更新为新 `icon-128.png`。

## 验证

- `pnpm icons` 连跑两次哈希一致；`public/icons` 与 `website/icons` 哈希相同。
- 图标 alpha 外接框高度等于画框高度（16 满宽，32/48/128 宽约 94–96%），四角 alpha=0；16px 在浅色与深色背景上仍能辨认 C 形轮廓。
- `pnpm typecheck`、`pnpm format:check`、改动文件 eslint、`tests/app-icon.spec.ts`、`pnpm build`、`pnpm build:no-ocr`、`pnpm build:firefox` 通过；`dist*/icons` 与 `public/icons` 哈希一致。
- Chromium 探针：官网中英页头 32px / 页脚 16px、文档页头、OG 图内嵌新图标、unpacked 扩展的清单图标（16/32/48/128）与侧边栏 favicon 全部加载成功。
- 推送后 GitHub Pages 部署成功，线上 `icons/icon-{16,32,48,128}.png` 与 `og-image.svg` 与仓库文件哈希一致。
- 全量 `pnpm test` 由 GitHub Actions CI 在干净 runner 上验证；本机高负载时既有存储类用例有 5 秒超时波动，单独重跑通过（详见提交说明与 memory）。

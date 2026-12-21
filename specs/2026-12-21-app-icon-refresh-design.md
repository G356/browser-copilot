# 应用图标换新：蓝底脑电路标志

> 2026-12-21 晚些时候用户提供了新的「C」形电路标志并要求铺满画框：当前图标与生成规则已改为 [`2026-12-21-app-icon-c-mark-design.md`](./2026-12-21-app-icon-c-mark-design.md)，本文保留为中午圆形脑电路版本的记录。

- 日期：2026-12-21
- 状态：已实现（2026-12-21）；随后被 C 形标志版本取代
- 相关：`scripts/generate-icons.mjs`、`scripts/assets/icon-source.png`、`public/icons/`、`website/icons/`、`website/og-image.svg`、`tests/app-icon.spec.ts`

## 目标

用户提供了一张蓝底白色「大脑 + 电路」标志（AI 生成图：白色方底、右上角带「AI生成」水印），要求用它作为项目 icon。替换原来的 lucide `bot` 图标，覆盖：

- 扩展清单图标（16 / 32 / 48 / 128）、工具栏、管理页、侧边栏与编辑器 favicon、页面悬浮按钮与通知图标；
- 官网与文档站的 favicon / 页头 logo / 页脚图标（`website/icons`）；
- 站外分享图 `website/og-image.svg` 中原本内嵌的旧 bot 线稿。

入口不变：清单和页面仍引用 `icons/icon-{16,32,48,128}.png`，扩展 ID、存储、资源引用都不改。

## 源图清理

- 原始素材为 2048×2048 JPEG。蓝色圆形区域可拟合为椭圆：中心约 (1023.5, 1026.5)，半径约 896.5×911.5；圆外为白色方底，「AI生成」水印在圆外右上角。
- 用抗锯齿椭圆蒙版裁出圆形区域：蒙版外 alpha=0，直接去掉白色方底和水印；按预乘 alpha 做 Lanczos 下采样，存为 512×512 透明 PNG `scripts/assets/icon-source.png`。
- 该清理后的 512 母版是唯一源文件；带水印的原图不入库。圆本身有约 1.7% 的横向/纵向差异（源图如此），保留实际轮廓，不做二次几何变形。

## 生成

`scripts/generate-icons.mjs` 只用 Node 标准库（`zlib` + 手写 PNG 编解码），不新增图像依赖：

1. 解码 `icon-source.png`（8-bit 非隔行 RGBA；支持 PNG 五种 scanline filter）。
2. 对 16 / 32 / 48 / 128 做**精确面积平均**下采样，颜色在预乘 alpha 下累计，避免透明角把白色混进蓝色边缘。
3. 源图只有蓝和白：蓝色的红通道约等于 0，因此下采样后的红通道就是每个输出像素的白色覆盖率。对覆盖率做 0.2–0.8 的 smoothstep，并利用 `像素 = 蓝 × (1−w) + 白 × w` 还原底色；这样 16–32px 的大脑轮廓与电路不会被平均成淡蓝糊，同时保持蓝白渐变。
4. 编码为 8-bit RGBA、非隔行 PNG（无 filter）并**同时**写入 `public/icons/` 与 `website/icons/`，两个提交副本不再靠手工复制同步。
5. 旧 lucide bot 矢量几何代码全部删除，`pnpm icons` 现在只能产出新图标。

## 分享图

`website/og-image.svg` 原先内嵌的是旧 bot 线稿（`<g transform="translate(540, 120)">…`）。改为内嵌新的 128px 图标（base64 `<image>`，版面位置/尺寸与旧标志相当），其余标题、副标题、功能胶囊不变。

## 验证

- `pnpm icons` 连续运行两次，四个尺寸的文件哈希一致；`public/icons` 与 `website/icons` 哈希相同。
- 四个 PNG 为 16 / 32 / 48 / 128 的 8-bit RGBA，圆外透明；16 / 32 在浅色、深色背景上仍能辨认蓝底白脑轮廓。
- 图内无水印（水印位于圆外，alpha 蒙版已遮掉）。
- `pnpm build` 后 `dist/icons/` 四个文件与 `public/icons/` 一致；`pnpm build:firefox` / `pnpm package` 通过。
- 真实 Chromium 打开官网/文档页（favicon、页头、页脚）与 unpacked 扩展侧边栏/编辑页，图标显示为新标并截图记录。
- 新增 `tests/app-icon.spec.ts` 锁定尺寸、RGBA 格式与两处副本一致。

## 实测（2026-12-21）

- `node scripts/generate-icons.mjs` 连跑两次，四个尺寸的哈希完全一致；`public/icons` 与 `website/icons` 哈希相同。
- `pnpm typecheck`、`pnpm format:check`、改动文件 `eslint` 全绿；`tests/app-icon.spec.ts` 2/2 通过。
- `pnpm build`、`pnpm build:no-ocr`、`pnpm build:firefox` 全绿；`dist*/icons/icon-*.png` 与 `public/icons` 哈希一致。
- Chromium 探针（`tmp/icon-browser-probe.mjs`，临时产物不入库）：`website/index.html`、`website/index-zh.html` 的 32px 页头图标和 16px 页脚图标均加载成功，favicon 链接存在；`website/docs/index.html` 页头 32px 图标加载；`website/og-image.svg` 内嵌新图标并渲染正确；unpacked `dist` 的清单图标四项与侧边栏 favicon 全部加载，尺寸分别为 16/32/48/128，截图保存在 `tmp/icon-work/`。
- 源图水印区域（512 母版右上角）alpha 全为 0、RGB 全为 0；四个图标的四角 alpha=0、中心 alpha=255。
- 本机运行全量 `pnpm test` 时系统负载很高（load average 约 20–25），`operator-draft-durability`、`goal-verification-persist`、`scenario-storage-survival` 这些与本次改动无关的存储用例几次触发 5 秒超时；单独重跑这 3 个文件加 `tests/app-icon.spec.ts` 共 32 个用例通过。全量结果以干净 runner 的 CI 为准。

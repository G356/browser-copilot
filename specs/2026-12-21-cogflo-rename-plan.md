# Cogflo 更名计划（GitHub 仓库、对外品牌与旧名可检索）

- 日期：2026-12-21
- 状态：已完成（2026-12-21）
- 目标仓库：`dcc123456/cogflo`（由 `dcc123456/browser-copilot` 改名）
- 产品名：**Cogflo**（cognition + flow）
- 相关：README、website、docs、扩展 manifest / UI、GitHub 更新器与反馈入口、仓库描述 / 主题 / 主页

## 1. 需求与验收

用户要求：

1. 项目改名，GitHub 上只有这一个名字、没有同名重复仓库；
2. 改名后，别人搜索旧全名 `dcc123456/browser-copilot` 仍能找到本项目；
3. 能找到的项目页面能看到曾用名。

验收口径：

- `GET https://github.com/dcc123456/browser-copilot` 301 到 `https://github.com/dcc123456/cogflo`；
- `GET https://api.github.com/repos/dcc123456/browser-copilot` 301，跟随后的 `full_name` 为 `dcc123456/cogflo`；
- GitHub 仓库搜索默认查询旧全名 `dcc123456/browser-copilot` 能返回 `dcc123456/cogflo`，结果描述中展示 `Formerly dcc123456/browser-copilot`；
- `in:readme` 查询旧全名也能返回本项目（README 顶部更名说明）；
- 精确同名仓库（大小写不敏感、含 fork）为 0，且 `dcc123456/cogflo` 当前可用；
- 旧仓库名永久不再占用；否则 GitHub 重定向失效。

说明：GitHub 默认仓库搜索只索引仓库名、描述和 topics，不索引 README；GitHub 也不自动显示曾用名。因此曾用名必须显式写入仓库描述与 README，而不是依赖重定向或 README 单独生效。`in:name` / `repo:dcc123456/browser-copilot` 不会命中改名后的仓库，这是 GitHub 的检索语义，验收以默认搜索 / `in:description` / `in:readme` 为准。

## 2. 选名与证据

- 候选按“5–6 个字母、突出智能 + 工作流”筛选。`cogflo` = cognition（认知 / 智能）+ flow（工作流）。
- 2026-12-21 实测（未认证 GitHub 搜索 API，`in:name fork:true`）：`cogflo` 精确同名仓库 0；默认查询 `cogflo` 有 27 条近似结果（多为 `CogFlow` 系列），无精确同名。
- `https://github.com/dcc123456/cogflo` → 404（未被占用）；`https://github.com/cogflo` → 404（GitHub 用户名未占用）；npm `cogflo` → 404；`cogflo.com` 已注册（疑似停放），不作为硬性要求。
- 旧名 `browser-copilot` 本身并非 GitHub 全局唯一（存在 `geek-dream999/browser-copilot`），改名是必要的。

## 3. 范围：对外品牌全改，内部兼容标识保留

### 3.1 改为 Cogflo 的对外表面

- GitHub：仓库名、描述、主页 URL、topics、README/官网/文档/扩展显示名。
- 扩展：manifest `name` / `short_name` / `author` / `homepage_url`、action 标题、侧边栏/编辑器/offscreen 标题、UI 文案、系统提示、日志前缀、构建产物中的品牌字符串。
- 服务端：Web 控制台标题与文案、运行器文档、Docker 注释。
- 文档：`README.md`、`README.zh-CN.md`、`docs/workflow/**`（生成站点文档的源文件）、`docs/server.md`、`examples/local-agent/**`、`CONTRIBUTING.md`、`SECURITY.md`、`LICENSE` 标题/链接、`website/index*.html`、`website/llms.txt`、`og-image.svg`。
- 绑定 GitHub 的当前 URL：更新器、反馈入口、文档深链、manifest 主页、package 元数据、网站 canonical/OG/sitemap/robots、docs manifest 与生成器。
- 新增 README 更名说明（中英各一份）：保留旧全名 `dcc123456/browser-copilot`，说明旧地址重定向、扩展 ID 与数据保持不变，并交代保留的旧标识。

### 3.2 保留不变的内部/兼容标识

- 包名：`browser-copilot`、`browser-copilot-runner`、pnpm filter 与容器构建命令。
- 扩展身份：Firefox `GECKO_ID = browser-copilot@dcc123456.github.io`；Chrome 安装目录不因仓库改名而迁移。
- 存储与数据：`browser-copilot` 数据目录、`browser-copilot-fs` IndexedDB、`browser-copilot-downloads`、`browser-copilot-backup-*` 等路径与 key。
- MCP：服务名 `browser-copilot`、适配器导出目录 `Downloads/browser-copilot/`、`BROWSER_COPILOT_*` 环境变量、`serverInfo.name = browser-copilot-mcp`。
- 发布包文件名：`browser-copilot-<version>-ocr.zip` / `-no-ocr.zip` / `-firefox.xpi`；更新器据此选择资产。
- 历史记录：`release-notes/**`、`specs/**`、`memory/**`、`CHANGELOG.md` 既有条目、历史设计/审计文档中的旧名与旧链接保留；新更名说明与本次 CHANGELOG `[Unreleased]` 条目除外。

### 3.3 不做的迁移

- 不修改扩展 ID、包名、存储目录、MCP 服务名、发布包名；已有安装和配置不因内部标识变化而丢失。
- 不删除旧仓库、不新建 `dcc123456/browser-copilot` 占位仓库（会破坏旧 URL 重定向）。
- 不创建/推送 tag 或 Release；需要发版时另获用户明确指令。

## 4. GitHub 行为与兼容性风险

已核实（官方文档 + 对 `Eugeny/tabby`、`dani-garcia/vaultwarden` 等真实改名仓库的观察）：

- 仓库改名后，网页、API、git remote、releases、raw 等旧地址会重定向；**project Pages URL 不重定向**。
- 旧仓库名只做重定向，不作为搜索别名；GitHub 页面不会自动展示曾用名。
- Pages 站点将从 `https://dcc123456.github.io/browser-copilot/` 变为 `https://dcc123456.github.io/cogflo/`，旧 Pages 链接会失效；本仓库没有自有域名，接受该变化并更新所有站内绝对 URL。
- **已安装旧版本更新器风险**：旧版把旧仓库 URL 前缀写死；改名后旧 API 地址虽会 301，但响应的 release / asset URL 使用新仓库名，旧版校验会拒绝，自动更新失败。按 AGENTS.md §4 未获 tag 授权，本次不打 tag、不发布桥接版本；已安装用户需手动覆盖安装新版。新版本的更新器指向新仓库，可正常更新。

## 5. 实施步骤

1. 更新活跃文件中的品牌与 GitHub 绑定 URL（排除历史记录与外部并发改动中的文件）。
2. 更新 `scripts/docs-manifest.json`、`scripts/build-docs.mjs`、网站手工页、sitemap/robots/llms、README、package/manifest、更新器/反馈/文档链接与测试。
3. 运行 `pnpm docs:build`，提交生成的 `website/docs/*.html`。
4. 门禁：`pnpm typecheck`、`pnpm test`、`pnpm lint`、`pnpm format:check`、`pnpm build`、`pnpm build:firefox`、`pnpm server:typecheck`、`pnpm server:test`、`pnpm docs:check`。
5. 提交并推送代码前/后立即在 GitHub 重命名（用 Browser Copilot 本地 Agent MCP 操作网页）：仓库名 → `cogflo`；描述写入 `Formerly dcc123456/browser-copilot`；Homepage 改为新 Pages URL；topics 增加 `browser-copilot`、`cogflo`。
6. 验证重定向、默认搜索/`in:description`/`in:readme`、精确同名搜索、Pages 部署、更新器与反馈目标。
7. 追加 `memory/2026-12-21.md` 记录并更新 `memory/index.md`。

## 6. 验证命令

```bash
curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' https://github.com/dcc123456/browser-copilot
curl -sS -L https://api.github.com/repos/dcc123456/browser-copilot | jq -r '.full_name,.description'
curl -sS -G https://api.github.com/search/repositories --data-urlencode 'q=dcc123456/browser-copilot' | jq -r '.items[].full_name'
curl -sS -G https://api.github.com/search/repositories --data-urlencode 'q=dcc123456/browser-copilot in:readme' | jq -r '.items[].full_name'
curl -sS -G https://api.github.com/search/repositories --data-urlencode 'q=cogflo in:name fork:true' --data-urlencode 'per_page=100' | jq -r '[.items[] | select(.name|ascii_downcase=="cogflo")] | length'
```

（GitHub 搜索索引可能有分钟级延迟；未命中时等待后重试并确认描述/README 已生效。）

## 7. 验收结果（2026-12-21）

更名提交 `2fd8484` 推送后实测：

- 旧地址：`https://github.com/dcc123456/browser-copilot` → 301 `https://github.com/dcc123456/cogflo`；`api.github.com/repos/dcc123456/browser-copilot` → 301 到仓库数字 ID，跟随后的 `full_name` 为 `dcc123456/cogflo`；旧 git remote 的 `ls-remote` 正常。
- 旧名搜索：GitHub 仓库默认搜索 `dcc123456/browser-copilot` 返回 **1** 条结果——`dcc123456/cogflo`，摘要以 “Formerly dcc123456/browser-copilot.” 开头；`in:description` 同为 1 条；`in:readme` 为 2 条（新仓库与 `geek-dream999/browser-copilot`），新仓库排第一。浏览器真实打开该搜索页确认结果卡片显示了曾用名。
- 唯一性：`cogflo in:name fork:true` 共 28 条近似结果（多为 `CogFlow` 系），精确同名（大小写不敏感、含 fork）**只有** `dcc123456/cogflo`；默认搜索 `cogflo` 首位也是新仓库。
- 仓库信息：描述、Homepage（`https://dcc123456.github.io/cogflo/`）、topics（含 `browser-copilot` 与 `cogflo`）已更新；旧描述/旧品牌不再出现在仓库首页。
- 站点：`https://dcc123456.github.io/cogflo/` 与 `/cogflo/docs/index.html` 返回 200，首页标题为 `Cogflo — AI Browser Automation Chrome Extension & MCP Server`，页脚含 “Formerly Browser Copilot”；旧 Pages 地址 `https://dcc123456.github.io/browser-copilot/` 返回 404（GitHub 项目 Pages 不重定向，符合预期）。
- README：线上 `main` 的英文/中文 README 顶部均含更名说明与旧全名，其余当前品牌为 Cogflo；release 包名、MCP 服务名等兼容标识保留。
- 本地门禁见同日 memory 条目：typecheck / test（568 文件 6482 例）/ format:check / docs:check / build / build:firefox / server:typecheck / server:test 全绿；全仓 lint 因既有 `tmp/` 与 `dist-*` 产物失败，改动代码文件 eslint 0 error。
- 未验证项：当前 Chrome 中已加载的 unpacked 扩展仍是旧构建，未重载以避免中断用户正在使用的 MCP 会话；新构建的 manifest 已核对为 `name/short_name/author = Cogflo`、`homepage_url = https://github.com/dcc123456/cogflo`，Firefox `gecko.id` 保持 `browser-copilot@dcc123456.github.io`。

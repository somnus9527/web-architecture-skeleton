# Quality Tooling

> 标准 flat-config ESLint + Prettier + commitlint + husky + lint-staged 按行业标准生成。

新建前端项目默认 `pnpm`；生成脚本、lockfile 预期和脚手架下一步输出必须用 pnpm 命令。已有项目保持现有包管理器,除非用户明确批准迁移。

## 工具链版本(Node / pnpm)

Node 与 pnpm 的版本各自只有一个权威来源,不允许在 CI 里再写一份:

| 项   | 权威来源                                        | 取值                          |
| ---- | ----------------------------------------------- | ----------------------------- |
| Node | 仓库根 `.nvmrc` + `package.json` `engines.node` | 24(engines 写 `>=24.0.0 <25`) |
| pnpm | `package.json` `packageManager`                 | `pnpm@12.4.1`                 |

落地要求:

- 新机器、服务器、CI 一律通过 `bash scripts/install-toolchain.sh` 获取 pnpm；只校验版本用 `--check`。脚本从 `.nvmrc` 与 `packageManager` 读版本，装完再断言一次，版本不符就非零退出。
- 禁止 `npm i -g pnpm`、`npm i -g pnpm@latest`、`corepack prepare pnpm@latest` 这类不带精确版本的安装：npm 的 `latest` tag 会漂，2026-11 在测试服务器上实测装出过 pnpm 7。pnpm 7 不认识 `packageManager` 字段、也读不了新版锁文件，装错不会当场报错，而是等到构建或产物阶段才炸。
- 症状对照：锁文件版本/格式报错、依赖解析结果异常、`pnpm install` 行为与 CI 不一致时，先跑 `bash scripts/install-toolchain.sh --check` 排除版本问题，再查别的。
- CI 用 `actions/setup-node` 的 `node-version-file: .nvmrc` 读取版本,不得写死 `node-version: 24`。
- CI 用 `pnpm/action-setup` 的 `package_json_file`(monorepo 多应用时)或根 `packageManager` 读取 pnpm 版本,不得写死 `version:`。
- GitHub Action 自身必须跑在 node24 运行时: `actions/checkout`、`actions/setup-node` 不低于 `v5`,`pnpm/action-setup` 不低于 `v5`。低于该 major 会被 GitHub 强制降级并刷 Node 20 弃用告警。
- 升级 Node 或 pnpm 时,`.nvmrc`、`engines.node`、`packageManager` 三处同步改;任一处漂移都会被门禁拦下。
- monorepo 的 `.nvmrc` 只在 workspace 根保留,应用内不得留副本;应用 `engines.node` 必须与根 `.nvmrc` 主版本一致。

`node scripts/verify-gates.mjs` 会校验以上声明与 CI 配置一致,`node tools/check-toolchain.mjs` 在骨架仓库内一次校验全部变体与 workflow。

## Single App Versus Monorepo(配置放置策略)

工具链配置的放置位置是本文唯一的项目专属决策:

- 单应用项目把质量工具链配置放在应用根目录,直接服务当前 app。
- Monorepo 项目把基础配置放在 workspace 根目录,`apps/*` 与 `packages/*` 继承根配置后按框架、runtime、测试环境或发布目标扩展。
- 新建 monorepo 时,根目录应提供 ESLint、Prettier、Commitlint、EditorConfig、lint-staged、Husky、TypeScript base config 和聚合 `check` 脚本。
- `apps/*` 不应复制一套完全独立的 ESLint/Prettier/Commitlint/EditorConfig；如果目标 app 必须偏离根配置,应在 app 级配置中只覆盖差异,并在 handoff 中说明原因。
- 可以按需要增加 `packages/eslint-config`、`packages/tsconfig` 或 `configs/*` 承载共享配置；不要为了目录完整创建空配置包。
- Monorepo 的根 `check` 应聚合 lint、typecheck、format check 和必要 contract check；每个 app/package 仍应保留可单独执行的窄验证命令。
- 若引入 Turbo,handoff 必须说明为何需要 Turbo 以及哪些 task 被缓存。

## Architecture Boundaries

> 架构边界(`packages/*` 不依赖 `apps/*`、client 不依赖 server、shared 不引 runtime-only、跨包用包名 + `exports`、SSR/BFF server-only 不泄漏到浏览器入口)的权威定义见 [`./monorepo-workspace.md`](./monorepo-workspace.md),本文不重复。ESLint 在可行处用 import boundary 规则落地这些约束。

## Existing Projects

已有项目已有工具链时优先兼容。若 Husky、Commitlint、EditorConfig 或架构边界缺失,按改动范围决定直接补齐还是请用户批准更大范围的工具链迁移。

## 仓库门禁

骨架内置以下可执行门禁，派生项目不得删除：

| 命令                              | 作用                                                                            | 失败条件   |
| --------------------------------- | ------------------------------------------------------------------------------- | ---------- |
| `pnpm check:gates`                | 门禁自检：脚本、CI、husky、ESLint、架构测试、规则目录是否齐全                   | 缺任一项   |
| `pnpm check:hygiene`              | 仓库卫生：env 文件、变量白名单、私钥、二进制、体积、包管理器混用、疑似密钥      | 命中任一项 |
| `pnpm check:security`             | 安全：凭证存储（含 `userInfo.token` 等深层字段）、XSS sink、外链/消息、公开 env | 命中任一项 |
| `pnpm check:architecture`         | 架构测试：feature 隔离、shared 依赖、文件行数、hook 重复、UI 契约               | 命中任一项 |
| `pnpm check:changed`              | pre-push 增量检查：只跑本次变更影响到的 lint/架构测试/安全扫描                  | 命中任一项 |
| `pnpm env:init <dev\|test\|prod>` | 从 `config/env/.env.<env>.example` 生成本地 env                                 | 模板缺失   |

`quality:check` 已串联 `check:gates`、`check:config`、`check:hygiene`、`check:security` 与 `check:architecture`。
本地提交前由 pre-commit 运行 `check-staged.mjs --staged`（卫生 + 安全 + 后续 UI 分片）；commit-msg
先跑 commitlint，再按 staged 文件要求 `Security-Review` / `UI-Catalog` / `Dependency` 证据；pre-push
默认只跑 `check:changed.mjs` 的增量影响检查，不跑全量架构测试；`quality:check` 在交付 / 合并前手动跑一次，
CI 可选地再跑一遍同一命令作为第二道防线。

卫生阈值与白名单集中在 `config/policy/repo-hygiene.json`，按实际素材规模调整；
`config/env/.env.example` 是公开配置契约，新增变量先改契约再改本地文件。

配置布局由 `check:config`（`scripts/check-config-layout.mjs`）守护：根目录白名单、必需配置存在、
所有工具调用点带 `--config`。新增配置时先读 `config/README.md`，不要直接放根目录。

## 测试覆盖率

覆盖率只卡**共享层**，不卡页面、路由壳与编排代码：那些位置卡比例只会逼出为了凑数的假测试，
而共享层是「一次写好、所有派生项目复用」的部分，约束收益最高。

| 变体    | 统计范围                                                              | 基线（statements / branches / functions / lines） |
| ------- | --------------------------------------------------------------------- | ------------------------------------------------- |
| SPA/SSR | `src/shared/**/*.{ts,tsx}`                                            | 72 / 57 / 66 / 72（SSR 为 65 / 52 / 58 / 65）     |
| RN      | `src/api/**`、`src/domain/**`、`src/theme/**`、`src/components/ui/**` | 77 / 52 / 75 / 77                                 |

- 阈值取「实测值下浮 2 个点」：现状必过，新增共享代码不补测试就会先掉红；提高覆盖率后再同步抬高阈值。
- 执行入口是 `pnpm test:coverage`，已接进 `quality:check` 与 CI 的 Test 步骤；pre-push 的增量检查不带覆盖率，
  避免每次推送都多跑一遍全量统计。
- 覆盖率只证明「这行被执行过」，不证明断言有效；它不能替代 `check:architecture` 的静态边界检查。

## 无障碍测试

无障碍分三层，各管一段，缺一层就有盲区：

| 层                 | 载体                                  | 管什么                                                   | 失败条件                |
| ------------------ | ------------------------------------- | -------------------------------------------------------- | ----------------------- |
| 编辑器             | `eslint-plugin-jsx-a11y`              | 角色、标签、alt 等静态写法                               | lint 报错               |
| 提交期             | `pnpm check:a11y`（`check-a11y.mjs`） | 图标按钮可访问名、`onClick` 挂在非交互元素、`img` 缺 alt | 扫描命中                |
| 真实浏览器（可选） | `pnpm test:a11y`（Playwright + axe）  | 布局相关的对比度、可访问名、ARIA 结构                    | serious / critical 违规 |

真实浏览器层的约定：

- 只拦 `serious` / `critical`；`moderate` / `minor` 写进测试标注但不阻塞，避免样式迭代期长期红灯。
- 共享原语由夹具 `src/test/a11y/harness.tsx`（入口 `e2e/a11y/fixture.html`）统一渲染；**新增 `src/shared/ui/*.tsx`
  必须同步进夹具**，否则 `src/test/a11y/harness-coverage.test.ts` 失败。夹具不得被应用代码 import。
- 夹具不参与生产构建：Vite 只把 `index.html` 作为入口，`e2e/a11y/fixture.html` 不会被 `build` 收录。
- 该层默认**不进** `quality:check`、pre-commit、pre-push，也不进模板 CI：它需要下载 Chromium，而模板里的
  收益主要来自共享原语。派生项目有合规或无障碍要求时，用 `pnpm browsers:install && pnpm test:a11y` 手动开启，
  再自行接进流水线；没有 Web UI 的项目可以整组移除并在 ADR 说明。
- 发现对比度问题先改 token（`src/shared/theme/tokens.css`）而不是在组件里写死色值；小字号语义色用
  `--color-*-strong`，tinted 背景上的正文才有 AA 余量。

## 许可证与第三方声明

`pnpm check:licenses` 只读生产依赖（`pnpm licenses list --prod`）：devDependency 不进产物，不参与判定。

- 策略在 `config/policy/license-policy.json`：`allow` 放行；`review` 必须逐条登记到 `reviewed`（负责人 + 理由 + 期限）；
  `deny` 与**未知许可**直接失败，不允许「没有 license 字段」被当成放行。
- `THIRD_PARTY_NOTICES.md` 由 `pnpm licenses:notice` 生成，禁止手改；`check:licenses` 会校验它与当前依赖树
  是否一致，过期即失败。
- 构建把同一份声明复制进发布目录（SPA `dist/`、SSR `.next/standalone/`），随站点分发；仓库根那份供法务核对。
- 许可证失败时只有两条路：接受就在 `reviewed` 登记，不接受就换包。**不要**把包挪进 devDependency 绕过——
  某个构建迟早会把 dev 依赖提升为运行时依赖。
- `OFL-1.1`、`CC-BY-4.0` 这类要求署名的许可已放行，但声明必须真的随产物发布。
- 生成物必须跨平台确定：读包内文件用列目录 + 大小写不敏感匹配，不要直接 `existsSync('LICENSE')`——
  macOS 大小写不敏感会掩盖 Linux CI 上的差异，表现为「本地最新、CI 过期」。

## 视觉回归（已移出模板默认门禁）

2026-11-27 决策：**模板不再内置像素截图基线**，`test:visual`、`playwright.visual.config.ts`、基线 PNG、
`run-visual.sh` 与 CI visual job 全部移除。理由：

- 基线保护的是骨架演示页（登录页 / 工作台 / 公开首页），派生项目会整体替换这些页面，复制过去的基线必然失效；
- 改一句文案、调一个间距就会红，判断依赖人工看 diff，模板侧没有明确负责人；
- 跨环境脆弱：Linux 与 macOS 渲染不同、`fixed` 元素在全页截图里被裁、容差会吞掉小元素变化；
- 真正有价值的部分已被别的门禁覆盖：token 值有单测、对比度由 axe 管（可选）、UI 边界有架构测试。

产品项目确实需要视觉回归时，按以下要点自建，不要从模板继承基线：

- Playwright `toHaveScreenshot()` + `maxDiffPixelRatio` 0.002 起，冻结动画与光标，动态内容 route stub 或 mask；
- 基线只在固定 Linux 镜像（如 `node:24-bookworm` + 官方 Chromium）里生成与校验，基线随项目提交、由项目自己维护；
- 基线更新必须人工看 diff 并说明原因，否则等于给回归签字；
- 不放 `quality:check`、pre-commit、pre-push，只进项目自己的流水线。

## 本地浏览器安装

`test:a11y` 需要 Chromium，但它**不在** `quality:check`、pre-commit、pre-push 里，日常开发不装浏览器也能正常提交。

- CI 是权威：GitHub runner 直连官方源安装，不需要梯子，也不走镜像。
- 本地想跑一次：`pnpm browsers:install`。脚本默认把 `PLAYWRIGHT_DOWNLOAD_HOST` 指向
  `https://cdn.npmmirror.com/binaries/playwright`，无外网环境也能装；需要官方源或私有镜像时用同名环境变量覆盖。
- 只装浏览器、不提交二进制；`~/.cache/ms-playwright`（macOS 为 `~/Library/Caches/ms-playwright`）属于本机缓存。
- Linux 上脚本走 `playwright install --with-deps` 装系统依赖（本地需要 sudo，容器 / CI 里是 root）。
- 自己接 CI 时固定 runner / 容器版本：2026-11-27 实测 `ubuntu-latest` 漂移到 26.04 后，
  `playwright install --with-deps` 会拉 `packages.microsoft.com/ubuntu/26.04` 并拿到 403。

## 门禁权威在 push，而不是某个 CI 平台

派生项目的托管平台不确定（GitHub / 云效 Codeup / Gitee / 私有 GitLab），所以不要把门禁押在 GitHub Actions 上：

| 阶段          | 跑什么                                                            | 目的                                              |
| ------------- | ----------------------------------------------------------------- | ------------------------------------------------- |
| pre-commit    | `lint-staged` + `check-staged.mjs`（暂存文件静态扫描 + 架构分片） | 秒级反馈，挡住能静态判定的问题                    |
| pre-push      | `pnpm verify:push:changed`（Changed 档：只跑本次改动命中的检查）  | 默认门禁：不依赖任何托管平台                      |
| 交付 / 合并前 | `pnpm quality:check`（Full 档：整套）                             | 最终结论；CI 可选地再跑一遍同一命令作为第二道防线 |

约定：

- **命令是契约**：任何平台（GitHub Actions、云效 Flow、Gitee Go、Jenkins）只要执行 `pnpm quality:check`，门禁就是等价的。
- `verify-gates.mjs` 对 CI workflow 采取「有则校验、无则不失败」，但要求 `.husky/pre-push` 必须存在且调用门禁档位——
  没有本地 hook 的项目，等于没有门禁。
- monorepo 的 pre-commit 由根 hook 分派：`lint-staged` + 根卫生扫描之后，只对暂存区命中的包跑各自的 `check:staged`，没有该脚本的包跳过。
- hook 可以被 `git push --no-verify` 绕过，这是 Git 的固有行为；把它当「防误提交」而不是「不可绕过」，绕过时必须补跑一次。
- pre-commit 不再承担重活：不在提交时跑 build / 覆盖率，避免每次 commit 几十秒。

## 门禁三档：Changed（默认）/ Fast / Full

push 门禁分三档，pre-push 默认 Changed，只查本次改动；Full 是交付 / 合并前必须补上的一次。

| 档位            | 命令                       | 内容                                                        | 适用                |
| --------------- | -------------------------- | ----------------------------------------------------------- | ------------------- |
| Changed（默认） | `pnpm verify:push:changed` | 只跑本次变更命中的 lint / 安全 / 架构测试 / typecheck       | pre-push 默认       |
| Fast            | `pnpm verify:push`         | 去掉构建、SRI、覆盖率、许可证，保留静态扫描 / 单测 / format | 本地迭代想快一点    |
| Full            | `pnpm quality:check`       | 全套：静态扫描 + 单测覆盖率 + 构建 + SRI + 许可证           | 交付 / 合并前必须过 |

monorepo 的 Full 是 `pnpm check`：根做 workspace / 配置 / 卫生 / 格式校验，再委派各应用跑 `quality:check`，最后 `pnpm build`。

降档与升档规则（AI 与人都适用）：

- **pre-push 默认只跑 Changed**；改动跨多个应用、动到构建或共享配置时，手动升到 Fast 或 Full；
- **交付、声明完成、合并之前必须手动跑一次 Full 并确认通过**；Changed / Fast 通过不能替代 Full；
- 不允许把 `quality:check` 删步骤来“降档”，只在三档之间切换。

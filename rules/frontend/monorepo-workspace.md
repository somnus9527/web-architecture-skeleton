# Monorepo Workspace Rules

## Scope

本规则用于 `product-to-dev-skill` 生成或改造包含多个应用、共享包、Web + App、多端复用、BFF + 前端共享契约，或未来可能拆分应用的项目。

已有项目的 workspace、包管理器、构建系统、发布流程和包边界优先；迁移到本规范前必须说明差异、影响范围、脚本变化、开发习惯变化和验证成本。

## Default Layout

新建 monorepo 默认使用 `apps/*` 和 `packages/*` 两个顶层域：

```text
apps/
  <app-name>/           # 应用域：SPA、SSR/BFF、App、运营工作台、移动端等可运行应用
packages/
  types/                # 共享 TypeScript 类型、DTO、契约类型、枚举/状态联合类型
  tools/                # 共享工具方法、业务方法、请求工厂、日志工厂、配置校验等
  ui/                   # 通用 UI 组件、业务 UI 组件、主题和可复用展示模式
```

允许按项目需要增加 `docs/`、`scripts/`、`configs/`、`packages/eslint-config`、`packages/tsconfig`、`packages/test-utils` 等目录，但不要为了显得完整创建空包。

除 `packages/types` 外，共享包默认预留 runtime 语义：

```text
packages/<package-name>/src/
  client/               # browser / Client Component / App client 可用内容
  server/               # SSR / BFF / Node-only 内容；无 SSR/server 需求时可以不建空目录
  shared/               # client/server 都安全的纯类型、常量、纯函数和无副作用能力
```

即使当前 `apps/*` 没有 SSR 应用，也建议至少保留 `client` 与 `shared` 的语义边界；后续接入 SSR/BFF 时再补 `server` 入口和 exports，不需要重排整个共享包。`packages/types` 不需要这套分层。若某 package 天然两端通用且不会出现两端差异化实现，或明确只支持单端,可直接用 `src/`，但必须在 package 说明和 exports 中标明 runtime 归属。

## Workspace Baseline

- 新建 monorepo 默认使用 pnpm workspace。
- `pnpm-workspace.yaml` 至少包含 `apps/*` 与 `packages/*`。
- 使用 pnpm `catalog` 统一核心依赖版本；React、React DOM、Next.js、Vite、TypeScript、antd、i18n、testing、lint、format、OpenAPI/mock 相关依赖不应在各 app 中随意漂移。
- 单 app 且没有共享包需求时，可以保持单包项目；一旦需要 Web SPA + SSR、Web + App、多后台、多品牌、多租户壳层、共享 DTO/UI/tools，优先采用 monorepo。
- 根目录只放 workspace、工具链、统一脚本和跨包配置；业务代码必须落在 `apps/*` 或 `packages/*`。
- 根 `package.json` 默认 `private: true`，暴露 `dev`、`build`、`check`、`lint`、`typecheck`、`format` 等聚合脚本；应用级命令保留在对应 `apps/<app-name>`。

## Orchestration Contract

- 根只做委派：`dev` / `build` / `typecheck` / `lint` / `test` / `format:check` / `env:init` / `check` 一律用
  `pnpm -r --if-present run <script>` 调用子项目自己的脚本。
- 根 `check` 只包含仓库级校验（包边界、根配置布局、仓库卫生）加一次
  `pnpm -r [--parallel] --if-present run quality:check` 委派（`--parallel` 只改并发方式，不改变委派关系）；不得在根重复列举应用门禁、不得在根生成应用 env、不得在根
  写应用专属的 CI 步骤。
- 每个 `apps/*` 必须提供自包含的 `quality:check`，只调用自己的脚本，不引用仅根才有的脚本；新增或删除门禁
  只改应用，根不动。
- 新增应用、更换应用类型只改 `apps/*` 与 `apps/*/package.json`；根 scripts、根配置与 CI 不需要跟着改。
- 本地 env 由各应用自己的 `env:init` 负责，根 `env:init` 只是 `pnpm -r --if-present run env:init`。
- CI 只有一条流水线：`pnpm install` 后跑 `pnpm check`；应用的构建与环境准备由应用的 `quality:check` 承担。

## Single App Versus Workspace Sharing

- 单应用项目默认使用应用内 `src/shared` 作为共享域，可以包含当前应用自用的 `types`、`dto`、`tools`、`components`、`hooks`、`store` 和配置。
- 升级为 monorepo 后，每个 `apps/*/src/shared` 仍然存在，但只表示当前应用内共享能力。
- 跨应用复用能力必须升级到 `packages/*`：跨 app 类型/DTO 进入 `packages/types`，跨 app 工具/请求工厂/日志工厂进入 `packages/tools`，跨 app UI/业务 UI 进入 `packages/ui`。
- 不要为了“看起来通用”把单 app 能力提前上移；上移前必须有实际复用对象、稳定 API、消费者清单和回归验证范围。
- 也不要让跨 app 能力长期留在某个应用的 `src/shared` 中；这会把应用私有目录变成隐式平台包，后续迁移成本更高。

## 组合形态由项目决定

骨架只固定包边界、catalog 与委派编排，不固定多个应用如何组成一个入口。下列形态都合法，选哪个属于派生项目的决策，不需要改骨架：

| 形态         | 目录                                                | 切换体验             | 发布               | 判据                     |
| ------------ | --------------------------------------------------- | -------------------- | ------------------ | ------------------------ |
| 编译期单入口 | `apps/portal` + 项目自加的模块域（如 `features/*`） | 客户端路由，页内切换 | 单产物             | 默认；模块由同一团队维护 |
| 多应用多入口 | `apps/*` 各自独立                                   | 跨应用整页跳转       | 各自独立发布       | 应用之间不需要页内连续   |
| 运行期组合   | 各模块作为 remote                                   | 页内切换             | 宿主 + remote 矩阵 | 独立发布是硬需求         |

- 新增域（如 `features/*`）只改派生项目自己的 `pnpm-workspace.yaml`、新增包、在宿主的模块注册表里登记；根的 `dev` / `build` / `check` / `env:init` 靠 `pnpm -r --if-present` 自动覆盖，不需要改骨架。
- 骨架不预置任何组合形态：不建 `features/` 域、不提供模块数量或模块名参数、不内置宿主夹具。组合形态会随产品演进变化，写进骨架意味着每次变化都要改骨架、打 tag、重建派生项目。
- 现在唯一需要定下的是模块入口契约：模块包只通过 `exports` 暴露路由表与元信息（`routes` / `meta`），不暴露内部组件、service、store，宿主只从包名导入。这条契约对编译期组合、多应用分发和运行期组合同样成立，是将来切换形态时唯一不需要重做的部分。
- 骨架自带的 `scripts/check-workspace.mjs` 只校验 `apps/*` 与 `packages/*`；项目自行新增的域默认不校验、也不报错。需要约束就由项目自己补检查，不要为此改骨架。

## Package Responsibilities

### `apps/*`

- 每个 app 是独立可运行、可构建、可部署的应用。
- SPA app 继续遵守 SPA lane 的 `src/app`、`src/features`、`src/shared`、`src/types/dto` 等本地边界。
- SSR/BFF app 继续遵守 SSR lane 的 `src/app`、`src/bff`、`src/features`、`src/shared`、`mock` 边界；BFF-only 代码不得上移到浏览器可消费包。
- App lane 项目在 App references 完成前只记录 monorepo 落点和共享契约需求，不默认创建 React Native / Expo 包。
- app 私有 DTO、UI、工具、mock 和配置不要提前上移到 `packages/*`；只有跨 app 复用或明确会被复用的能力才进入共享包。

### `packages/types`

- 放跨 `apps/*` 共享的 TypeScript 类型声明、DTO、view model、API envelope、endpoint id、错误码、状态联合类型和枚举语义。
- 不放运行时代码、请求实现、React 组件、Node-only helper、环境变量读取或副作用逻辑。
- 字段、枚举值、状态、单位、格式和可选条件必须与 OpenAPI、API 文档、mock examples、SQL 语义一致。
- TypeScript interface 使用 `I` 前缀；type alias 使用语义化 PascalCase，不强制 `T` 前缀；状态联合类型使用 `OrderStatus` 这类业务名。
- 只导出稳定契约；app 内部临时 UI state、表单 draft、组件私有 props 默认留在 app 或 feature 内。
- `packages/types` 不需要 `src/client`、`src/server`、`src/shared` 分层；使用清晰的类型/契约目录即可。

### `packages/tools`

- 放跨 app 复用的纯工具、业务工具、格式化、校验、请求工厂、日志工厂、配置解析、错误规范化和平台无关 helper。
- 浏览器、SSR server、Node 脚本、React Native 可用性必须显式分层；不能把 Node-only API 暴露给浏览器或 App 客户端。
- 请求工厂只提供通用能力，具体 base URL、鉴权上下文、BFF gateway、Prism 地址和业务 endpoint 仍由 app 或 BFF 注入。
- 日志工厂必须支持 request id、client/server 环境、脱敏和本地/生产输出差异；SSR/BFF 可在 `packages/tools/logger` 复用，但 server-only 传输实现不能被 Client Component 引入。
- 共享业务方法必须足够稳定，并标明适用业务域；不要把单 app 的 service 编排直接抽到 tools。

### `packages/ui`

- 放跨 app 复用的 UI primitives、布局片段、业务 UI 组件、主题 token、图标封装和可访问性模式。
- Web UI、SSR-safe UI、React Native UI 不能混在同一个无边界入口；需要时使用子入口或独立包，例如 `packages/ui/web`、`packages/ui/native`。
- 业务 UI 可以依赖 `packages/types` 的稳定 view model，但不得直接调用 API client、BFF gateway、Prism、数据库或读取 app env。
- 组件 copy 默认通过 app 的 i18n 注入，`packages/ui` 不硬编码业务展示文案；通用 aria label 或默认文案需要可覆盖。
- antd-first Web 组件必须声明 `ConfigProvider`/`AntdRegistry` 依赖和 SSR 兼容性；不在共享 UI 中创建隐式全局 provider。

### Additional Shared Packages

- 额外共享包必须先说明职责为何不能放入 `types`、`tools` 或 `ui`，例如 `packages/contracts`、`packages/config`、`packages/test-utils`、`packages/eslint-config`。
- 新增额外共享包必须有明确理由。例如 `packages/config` 只有在 config 能力占比过大、继续放在 `packages/tools` 会削弱 tools 语义，并且配置规模已经值得单独维护时才应独立。
- 新增共享包同样遵守本规范的 runtime 语义；除前文明确允许直接使用 `src/` 的天然通用包或单端专用包外，应使用 `src/client`、`src/server`、`src/shared` 分层，不得创建一个无边界的 `src/index.ts` 聚合所有 client/server 内容。
- 共享包入口应通过 package `exports` 明确暴露，例如 `./client/*`、`./server/*`、`./shared/*`。server 入口不得被浏览器 app 或 Client Component 引入。
- 如果当前没有 SSR/server 消费者，可以只暴露 client/shared 入口；但 package 设计应避免未来添加 server 入口时破坏既有 import。

## Dependency Boundaries

- `apps/*` 可以依赖 `packages/types`、`packages/tools`、`packages/ui`。
- `packages/ui` 可以依赖 `packages/types`，谨慎依赖 `packages/tools` 中浏览器安全的子入口。
- `packages/tools` 可以依赖 `packages/types`，不得依赖 `packages/ui` 或任一 app。
- `packages/types` 不依赖其他 workspace 包。
- `packages/*/src/client` 可以依赖同包 `src/shared`，不得依赖同包 `src/server`。
- `packages/*/src/server` 可以依赖同包 `src/shared`，不得把 Node-only 能力重新导出到 client 入口。
- `packages/*/src/shared` 不依赖 client-only、server-only、React DOM、Next server APIs、Node APIs、环境变量或浏览器全局对象。
- 共享包不得反向依赖 `apps/*`；不得通过相对路径跨包导入源码。
- 跨包 import 使用包名和 `exports` 子路径，不使用 `../packages/...`。
- peer dependency 用于 React、React DOM、antd 等宿主应用应统一持有的运行时依赖；共享包自身只声明必要 direct dependency。
- 跨包 API 先通过 package `exports` 暴露稳定入口，避免从 `src/internal` 深导入。

## Contracts, Mock, And DTO Ownership

- 单 app 私有契约可以留在 app 内，例如 `apps/<app-name>/<mock-dir>/openapi.yaml`（SPA 为 `mocks/`，SSR 为 `mock/`）与 app-local DTO。
- 多 app 共享契约应把稳定 DTO、endpoint id、envelope、错误码放入 `packages/types`，OpenAPI 仍需要有明确 source of truth。
- Prism/OpenAPI mock runtime 归各 app 所有；每个 app 通过自身根目录下的 mock 目录（`openapi.yaml`、`components/`、`examples/`）和 Prism 脚本控制 mock，不创建独立 `apps/mock-server`。
- 不允许页面、组件或共享 UI 直接读取 OpenAPI example 作为运行时数据；必须通过 service、BFF 或 app request wrapper。
- DTO 变更必须同步检查 OpenAPI schema、API 文档、mock example、SQL 字段语义和所有引用 app。

## TypeScript And Build

- 根目录提供统一 `config/typescript/tsconfig.base.json`，app/package 通过 `extends` 继承；
  共享 ESLint 配置仍由根 `eslint.config.mjs` 导出，应用内配置通过相对路径 import。
- 跨包 path alias、package `exports`、TypeScript、lint、test、build 工具必须一致；不能只让编辑器能解析而构建失败。
- 包内源码默认输出到 `dist` 或由目标构建器直接消费；发布型共享包应声明 `main`、`module`、`types` 和 `exports`。
- 当前骨架采用「目标构建器直接消费」：`exports` 指向 `src`，共享包不对外发布。要改成发布（dist）时再补
  `main` / `types` / `files` 与构建脚本，不要只改一半。
- 若使用 TypeScript project references、Nx、changesets 或独立发布流程，需要在 handoff 中说明原因、命令和缓存/发布边界；不要默认引入重型编排工具。
- 应优先用 workspace 级 `check` 聚合 lint、typecheck、format、contract check；再按影响范围运行 app/package 窄验证。

## Quality Tooling Inheritance

> 根配置继承模式(根目录提供 ESLint/Prettier/Commitlint/EditorConfig/TS base/lint-staged/Husky/聚合脚本，`apps/*` 与 `packages/*` 继承并只覆盖差异)的权威定义见 [`./quality-tooling.md`](./quality-tooling.md)，本文不重复。

- lint/import boundary 应覆盖本文 Dependency Boundaries：跨包依赖、`src/client` 不依赖 `src/server`、`src/shared` 不依赖 runtime-only API、`apps/*` 不被 `packages/*` 反向依赖。

## Task Orchestration

- pnpm workspace、`pnpm --filter`、workspace scripts 和 catalog 是默认基线。
- Turbo/Turborepo 不作为默认依赖；满足以下信号两个及以上才引入：app/package 数量多且 `check/build/test` 明显重复耗时、CI 需要 task graph/缓存/affected build、多 app 共享 packages 需自动计算影响面、团队有远程缓存或稳定 CI 维护缓存策略。只有一个信号或"未来可能变复杂"时先不引入。
- 如果引入 Turbo，必须声明 `turbo.json` pipeline、缓存输入输出、环境变量传递、mock/contract check 是否缓存、CI 命令和禁用缓存的排障方式。

## Optional E-Commerce Platform Recommendations

> 仅当项目明确存在多渠道、多角色、多端应用时作为**推荐项**(不强制)：app 可按真实运行边界拆分(`apps/workbench`、`apps/ops-console`、`apps/mobile`)，核心领域边界、跨端 DTO/endpoint id/错误码/状态语义进 `packages/types`，`packages/ui` 按使用面拆子入口，SSR/BFF 的 server-only 预取/SEO/缓存/BFF gateway 不泄漏到 client/shared，核心状态机在 API 文档/DTO/mock/SQL/UI 文案间保持一致。mock 仍由各应用根目录的 mock 目录（`openapi.yaml`）和 Prism 控制，不建独立 mock-server app。
> 若采用，必须标记采用项；未采用时不得作为缺口强制阻塞交付。

## Delivery Gates

- 新建 monorepo 必须交付 `pnpm-workspace.yaml`、根 `package.json`、catalog 版本策略、apps/packages 职责说明和验证命令。
- 每个共享包必须说明 owner、消费者、允许依赖、禁止依赖、入口 exports 和验证方式。
- 每个 app 必须说明它选择 SPA、SSR 或 App lane 的原因，以及依赖哪些 workspace packages。
- 除 `packages/types` 外，采用 runtime 分层的共享包必须说明 `src/client`、`src/server`、`src/shared` 的可用入口；没有 server 入口时也要说明未来 SSR 接入方式。直接使用 `src/` 的天然通用包或单端专用包，必须说明不拆分原因、runtime 归属和 exports 约束。
- 每个 monorepo 必须说明质量工具链继承关系：根配置、app/package 扩展点、聚合 check、单 app/package 验证命令。
- 若加入 Turbo，必须说明至少命中了两个建议引入信号；若不加入，也要说明当前使用 pnpm workspace/filter 足够的原因。
- 每次把 app-local 代码上移到 `packages/*` 前，必须说明复用证据、兼容风险、受影响 app 和回归验证范围。
- 交付说明必须包含 workspace 命令地图，例如 root check、单 app dev/mock/build、单 package typecheck。
- 已有 monorepo 若不符合本规范，应标记为 `compatible-exception` 或提出迁移计划，不得静默重排目录。

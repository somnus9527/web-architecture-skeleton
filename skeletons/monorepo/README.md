# Monorepo 骨架

pnpm workspace 组织骨架：只提供目录布局、catalog、根工具链与包边界校验，不含业务实现。

monorepo 是**多应用组织方式**，不是项目类型。`apps/*` 下的每个应用各自按类型取骨架
（`skeletons/spa`、`skeletons/ssr`、`skeletons/rn`）与对应规范；`packages/*` 只放真正跨应用复用的
代码，默认不预建空包。

## 布局

```text
apps/
  example-app/        可运行夹具：验证 workspace 边界，初始化时删除
packages/
  types/              纯类型与契约（空包，只有 exports 与 tsconfig）
  tools/              运行时工具（空包，按需补 src/shared、src/client）
  ui/                 跨应用 UI（空包，按需补 src/client 组件）
scripts/
  check-workspace.mjs 包边界、catalog、配置继承与聚合脚本校验
```

## 配置继承

工具链配置只在 workspace 根维护，应用内不保留副本：

| 配置                                            | 位置 | 应用侧                                                  |
| ----------------------------------------------- | ---- | ------------------------------------------------------- |
| `config/typescript/tsconfig.base.json`          | 根   | `extends: '../../config/typescript/tsconfig.base.json'` |
| `.prettierrc.json` / `.prettierignore`          | 根   | 不保留，Prettier 自动向上查找                           |
| `.editorconfig`                                 | 根   | 不保留                                                  |
| `config/lint/commitlint.config.cjs` / `.husky/` | 根   | 不保留                                                  |
| `eslint.config.mjs`                             | 根   | 应用 `import` 后只追加自己的插件规则                    |
| `pnpm-lock.yaml` / `pnpm-workspace.yaml`        | 根   | 应用不保留                                              |

`check:workspace` 会校验应用里没有根级配置副本、`tsconfig.json` 指向根基线、且 ESLint 配置确实
`import` 了根 `eslint.config.mjs`。

## 命令

```bash
pnpm install
pnpm dev              # 并行启动所有应用
pnpm build            # 委派：pnpm -r --if-present build
pnpm check            # Full 档：workspace 级校验（含根格式）+ pnpm -r --parallel quality:check（日志交错）
pnpm verify:push:changed  # Changed 档（pre-push 默认）：结构校验 + 只查改动命中的包
pnpm check:workspace  # 只跑边界与继承校验
pnpm env:init         # 委派各应用生成自己的本地 env
pnpm --filter @repo/tools typecheck   # 单包窄验证
```

根只做委派，不列举应用门禁：新增应用、换应用类型、加减门禁都只改应用自己的 `quality:check`。
应用侧脚本必须自包含，不得引用根才有的脚本。

## 边界

| 来源             | 允许依赖                                 | 禁止                                |
| ---------------- | ---------------------------------------- | ----------------------------------- |
| `apps/*`         | `@repo/types`、`@repo/tools`、`@repo/ui` | 相对路径跨包导入                    |
| `packages/ui`    | `@repo/types`                            | 依赖 app、调用 API、读 env          |
| `packages/tools` | `@repo/types`                            | 依赖 `@repo/ui` 或任何 app          |
| `packages/types` | 无 workspace 依赖                        | 运行时代码、React、Node-only helper |

## 不预置组合形态

单入口、多应用、运行期组合（Module Federation）都是派生项目的决策，骨架不预置：

- 不建 `features/` 域，不提供模块数量或模块名参数，不内置宿主夹具。
- 新增域只改派生项目自己的 `pnpm-workspace.yaml` 与包；根 `dev` / `build` / `check` / `env:init`
  靠 `pnpm -r --if-present` 自动覆盖，不需要改骨架。
- 模块入口契约（`exports` 只暴露 `routes` / `meta`）写在规则里，不落在脚手架上。

理由是组合形态随产品演进变化：预置进骨架会让每次变化都要求改骨架、打 tag、重建派生项目，而规则可以
随 `sync-architecture-rules` 下发给已有项目。

## 应用独立部署

每个应用自己出包、自己部署，根不参与发布编排：

```bash
pnpm install                       # 依赖只在 workspace 根装一次
cd apps/web
pnpm build:release                 # 生成不可变制品（含 release.json 里的 entry-link 口径）
bash scripts/deploy.sh             # 按应用自己的 release.json 发布
```

`apps/*/config/deploy/release.json` 是各应用发布配置的唯一事实源（projectId、entryName、entryLink、
appRoot 互不影响），`build:release` 与 `deploy.sh` 都只读应用自己的这份配置。新增应用不需要改根：
根 `build` / `check` / `env:init` 都是 `pnpm -r --if-present` 委派。

## 新建真实 monorepo

在骨架仓库里运行组合初始化，不要手工复制：

```bash
node tools/scaffold.mjs --type monorepo --name acme --target ../acme --apps spa:web,ssr:site
```

它会复制本骨架、逐个把变体骨架装进 `apps/<name>`、剥离应用内的根级配置、按 catalog 改写依赖，
最后可选跑一次 `pnpm install`。

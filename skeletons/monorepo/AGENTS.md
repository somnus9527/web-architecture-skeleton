# Monorepo AGENTS

## Always-on

- 门禁默认 Changed：`pnpm verify:push:changed`（根结构校验 + 只对改动命中的应用 / 模块跑检查）。**交付、声明完成与合并之前必须手动跑一次 Full `pnpm check` 并确认通过**；`pnpm verify:push`（Fast）只用于本地迭代。
- pre-commit = `lint-staged` + 根卫生扫描 + 暂存区命中包的 `check:staged`；只扫暂存文件，保持秒级。
- 根只做委派：`check` / `env:init` / `dev` / `build` 一律 `pnpm -r --if-present` 调应用自己的脚本，根不列举应用门禁、不生成应用 env、不写应用的 CI 步骤。应用脚本必须自包含，不得引用根才有的脚本。
- 本仓库是 pnpm workspace 组织骨架，不是业务应用本身。
- monorepo 只是多应用的组织方式：`apps/*` 下每个应用各自按类型遵守对应骨架的规范，workspace 层不覆盖应用变体规则。
- `packages/*` 只放真正跨应用复用的代码；没有第二个使用方前不要拆包。
- 组合形态（单入口 / 多应用 / 运行期组合）由派生项目决定，骨架不预置 `features/` 域、模块参数或宿主夹具；
  新增域只改项目自己的 `pnpm-workspace.yaml`，不改骨架。
- 工具链配置（`.editorconfig`、`.prettierrc.json`、`.husky/`、`config/lint/commitlint.config.cjs`、
  `config/typescript/tsconfig.base.json`、`pnpm-lock.yaml`）只在仓库根维护，应用内不得保留副本。
- 跨包导入必须使用包名与 exports 子路径，禁止相对路径跨包。
- 核心依赖版本统一放 `pnpm-workspace.yaml` 的 `catalog`，应用内用 `catalog:` 引用。
- 构建、发布和验证统一使用 pnpm，不得引入 `package-lock.json`。
- `monorepo-app` 是待替换占位名。

## Routing

- 新增应用前，先确认应用类型（spa / ssr / rn），从骨架仓库取对应骨架，不要手工拼装。
- 修改 workspace 布局、catalog 或包边界前，读取 `docs/rules/frontend/monorepo-workspace.md`。
- 修改应用内配置前，先确认该项是否属于必须上提到根的配置（见 README「配置继承」）。
- 用户要求同步上游规范时，使用已安装的 `sync-architecture-rules` 技能；workspace 层同步只更新 `docs/rules/`，不会改动应用代码。

## Rule references

- 规范来源：`.agents/architecture-source.json`
- Workspace 规则：`docs/rules/frontend/monorepo-workspace.md`
- 共享规则：`docs/rules/shared/`
- 包边界校验：`scripts/check-workspace.mjs`

# monorepo

- 生成目录：`<target>`，根包名 `<id>`，应用包名 `<id>-<app>`。
- 子应用格式：`类型:名称`，类型限 `spa` / `ssr` / `rn`，名称 kebab-case 且唯一。
- 共享包固定 `packages/types`、`packages/tools`、`packages/ui`，初始化不增删。
- 应用一律按纯前端初始化；后端绑定在应用内单独完成。
- 检查入口：`pnpm check`。根只做委派：`workspace 校验 + config 布局 + 仓库卫生 + pnpm -r [--parallel] --if-present run quality:check`，
  应用门禁由各应用自己的 `quality:check` 承担，根不列举。
- 本地 env：`pnpm env:init`（委派各应用的 `env:init`）；根不生成、也不知道各应用有哪些环境。
- 生成的 `.agents/architecture-source.json` 记录仓库、tag、commit。

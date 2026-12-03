# SPA

- 生成目录：`<target>`，包名默认 `<name>-web`（可由 `--package-name` 覆盖）。
- 初始化参数：`--no-backend`；后端绑定不在本技能内。
- 部署 base path 默认根路径 `/`；需要挂子路径时传 `--base-path /<entry-name>/`（脚手架已透传）。
- 路由 history 模式，`VITE_APP_BASE_PATH`、Router basename、Nginx location 三处一致。
- 生成的 `.agents/architecture-source.json` 记录仓库、tag、commit。
- 初始化时按 `config/env/*.example` 生成 `config/env/.env.dev|test|prod`（不入库），并把生成物
  暂存进 git 索引；检查结束后项目处于「已暂存、未提交」状态。
- 检查入口：`pnpm quality:check`（包含架构测试、安全、复用、UI 边界与构建）。

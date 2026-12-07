# Project AGENTS

## Always-on

- 门禁默认 Changed：`pnpm verify:push:changed`（只跑本次改动命中的 lint / 安全 / 架构测试 / typecheck）。**交付、声明完成与合并之前必须手动跑一次 Full `pnpm quality:check` 并确认通过**；`pnpm verify:push`（Fast）只用于本地迭代。
- pre-commit = `lint-staged` + `check-staged.mjs --staged`（卫生 / 安全 / 架构分片等，只扫暂存文件，保持秒级）。
- 本仓库是可复制的 React SPA 项目骨架，不是正式业务应用。
- 本仓库承载前端与共享规则；Java 后端规则不随前端骨架分发。
- 新应用复制后，必须先完成项目变量绑定和 SPA 初始化清单。
- 不得套用 Next.js、RSC、Server Action 或 BFF 规则。
- 路由使用 history 模式，`VITE_APP_BASE_PATH`、Router basename 和 Nginx location 必须一致。
- HTTP 调用统一经过 feature service 和 `src/shared/tools/api-client.ts`。
- 会话凭证只由同源 HttpOnly cookie 承载；前端不得读取或持久化 token；跨域网关必须经 Nginx `/api/` 反代。
- interface 使用 `I` 前缀；type alias 使用语义化 PascalCase；状态联合类型使用业务名。
- 所有用户可见文案进入 `src/locale/**`；错误处理必须记录稳定事件名。
- 构建、发布和验证统一使用 pnpm，不得引入 `package-lock.json`。
- `spa-app`、`spa-app-web` 和 `SPA Application` 都是待替换占位值。

## Routing

- 用户要求检查或同步上游架构规范时，使用已安装的 `sync-architecture-rules` 技能，不得直接合并骨架分支。
- 修改应用结构、路由、Provider 或 feature 分层前，读取 `.agents/spa-project.md`。
- 修改环境变量、base path、构建或 Nginx 前，读取 `docs/deployment/online-release.md`。
- 修改 release ID、`version.json` 或自动刷新前，读取 `docs/rules/frontend/frontend-release-refresh.md`。
- 修改 OpenAPI、Prism、API client 或 feature service 前，读取 `docs/rules/frontend/api-contracts.md`。
- 修改前后端协作文档、模块契约或交付流程前，读取 `docs/rules/shared/intake-and-delivery.md`、
  `docs/rules/shared/module-documentation.md` 和 `docs/rules/shared/team-collaboration.md`。
- 新增测试、架构边界或 CI 前，读取 `.agents/verification.md`。

## Rule references

- 项目差异：`.agents/spa-project.md`
- 规范来源：`.agents/architecture-source.json`
- 验证入口：`.agents/verification.md`
- SPA 基线：`docs/rules/frontend/spa-project-baseline.md`
- 初始化清单：`docs/initialization/spa-project-initialization.md`
- 发布说明：`docs/deployment/online-release.md`
- SPA 验证：`docs/rules/frontend/spa-verification.md`
- 共享规则：`docs/rules/shared/`

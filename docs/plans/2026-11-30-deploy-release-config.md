# 发布配置化与固定槽位改造

## 背景

2026-11-30 核对派生的 SPA 项目时发现四个问题：

1. `nginx.example.conf` 的 `root /var/www` 与 `deploy.sh` 的 `releases/current` 布局不一致，
   按文档部署会 404；2026-11-25 审计的 P2-04 已记录该问题但未修复。
2. `build.sh` 只断言 `index.html`/`version.json`，不校验 `public/` 与 `assets/` 是否全量进产物。
3. 云效主机部署阶段读不到流水线变量，SSR 的运行时 env 没有通路。
4. release 目录里混有 `build-meta.json`、`SHA256SUMS`、`THIRD_PARTY_NOTICES.md` 等不应公网访问的文件。

## 决策

- **固定槽位 + 两级软链**：`webRoot/entryName`（固定）→ `appRoot/current`（每次发布切换）→
  `appRoot/releases/<id>`（不可变）。Nginx 配置永久静态，回滚只动 `current`。
- **`config/deploy/release.json` 为唯一事实源**：`projectId / entryName / releaseModel / webRoot /
  appRoot / basePath / apiUpstream / appUpstream / bffPrefix / publicHost` 由 init 生成，build 与 deploy 共用。
- **三道防串**：`.app-identity` 身份文件、入口软链归属校验（只允许指向自己的 `appRoot`，不是软链或指向别处直接失败）、
  制品 `build-meta.json` 的 `projectId/entryName` 比对。
- **nginx 模板参数化**：`<entry-name>`、`<web-root>`、`<api-upstream>`、`<app-upstream>`、`<bff-prefix>`，
  由 `scripts/render-nginx.mjs` 渲染到 `dist/.deploy/nginx/<entryName>.conf`（dot 目录，不被入口软链公网暴露）。
  线上配置一次性放置并 include，不随 release 变化。
- **运行时 env 桥**：`config/deploy/runtime-env.keys` 声明 `config|secret` 与必需性；`build.sh` 写
  `dist/.runtime-env`（0600），`deploy.sh` 注入后移到 `appRoot/shared/env/<release-id>.env` 并导出
  `PM2_ENV_ALLOWLIST`，避免 PM2 白名单二次过滤。
- **回滚目标以 `shared/releases.log` 为准**：只回退到 current 之前的一版；current 是最早版本时要求
  `--to`，避免“历史制品重放后 previous 反转”导致往前滚。
- **构建种类默认写到 `output/`**：避免制品落在根目录触发配置布局门禁；`output/` 加入生成物忽略列表。
- **部署脚本随制品走**：`build.sh` 把 `deploy.sh` 与 `release.json` 复制到 `dist/.deploy/`；云效只下发制品时
  可直接执行 `bash .deploy/deploy.sh release --release-config .deploy/release.json --artifact package.tgz`。

## 变更文件

- `tools/project/scripts/deploy.sh`、`build.sh`、`check-config-layout.mjs`
- `tools/project/scripts/render-nginx.mjs`、`collect-runtime-env.mjs`（新增）
- `tools/init/spa.mjs`、`tools/init/ssr.mjs`
- `skeletons/{spa,ssr}/config/deploy/release.json`、`runtime-env.keys`
- `skeletons/spa/src/test/architecture/deployment.test.ts`
- `skeletons/{spa,ssr}/docs/deployment/nginx.example.conf`、`online-release.md`
- `shared-assets/docs/deployment/symlink-release.md`、`rollback-quick-reference.md`、`version-endpoint-cache.md`
- `rules/frontend/frontend-security.md`、`rules/frontend/environments-and-build.md`、
  `rules/ssr/environments-and-build-variant.md`、`rules/spa/spa-verification.md`、`rules/spa/project-naming-variant.md`

## 验证

```bash
node tools/materialize.mjs && git diff --exit-code
node tools/check-doc-links.mjs
node tools/check-toolchain.mjs
node tools/check-init-smoke.mjs
```

- SPA/SSR 的 `pnpm test` 全绿（SPA 102、SSR 204），`check:gates` 61/61，`check:config`、`check:hygiene`、`check:security` 通过。
- 本地用假制品验证：首次发布、二次发布、回滚、跨项目制品拒绝、入口软链指向别处拒绝、身份文件不匹配拒绝；
  SSR 用假 `pm2` 验证 env 与 `PM2_ENV_ALLOWLIST` 注入，`.runtime-env` 发布后不在 release 目录。
- 健康检查用本地 HTTP 服务验证 `releaseId` 不匹配会触发回滚。

## 遗留

- 本地 Docker 部署冒烟已落地：`scripts/deploy-smoke.sh` + `docs/deployment/deploy-smoke.md`。
- 云效回滚演练暂缓，按“本地 Docker + 假制品”覆盖语义。

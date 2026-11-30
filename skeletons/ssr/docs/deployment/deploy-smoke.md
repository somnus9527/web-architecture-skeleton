# 本地部署冒烟（Docker Compose）

用真实 nginx + `deploy.sh` + compose 拓扑在本地跑发布链路，覆盖独立 SPA、独立 SSR 和 monorepo
多应用。它验证的是发布脚本、入口软链、nginx 配置和公网暴露面，不替代 `pnpm quality:check`。

## 运行

需要 Docker 与 Compose v2：

```bash
bash scripts/deploy-smoke.sh
PORT=18080 KEEP=1 bash scripts/deploy-smoke.sh   # 保留现场供人工检查
```

脚本会自动识别项目类型：

- 根 `config/deploy/release.json`：独立 SPA/SSR，一个应用；
- `apps/<app>/config/deploy/release.json`：monorepo，每个 app 一条。

## 拓扑

compose 由 `scripts/render-compose.mjs` 按应用集合生成，写到 `output/deploy-smoke/compose.yml`：

- `edge`：nginx，挂 `web:/var/www`、`apps:/srv`，负责入口和反代；
- `deployer`：`node:24-bookworm-slim`，挂 `web`、`apps`、`artifacts`，执行各应用的 `deploy.sh`；
- `app-<entry>`：每个 SSR 应用一个，挂 `apps:/srv`，从 `current` 启动 `node server.js`；
- 所有部署文件走 named volume，不 bind mount 宿主机目录；脚本、配置和制品用 `docker compose cp`
  复制进容器。

同一 `publicHost` 下只允许多个 SPA（不同 `basePath`）；SSR 或混合应用使用独立 host，避免
`location /` 互相覆盖。多应用 nginx 由 `render-nginx.mjs --configs` 合并生成。

## 覆盖范围

- 每个应用：入口、`version.json`/版本端点、缓存头、history fallback；
- 缺失静态资源 404（不回落 200 HTML）；
- `build-meta.json`、`SHA256SUMS`、`.deploy/`、`.env` 等非公开文件不可读；
- SSR：入口、`<bff-prefix>/version`、`<bff-prefix>/health` 和 no-store；
- 多应用：跨项目制品被拒绝，一个应用回滚不影响其他应用；
- 发布 r1 → r2 → 回滚 r1。

## 保留现场

`KEEP=1` 时不执行 `compose down -v`，退出时打印 compose 文件、项目名、`compose ps` 和
`compose exec deployer sh` 命令；查看完执行打印的 `down -v` 清理。

## 边界

- 制品是冒烟生成的假包，不替代真实 `build.sh`；真实构建仍需在项目里执行。
- SSR 用单进程 `node` 模拟，不模拟 PM2 cluster、SLB、WAF 或真实后端。
- compose 只用于本地验证，生产仍是服务器 + `deploy.sh` + 系统 nginx/PM2。
- monorepo 的 `apps/**` 业务代码不在受管范围；冒烟只覆盖发布链。

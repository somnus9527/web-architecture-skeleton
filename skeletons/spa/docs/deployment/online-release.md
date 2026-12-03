# SPA 线上发布

本文定义 Vite 静态构建、Nginx 托管和 API 代理的通用发布基线。正式应用必须替换项目占位值。

## 脚本化发布（CI/CD）

```bash
# 构建机：产出不可变 tar.gz
bash scripts/build.sh --env prod --artifact ./spa-<release>.tar.gz --release-id <release-id>

# 部署机：解包、切 current、健康检查、reload
bash scripts/deploy.sh release --artifact ./spa-<release>.tar.gz \
  --health-url http://127.0.0.1/<project-id>/version.json

# 回滚（默认回到 releases.log 里 current 的上一版）
bash scripts/deploy.sh rollback --health-url http://127.0.0.1/<project-id>/version.json

# 云效主机部署没有仓库 checkout 时，用制品里的 .deploy/ 执行
tar -xzf package.tgz -C /tmp/release
bash /tmp/release/.deploy/deploy.sh release \
  --release-config /tmp/release/.deploy/release.json \
  --artifact package.tgz
```

发布根目录、入口槽位和 web root 来自 `config/deploy/release.json`；`--app-root`/`--entry-name`
只用于临时覆盖。不需要 `rsync`。服务器不允许软链时见
[`no-symlink-release.md`](./no-symlink-release.md)。

## 服务器工具链安装

服务器只装一次工具链，之后据此发布：

```bash
bash scripts/install-toolchain.sh          # 按 .nvmrc 与 packageManager 安装并校验
bash scripts/install-toolchain.sh --check  # 只校验（发布前或排查时）
```

脚本从 `.nvmrc` 取 Node 主版本、从 `package.json` 的 `packageManager` 取 pnpm 精确版本，装完再断言
一次；版本不符直接非零退出并打印期望值。

禁止 `npm i -g pnpm` 这类不带精确版本的安装：npm 的 `latest` tag 会漂，2026-11 在测试服务器上实测
装出过 pnpm 7。pnpm 7 不认识 `packageManager` 字段、也读不了当前锁文件，装错不会当场失败，而是等到
构建或产物阶段才炸。

## 发布模型

> 服务器不允许软链时，按 [`no-symlink-release.md`](./no-symlink-release.md) 的固定目录/入口原子替换或版本目录模型发布。
> 服务器允许软链时，按 [`symlink-release.md`](./symlink-release.md) 由 `deploy.sh` 完成发布与回滚。
> 线上回滚命令速查见 [`rollback-quick-reference.md`](./rollback-quick-reference.md)。
> `version.json` / 版本端点被 CDN 缓存导致不刷新？见 [`version-endpoint-cache.md`](./version-endpoint-cache.md)。

```text
CI/CD 获取源码
  -> pnpm install --frozen-lockfile
  -> bash scripts/build.sh --env prod --artifact <tar.gz> --release-id <id>
  -> bash scripts/deploy.sh release --artifact <tar.gz>
  -> 解包、校验、切 current、健康检查、nginx -t && reload
```

`dist/` 是 Vite 直接生成的静态产物，另外包含交接用的 nginx 配置与制品元数据：

```text
dist/
  assets/
  index.html
  version.json
  .deploy/nginx/<entry-name>.conf
  build-meta.json
  SHA256SUMS
```

`build.sh` 只做门禁、构建、校验、渲染 nginx 交接配置和打包；`deploy.sh` 负责部署与回滚，不启动 Node 静态服务或 PM2。

## 构建契约

`scripts/run-vite-with-env.mjs` 在启动 Vite build 前加载对应环境，并取得一次不可变 release ID：

1. 优先使用 CI/CD 注入的 `VITE_DEPLOYMENT_VERSION`
2. 未注入时生成 `APP_ENV-Git短SHA-UTC构建时间`

Vite 将 release ID 与规范化后的 base path 写入 `dist/version.json`，同时把 release ID 固化到
浏览器 bundle。

构建命令：

```bash
pnpm install --frozen-lockfile
bash scripts/build.sh --env prod --artifact ./spa-<release>.tar.gz --release-id <release-id>
```

`build.sh` 会串联 `check:gates`、`check:security`、`typecheck`、`lint`、`test`，并把 release id 同时写入
`VITE_DEPLOYMENT_VERSION`、`version.json` 和 `build-meta.json`。需要跳过检查时用 `--skip-checks`。

本地没有 `config/env/.env.prod` 时，可以用平台等价注入验证：

```bash
APP_ENV=prod \
VITE_APP_TITLE="SPA Application" \
VITE_APP_BASE_PATH=/ \
VITE_API_BASE_URL=/spa-api \
pnpm build:prod
```

`VITE_APP_BASE_PATH` 默认是根路径 `/`；需要把应用挂在同一域名的子路径下时改成 `/<project-id>/`
（与 `release.json` 的 `basePath` 保持一致）。

## 发布与重载

发布机执行：

```bash
bash scripts/deploy.sh release --artifact ./spa-<release>.tar.gz \
  --health-url http://127.0.0.1/<project-id>/version.json
```

`deploy.sh` 完成解包、校验、切 `current`、健康检查和 Nginx reload；健康检查会比对 `version.json` 的 `releaseId`。`--no-reload` 可把 reload 交给运维。
回滚直接执行 `bash scripts/deploy.sh rollback`，默认取 `releases.log` 里 current 的上一版，不需要重新构建。

## Nginx 契约

Nginx 负责：

- 直接提供 `dist/` 中的 `index.html`、`version.json` 和 hash assets
- 对 history 路由执行 `try_files ... <base-path>index.html`（根部署 `<base-path>` 为空，子路径为 `/<project-id>/`）
- 将 `/spa-api/` 同源反代到后端 upstream，并重写回后端的 `/api/**`
- 禁止缓存 `index.html` 和 `version.json`
- 对 `assets/**` 设置一年 immutable 缓存

`VITE_APP_BASE_PATH`、React Router basename 和 Nginx location 必须一致。Nginx `root` 的取法随部署形态变化：
根部署（`basePath=/`）指向入口槽位 `<webRoot>/<entryName>`，子路径部署（`basePath=/<entryName>/`）
指向 `config/deploy/release.json` 的 `webRoot`；入口软链 `<webRoot>/<entryName>` 指向 `appRoot/current`。
`appRoot` 不在 web root 内，历史 release 和运行时 env 不会被公网读到。

## 发布后检查

```bash
test -f dist/index.html
test -f dist/version.json
bash -n scripts/deploy.sh
nginx -t
curl -I http://127.0.0.1/<project-id>/
curl -i http://127.0.0.1/<project-id>/version.json
curl -I http://127.0.0.1/<project-id>/workspace
curl -I http://127.0.0.1/spa-api/health
```

`workspace` 等 history 路由应返回 SPA `index.html`。入口和版本响应必须带
`Cache-Control: no-store, max-age=0`，hash assets 必须带长期 immutable 缓存。

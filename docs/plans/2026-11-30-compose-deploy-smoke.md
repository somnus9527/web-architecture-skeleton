# Compose 部署冒烟与多应用拓扑

## 背景

原 `deploy-smoke.sh` 用 `docker run` + bind mount 只覆盖单服务 SPA；SSR 的 Node 进程、monorepo 的
多应用都无法表达。改为 compose 编排，并保持“复制进容器、不挂载宿主机部署目录”。

## 决策

- **拓扑从 release 配置推导**：
  - 独立项目读根 `config/deploy/release.json`；
  - monorepo 读 `apps/<app>/config/deploy/release.json`。
- **compose 生成而非手写**：`render-compose.mjs` 生成 `output/deploy-smoke/compose.yml`；
  服务数随应用数变化，根目录不放 compose（会被 `check:config` 拦）。
- **服务与卷**：
  - `edge`（nginx）挂 `web:/var/www`、`apps:/srv`；
  - `deployer`（node 镜像）挂 `web`、`apps`、`artifacts`，执行各应用 `deploy.sh`；
  - 每个 SSR 应用一个 `app-<entry>`，从 `apps:/srv` 的 `current` 启动；
  - 制品、脚本、配置用 `docker compose cp` 复制，named volume 承载部署文件。
- **nginx 多应用**：模板增加 app locations 锚点；`render-nginx.mjs --configs/--templates` 按
  `publicHost` 分组，多个 SPA 合并进同一 server，SSR 或混合应用要求独立 host。
- **部署/回滚**：deployer 内逐应用执行 `deploy.sh`；SSR 用 `compose restart app-<entry>` 模拟
  PM2 reload；断言按应用循环，跨应用制品必须被拒绝。

## 变更文件

- `tools/project/scripts/deploy-smoke.sh`、`render-compose.mjs`、`render-nginx.mjs`
- `skeletons/spa/docs/deployment/nginx.example.conf`（app locations 锚点）
- `manifests/monorepo.json`（根级 smoke/render 脚本）
- `shared-assets/docs/deployment/deploy-smoke.md`

## 验证

```bash
# 独立 SPA / SSR
cd skeletons/spa && PORT=18094 bash scripts/deploy-smoke.sh
cd skeletons/ssr && PORT=18095 bash scripts/deploy-smoke.sh
# monorepo：spa+ssr、两个 SPA 同 host
node tools/scaffold.mjs --type monorepo --name smoke-mono --target output/mono-test \
  --apps spa:web,ssr:site --source "$PWD" --no-install --no-git --skip-check
cd output/mono-test && PORT=18093 bash scripts/deploy-smoke.sh
```

- 独立 SPA/SSR、spa+ssr monorepo、两个 SPA 同 host 均通过：部署 r1→r2、断言、跨项目拒绝、回滚。
- 断言包含入口/版本/缓存头、history fallback、缺资源 404、元数据与隐藏文件不可读、SSR health。

## 边界

- 冒烟用假制品，不替代真实 `build.sh`；SSR 单进程模拟，不覆盖 PM2 cluster/SLB/WAF。
- 同 host 多 SSR 或 SPA+SSR 混合会拒绝，需要独立 host；当前 SSR 骨架没有 basePath。
- compose 仅本地验证，生产仍使用 `deploy.sh` + 系统 nginx/PM2。

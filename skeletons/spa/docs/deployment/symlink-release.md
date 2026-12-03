# 软链发布手册

> 线上应急时先看 [`rollback-quick-reference.md`](./rollback-quick-reference.md)，一页纸列出各模型服务器命令。

本地可用 [`deploy-smoke.md`](./deploy-smoke.md) 的 Docker 冒烟验证发布、回滚与公网暴露面。

适用于服务器允许创建/切换软链的场景。核心模型是**固定槽位 + 两级软链**：

```text
webRoot/<entryName>            # 固定槽位，部署期间不变
  -> appRoot/current           # 每次发布只切这一层
       -> appRoot/releases/<releaseId>
```

这样 Nginx 配置可以永久静态，发布和回滚都只动 `current`；`releases/`、`shared/`、锁文件和运行时 env 全部在 `appRoot` 内，不在 web 静态根里。

## 1. 发布配置

所有路径与槽位来自 `config/deploy/release.json`：

```json
{
  "variant": "spa",
  "projectId": "b2b",
  "entryName": "b2b",
  "releaseModel": "symlink",
  "webRoot": "/var/www",
  "appRoot": "/srv/b2b",
  "basePath": "/b2b/",
  "apiUpstream": "http://127.0.0.1:8080",
  "publicHost": "app.example.com"
}
```

- `entryName` 是**部署实例键**：默认等于 `projectId`；同机多环境用 `b2b-staging` 这类后缀。
- SPA 的 `basePath` 支持两种形态：根部署 `/`（默认），或子路径 `/<entryName>/`（首段必须与 `entryName` 一致）；`appRoot` 不得位于 `webRoot` 内。
- SSR 没有 web root，`appRoot` 默认 `/opt/<entryName>`，Nginx 反代到 `appUpstream`。

## 2. 目录布局

```text
/srv/<entryName>/                 # SPA；SSR 换成 /opt/<entryName>
  releases/
    20261130-1030-abc1234/        # 不可变制品
  current -> releases/<id>
  previous -> releases/<id>
  shared/
    releases.log                  # 发布顺序，rollback 用它找上一版
    env/<release-id>.env          # 运行时环境变量，0600
  .app-identity                   # 项目/槽位身份，防止跨项目串目录
  .deploy.lock

/var/www/<entryName> -> ../srv/<entryName>/current   # 入口软链，创建一次后不再改
```

- `releases/<id>/` 发布后不再修改；`current` 是唯一线上入口。
- `previous` 只记录上一版；回滚目标优先取 `shared/releases.log` 里 current 之前的一版，避免“重放旧制品后 previous 反转”。
- 入口软链必须是**相对软链**；`appRoot` 尽量与 `webRoot` 在同一文件系统或稳定挂载点。
- Nginx 需要以 `disable_symlinks off` 运行（默认即关闭），并保证运行用户对 `appRoot` 有 `o+x` 穿越权限。

## 3. deploy.sh：发布 + 回滚都由脚本处理

默认从 `release.json` 读取路径，不需要每次传 `--app-root`：

```bash
bash scripts/deploy.sh release --artifact ./spa-<release>.tar.gz
bash scripts/deploy.sh rollback
```

覆盖项（多环境或临时目录）：

```bash
bash scripts/deploy.sh release --artifact ./spa-<release>.tar.gz \
  --entry-name b2b-staging --app-root /srv/b2b-staging --web-root /var/www
```

`--release-id` 可省略：脚本从制品 `build-meta.json` 读取，确保目录名、`version.json` 和 `build-meta.json` 三者一致。

云效主机部署只下发制品、不 checkout 仓库时，用制品里的 `.deploy/` 执行：

```bash
tar -xzf package.tgz -C /tmp/release
bash /tmp/release/.deploy/deploy.sh release \
  --release-config /tmp/release/.deploy/release.json \
  --artifact package.tgz
```

`.deploy/` 是 dot 目录，Nginx 的 `location ~ (^|/)\.` 会拒绝公网访问。

### 3.1 release 流程

1. 校验 `release.json`，写入/比对 `.app-identity`；
2. 检查入口软链归属：指向别的 `appRoot` 或不是软链就拒绝，绝不删除；
3. 解包到 `appRoot/.incoming-<id>`，校验 `SHA256SUMS` 后原子改名为 `releases/<id>`；
4. 读取制品 `build-meta.json`，确认 `projectId`/`entryName` 与当前槽位一致；
5. 注入 `.runtime-env`（见第 5 节）；
6. 原子切换 `current`，按需创建入口软链；
7. SSR 先 `pm2 startOrReload --update-env` 再探活；SPA 探活后 `nginx -t && nginx -s reload`；
8. 健康检查比对 `version.json` 的 `releaseId`，失败自动切回；
9. 更新 `previous`、追加 `shared/releases.log`、可选刷新 CDN。

### 3.2 rollback 流程

```bash
bash scripts/deploy.sh rollback            # 回到 releases.log 里 current 的上一版
bash scripts/deploy.sh rollback --to <id>  # 指定版本
```

只切 `current` + reload/restart + 健康检查，不重新构建。`releases/` 至少保留 30 天且不少于 5 个版本，覆盖云效历史制品保留期。

## 4. Nginx 契约

```nginx
# 根路径部署（basePath=/）
root /var/www/<entryName>;           # 直接指向入口槽位，不是 appRoot
location / {
    try_files $uri $uri/ /index.html;
}

# 子路径部署（basePath=/<entryName>/）
root /var/www;                       # 持有槽位的 webRoot
location /<entryName>/ {
    try_files $uri $uri/ /<entryName>/index.html;
}
```

- 子路径部署时 `root` 保持在 `webRoot`，入口软链提供 `/<entryName>` 这一层路径；根路径部署时 `root` 指向 `webRoot/<entryName>` 槽位，路径不再额外加前缀。两种形态都由 `render-nginx.mjs` 按 `release.json` 的 `basePath` 自动选择。
- 具体 server 块由 `scripts/render-nginx.mjs` 从 `docs/deployment/nginx.example.conf` 渲染，输出到 `dist/.deploy/nginx/<entryName>.conf`；线上由运维一次性放置并 include，之后不随版本变。
- 回滚不会恢复 Nginx 配置，所以配置必须静态。

## 5. 运行时环境变量

云效主机部署阶段读不到流水线变量，因此运行时配置在构建阶段固化：

- `config/deploy/runtime-env.keys` 声明 `KEY=config|secret`（`?` 表示必需）；
- `build.sh` 写 `dist/.runtime-env`（0600），缺失必需键直接失败；
- `deploy.sh` 注入后移到 `shared/env/<release-id>.env` 并从 release 目录删除；
- 键名同时作为 `PM2_ENV_ALLOWLIST` 传给 `ecosystem.config.cjs`，避免 PM2 白名单二次过滤；
- 只在部署机存在、构建期拿不到的键写进 `shared/env/deploy.env`（`KEY=VALUE`，支持 `#` 注释），
  `deploy.sh` 读入后同样并入白名单；该文件不进制品，键名不合法时在动 `releases/` 之前失败。

## 6. 云效回滚语义

云效“复原”是用历史制品和历史部署脚本重跑一次部署，不是状态回切（[主机部署](https://help.aliyun.com/zh/yunxiao/user-guide/host-deployment-1)）：

- 部署脚本必须支持重复执行；`deploy.sh` 对已存在的 `releases/<id>` 只校验并复用；
- `RELEASE_ID` 从制品读取，不能从流水线运行时间生成；
- 历史部署包只保留 30 天，超期只能靠服务器上的 `releases/` 执行 `deploy.sh rollback`；
- 不要把 `deploy.sh` 逻辑放在流水线 UI 或服务器上的可写脚本里，随制品走或内联在历史部署记录里。

## 7. 多项目防串

- 槽位唯一键是 `entryName`；不同项目/实例不能共用同一个 `entryName`。
- `.app-identity` 记录 `projectId/entryName/webRoot/appRoot`，不一致直接失败。
- 入口软链只允许指向自己的 `appRoot`；发现指向别处就停止，交给人工判断。
- 制品 `build-meta.json` 带 `projectId/entryName`，发错包会在解包后立即失败。
- PM2 应用名、日志目录、`shared/env` 都按 `entryName` 隔离。

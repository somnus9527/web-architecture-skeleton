# SSR 线上发布

本文是通用发布基线。正式应用必须将 `<project-id>`、域名、日志目录和平台账号替换为真实值。

## 脚本化发布（CI/CD）

```bash
# 构建机：产出不可变 tar.gz
bash scripts/build.sh --env prod --artifact ./ssr-<release>.tar.gz --release-id <release-id>

# 部署机：解包、切 current、PM2 reload、健康检查
bash scripts/deploy.sh release --artifact ./ssr-<release>.tar.gz \
  --health-url http://127.0.0.1:<port>/ssr-api/health

# 回滚（默认回到 releases.log 里 current 的上一版）
bash scripts/deploy.sh rollback --health-url http://127.0.0.1:<port>/ssr-api/health
```

发布根目录、实例键和 upstream 来自 `config/deploy/release.json`；`--app-root` 只用于临时覆盖。不需要 `rsync`。服务器不允许软链时见
[`no-symlink-release.md`](./no-symlink-release.md)。解压后的 `dist/deploy.sh` 仍保留旧的单目录 PM2 模式，兼容历史流水线。
SSR 骨架固定 BFF-only：发布只需要 Next standalone 进程，数据库 migration、worker 和 scheduler 由配套
Java 后端仓库负责。

## 服务器工具链安装

服务器只装一次工具链，之后据此构建与启动：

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
服务器或 CI 获取源码
  -> pnpm install --frozen-lockfile
  -> bash scripts/build.sh --env prod --artifact <tar.gz> --release-id <id>
  -> bash scripts/deploy.sh release --app-root <dir> --artifact <tar.gz> --release-id <id>
  -> PM2 reload、健康检查、Nginx / CDN / WAF 转发
```

默认发布包包含：

```text
server.js                     # 单应用变体
apps/<name>/server.js         # monorepo 变体，入口位置由 outputFileTracingRoot 决定
node_modules/                 # 自包含，不含指向构建机的软链
.next/server/                 # monorepo 变体在 apps/<name>/.next/ 下
.next/static/                 # 同上
public/                       # 同上
ecosystem.config.cjs
.app-entry                    # 入口相对路径，PM2 配置据此定位启动脚本
deploy.sh
```

入口位置随仓库布局变化：应用目录就是仓库根时（单应用），pnpm 的虚拟存储在应用目录内，
Next 默认追踪根已经够用；应用位于 `apps/<name>` 时（monorepo），虚拟存储在仓库根的
`node_modules/.pnpm`，必须把 `outputFileTracingRoot` 抬到 workspace 根，否则产物里会留下
指向构建机的断链，`pnpm check:standalone` 会直接拦下这种产物。

发布包不包含 `.env.*`。云效部署阶段读不到流水线变量，因此运行时配置由 `build.sh` 按
`config/deploy/runtime-env.keys` 收集进 `dist/.runtime-env`，`deploy.sh` 注入后移到
`appRoot/shared/env/<release-id>.env`；secret 类变量需要显式 `--include-secret-keys` 或部署时另行覆盖。

## Release ID 与自动刷新

`NODE_ENV=development` 不需要 `NEXT_DEPLOYMENT_ID`，也不挂载浏览器版本观察器。

`next build` 属于 production 构建。标准构建脚本按以下优先级取得一次不可变 release ID：

1. 使用 CI/CD 已注入的 `NEXT_DEPLOYMENT_ID`
2. 未注入时生成 `APP_ENV-Git短SHA-UTC构建时间`

release ID 在同一份产物内同时用于 Next `deploymentId`、客户端当前版本和
`/ssr-api/version`。不要把 `NEXT_DEPLOYMENT_ID` 写进 `.env.*` 或 PM2 运行时变量。

旧标签页每 60 秒检查一次同源版本端点；发现新版本后等待 4 秒并再次确认，版本稳定后通过
`BroadcastChannel` 通知其它标签页并执行整页 reload。页面隐藏、请求失败、响应非法或版本不稳定时
不刷新，同一目标版本最多自动刷新一次。

## 环境变量

至少配置：

```text
APP_ENV
APP_ORIGIN
NEXT_PUBLIC_APP_ENV
NEXT_PUBLIC_APP_ORIGIN
BACKEND_API_BASE_URL
LOG_LEVEL
SESSION_COOKIE_NAME
SESSION_COOKIE_SECURE
CSRF_ENABLED
NEXT_SERVER_ACTIONS_ENCRYPTION_KEY
PORT
PROJECT_ID
```

`PRISM_MOCK_BASE_URL` 只在 mock 构建中出现（`config/env/.env.example` / `.env.mock`），非 mock 环境
不声明该键；因此 prod 的 `dist/.runtime-env` 与 PM2 进程环境里不应出现它。`NEXT_PUBLIC_*` 属于
config 类，会随 `.runtime-env` 下发；`NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`
属于 secret，默认不写进制品，必须由部署平台注入。若部署阶段读不到流水线变量，只能在构建阶段用
`build.sh --include-secret-keys` 写入，并把制品按密钥级别管理。`PORT` 由 PM2 的 `ecosystem.config.cjs`
默认 3001 提供；本地 Docker 冒烟由 `render-compose.mjs` 从 `appUpstream` 解析后注入。

部署脚本可选覆盖变量：

```text
PM2_APP_NAME
PM2_LOG_DIRECTORY
PM2_ENV_ALLOWLIST
DEPLOY_ENV_FILE
PM2_KILL_TIMEOUT_MS
PM2_MIN_UPTIME_MS
PM2_MAX_RESTARTS
PM2_RESTART_BACKOFF_MS
PM2_MAX_MEMORY_RESTART
PM2_HEALTHCHECK_URL
PM2_HEALTHCHECK_ATTEMPTS
PM2_HEALTHCHECK_INTERVAL_SECONDS
PM2_SAVE_AFTER_HEALTH
```

`ecosystem.config.cjs` 只向应用进程传递固定运行变量和 `PM2_ENV_ALLOWLIST` 显式列出的附加变量，
不得通过展开完整 `process.env` 注入无关凭证。`PM2_ENV_ALLOWLIST` 只写变量名，不写 secret value。

### 只在部署期存在的变量

有些键在流水线里读不到、只存在于部署机（例如运维侧的开关或平台注入的凭据）。这类键不随制品走，
也不能靠 `.runtime-env` 补，否则会被 PM2 白名单挡掉。它们是显式声明的一个文件：

```bash
# 默认位置，存在才读；也可以用 --env-file / DEPLOY_ENV_FILE 指定
shared/env/deploy.env
```

- 格式只有 `KEY=VALUE` 与 `#` 注释；键名不合法或行内缺 `=` 时部署直接失败（在动 `releases/` 之前）。
- 读入后既导出给部署进程，也自动并入 `PM2_ENV_ALLOWLIST`，不需要再手工维护逗号串。
- 该文件只存在于部署机，不进制品；与 `shared/env/<release-id>.env`（制品 `.runtime-env` 的落盘副本，
  部署后移入）是两条独立通道。
- 部署输出会打印 `PM2 env allowlist: ...`，可直接核对本次放行了哪些键。

线上统一使用 pnpm：

```bash
pnpm install --frozen-lockfile
pnpm build:dist:prod
```

## PM2

默认应用名为 `<project-id>-web`，日志目录为 `/data/logs/<project-id>-web`；stdout/stderr 合并为单个
`<project-id>-web.log`（JSONL，`log_type: json`），便于接入阿里云 SLS。可通过 `PM2_APP_NAME`、
`PM2_LOG_DIRECTORY` 覆盖目录。

```bash
tar -xf package.tgz -C <release-root>
cd <release-root>
bash deploy.sh
pm2 describe <project-id>-web
```

服务器只能使用固定目录覆盖时，流水线可以继续解压到固定 `<release-root>`；模板不强制 release
目录或软链接。需要接受旧 hash 资源可能残留并由运维定期清理的边界。

`deploy.sh` 在调用 PM2 前执行：

1. 由 `PROJECT_ID` 派生 PM2 应用名和日志目录
2. 创建 PM2 日志目录
3. 执行 `pm2 startOrReload ecosystem.config.cjs --update-env`
4. 轮询 `PM2_HEALTHCHECK_URL`
5. `PM2_SAVE_AFTER_HEALTH=true` 时，探测成功后执行 `pm2 save`

脚本不默认执行 `pm2 delete`，不执行 Nginx 操作，也不包含固定服务器目录。日志目录必须位于发布包
之外，并由平台或 logrotate 负责保留和清理。健康探测失败时脚本退出且不执行 `pm2 save`；代码
release 回退、数据库 forward-fix、version 和业务 smoke 仍由流水线或运维按“发布后检查”完成。

本骨架不得把 migration、worker 或 scheduler 隐藏在 Web 进程启动逻辑中；数据库 schema、连接池、
readiness 和回滚要求由配套 Java 后端仓库的发布流程负责。健康探测只验证当前 Next standalone
进程和 BFF 依赖。

## Nginx

Nginx 应将 `/` 转发给 Next standalone，并将 `/ssr-api/**` 一并转发给 Next BFF。`/api/**` 保留给后端或网关，不由前端占用。

必须转发 `Host`、`X-Forwarded-For`、`X-Forwarded-Proto`，并按业务设置请求体大小和超时。

## 图片域名白名单

骨架默认允许宽泛远程图片 hostname，以保证复制后可运行。正式应用必须替换为明确白名单。

不配置可能造成任意外部图片被代理、SSR/带宽成本失控、SSRF 风险扩大、CSP/CDN 缓存难以治理，或远程图片在受限环境中无法渲染。

## 发布后检查

```bash
pm2 list
pm2 describe <project-id>-web
bash -n deploy.sh
curl -fsS http://127.0.0.1:${PORT:-3001}/ssr-api/health
curl -i http://127.0.0.1:${PORT:-3001}/ssr-api/version
test -f "$(cat .app-entry)"
test -f ecosystem.config.cjs
```

版本端点应返回 `{ "releaseId": "..." }`，并包含 `Cache-Control: no-store, max-age=0`。发布验收还需
保留旧版本标签页，确认其在检测周期内自动刷新；打开多个标签页时，应由已确认新版本的标签页广播并
触发其它标签页同步刷新。

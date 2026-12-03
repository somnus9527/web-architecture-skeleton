# Nginx 交接清单

发布前由应用 owner 与运维共同确认：

| 配置                 | 取值来源 / 默认                                                                             |
| -------------------- | ------------------------------------------------------------------------------------------- |
| `VITE_APP_BASE_PATH` | `/`（默认根部署）或 `/<entry-name>/`，与 `release.json` 的 basePath 一致                    |
| Nginx `root`         | 根部署：`<webRoot>/<entryName>`；子路径部署：`release.json` 的 `webRoot`（默认 `/var/www`） |
| 入口槽位             | `<webRoot>/<entryName>` -> `<appRoot>/current`                                              |
| 发布根               | `release.json` 的 `appRoot`（默认 `/srv/<entryName>`）                                      |
| API location         | `/spa-api/`（重写回后端 `/api/**`）                                                         |
| API upstream         | `release.json` 的 `apiUpstream`                                                             |

交接必须提供：

- `bash scripts/build.sh` 产出的制品与 `dist/.deploy/nginx/<entryName>.conf`
- Nginx static root、location 和 API upstream
- `index.html`、`version.json`、hash assets 的缓存规则
- history fallback 与 API 代理检查命令
- 网关与页面不同域时，`/spa-api/` 必须由 Nginx 同源反代（后端仍按 `/api/**` 提供服务），转发 `Host`、`X-Forwarded-For`、`X-Forwarded-Proto` 并透传 `Set-Cookie`
- 会话 cookie 必须 `HttpOnly`、`Secure`、`SameSite=Lax`；前端不读取 token，也不得回退到 localStorage/Bearer
- 当前 release ID
- 上一完整 `dist/` 制品及回滚方法

发布由 `bash scripts/deploy.sh release --artifact <tar.gz>` 完成：解包到 `appRoot/releases/`，
切 `current` 软链，健康检查通过后 reload。Nginx 配置一次性放置并 include，不随版本变化；
`dist/.deploy/nginx/<entryName>.conf` 是渲染好的交接物，可直接落到 `/etc/nginx/app.d/`。

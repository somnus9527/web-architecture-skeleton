# ADR-000：React SPA 项目基线

- 状态：Accepted
- 日期：2026-09-04

## 初始化输入

- [ ] 提供一个不带 `-web` 的小写 kebab-case 项目 ID

应用标题、package、base path、静态目录建议和版本刷新标识均按默认规则派生。API upstream、
正式域名和 Nginx server name 由发布环境另行绑定。

## 决策

新 SPA 应用默认采用 Vite、React、TypeScript、React Router、Ant Design 6、原生 CSS + CSS 变量、i18next、
OpenAPI/Prism 和 Vitest。

应用使用 history 路由。构建期 base path、React Router basename 和 Nginx location 必须使用
同一项目路径。

生产制品由 Vite 直接输出到 `dist/`。发布采用固定槽位 + 软链：`/var/www/<project-id>` 指向
`/srv/<project-id>/current`，`current` 指向不可变的 `releases/<release-id>`；发布只切换 `current`，
Nginx 配置保持静态并提供 history fallback。

## 原因

- 与现有 Console 工程的 React 组件生态一致，并统一到 Ant Design 6
- 保留 SPA 的纯静态部署特性，并复用现有 Nginx 入口
- release ID 与版本文件可以解决旧标签页持有旧资源的问题
- 不引入 Node 静态服务或 PM2 运行时

## 会话鉴权

- SPA 与 SSR 统一只接受 `HttpOnly` + `Secure` + `SameSite=Lax` 的会话 cookie；不提供 Bearer、
  `localStorage`、`sessionStorage` 或 JS 可读 cookie 的回退方案。
- 网关与页面不同域时，由 Nginx 把 `/api/` 同源反代到网关；浏览器不直连网关域名，cookie 保持同源。
- 登录响应与 `/auth/session` 只返回最小用户标识，不返回 token；刷新后由 `/auth/session` 水合。
- 写操作仍必须由后端或 BFF 做 Origin/CSRF 校验；`SameSite` 不能作为唯一防线。

## 约束

- `spa-app` 仅为占位值
- `config/env/.env.prod` 和密钥不进入发布包
- `version.json` 和 `index.html` 不得缓存
- hash assets 应长期缓存
- 业务页面不得绕过统一 API client
- 前端不得读取、持久化或注入会话 token

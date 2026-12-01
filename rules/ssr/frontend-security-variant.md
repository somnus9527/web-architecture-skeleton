## Frontend Security（SSR 变体）

- **Next.js Server Action 自带 CSRF 防护**：框架校验 `Origin` 与 `Host`/`X-Forwarded-Host` 匹配（可配
  `serverActions.allowedOrigins`），因此走 Server Action 的写操作（含登录）已满足 CSRF 红线，无需再手搓
  token。显式 CSRF/Origin 校验主要针对**被浏览器 fetch 调用的 Route Handler POST 面**。

以下随「有服务器」而来的攻击面,红线与细则见 [`ssr-security-baseline.md`](./ssr-security-baseline.md),此处仅列清单:

- **SSRF**: 服务端按用户输入抓取 URL(图片代理、导入、远程 fetch)必须限制协议、host 白名单、私网网段、重定向跳数与响应大小。
- **渲染注入转义**: 服务端把数据注入 HTML(如 `window.__INITIAL_STATE__`)必须 JSON 转义,防 `</script>` 逃逸;统一走 `src/shared/security/inline-state.ts` 的 `serializeInlineState()`,它已转义 `<`、`>`、`&`、U+2028、U+2029。禁止裸拼 `JSON.stringify`,也不要为这件事额外引入 `serialize-javascript`——多一个依赖就多一份供应链面,转义规则本身是固定的。
- **原型链污染**: 服务端合并请求参数/对象时防 prototype pollution。
- **缓存投毒 / 数据串号**: cache key/tag 必须含租户、语言、权限、用户态维度;私有响应 `no-store`,不被 static/ISR/CDN 缓存给他人。
- **资源耗尽**: SSR 渲染与 gateway 出站加超时 + 限流,防放大攻击。

---

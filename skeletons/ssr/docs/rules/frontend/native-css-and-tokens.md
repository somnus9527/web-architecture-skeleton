# Native CSS And Design Tokens

## Scope

- 所有 SPA/SSR 页面、布局、面板、表格容器和自建组件使用原生 CSS + CSS 变量。
- 不引入 Tailwind CSS：不安装 `tailwindcss` / `@tailwindcss/*`，不写 utility class，不用 `@apply`。
- Ant Design 只负责交互组件；应用层样式、布局和品牌 token 由本项目 CSS 负责。

## Token Source

- 唯一源值：`src/shared/theme/design-tokens.ts`。
- 对外 CSS 变量：`src/shared/theme/tokens.css`，变量值必须与 TS 源值保持一致。
- antd 主题：`src/shared/theme/antd-theme.ts`，只从这里读取 token，不新建第二套 theme。
- 业务页面不写 hex 色值、字号、圆角、间距常量；使用 `var(--color-*)`、`var(--space-*)`、`var(--radius-*)`、`var(--font-size-*)`。
- 新增 token 先加 TS 源值，再补 `tokens.css`，最后才允许页面使用。

## Naming

- 颜色用语义名：`--color-primary`、`--color-bg`、`--color-surface`、`--color-text`、`--color-text-muted`、`--color-border`、`--color-danger`、`--color-success`、`--color-warning`。
- 间距用 `--space-1/2/3/4/6/8`，不要新增 `--space-5` 等零散值；需要新档位先改 token。
- 圆角用 `--radius-sm/md/lg/full`；字体用 `--font-sans` 与 `--font-size-*`。
- 自建组件 class 使用 `aui-` 前缀，页面布局使用语义块名（如 `.app-shell`、`.dashboard`、`.order-row`），不按颜色命名（禁止 `.blue-button`）。

## CSS Entry

- SPA：`src/styles.css` 依次 import `tokens.css`、`shared/ui/ui.css`、页面样式。
- SSR：`src/app/globals.css` 依次 import `tokens.css`、`shared/ui/ui.css`、页面样式。
- 不要在每个组件里写 `<style>` 或动态注入全局样式；共享 UI 的样式集中在 `shared/ui/ui.css`。
- 页面级 CSS 只放页面布局和本页语义块，不复制共享组件的视觉规则。

## Ant Design Integration

- `ConfigProvider theme={antdTheme}` 只挂一次；不要给单个组件包第二层 `ConfigProvider`。
- 不要用 antd 内部 class（`.ant-*`）做业务布局；需要覆盖时用组件公开的 `className` 加自己的语义类。
- 不要给 antd seed token 传 `var(--...)`；antd 的颜色算法需要具体值。应用 CSS 变量与 antd token 同源，但不要互相传值。
- `message` / `notification` / `modal` 统一通过 `App.useApp()`，不要用静态方法。
- 复杂组件（Table、Modal、Select）由 `@/shared/ui` 统一出口或薄封装；业务不直接 import `antd`。

## Theme

- 第一版只启用 light；`tokens.css` 可以预留 `[data-theme='dark']`，但不要在未验证 SSR 首屏/闪烁前启用。
- 暗色/多品牌只通过 token 覆盖，不复制组件样式。
- 系统主题、语言字体切换必须 SSR-safe；不要在模块顶层读取 `window`。

## Breakpoints

- 断点值来自 `designTokens.breakpoints`，CSS 使用 `@media (min-width: ...)` 的语义值。
- 不使用 Tailwind 默认 `sm/md/lg/xl`；不新增零散断点，先改 token。
- 超大屏只扩布局（列数、容器宽度、图表空间），不放大控制台字号。

## Review Checklist

- 没有 Tailwind 依赖、`@import 'tailwindcss'` 或 utility class。
- 没有页面级 hex 色值/字号/圆角常量。
- 新 token 同时存在于 `design-tokens.ts` 与 `tokens.css`。
- 共享 UI 样式只在 `shared/ui/ui.css`，页面 CSS 没有复制一套按钮/输入框/状态胶囊。
- SSR 首屏样式由 `AntdRegistry` 抽取，无 FOUC、无重复主题 CSS 变量类。

## 明暗主题

主题由 `<html data-theme="light|dark">` 驱动，token 在 `tokens.css` 里分 `:root` 与 `[data-theme='dark']` 两套：

- 状态收敛在 `src/shared/theme/theme-mode-provider.tsx`：`ThemeMode` 为 `light | dark | system`，`useThemeMode()` 只读上下文，
  组件不自己读写 `document`。
- 持久化同时写 localStorage（键 `app-theme-mode`，供首屏引导）与 cookie（同名，供 SSR 服务端渲染），
  `system` 由 `prefers-color-scheme` 在客户端解析。
- **首帧只允许使用服务端可见的值**：`useState` 初始化器里不得读 `localStorage` 或 `matchMedia`。`system`
  的浏览器解析结果在挂载后的 effect 里采纳，否则服务端按 light 渲染、深色系统客户端首帧按 dark 渲染，
  React 判定 hydration 失败并整棵树重渲染（实测报错 `Hydration failed because the server rendered HTML
  didn't match the client`，diff 落在主题切换图标的 `<Sun>` / `<Moon>`）。
- **首个 commit 不回写 `<html data-theme>`**：引导脚本已经写好真实主题，首帧回写会让深色用户看到一次
  亮色闪烁。
- 首屏防闪烁用同源外部脚本 `public/theme-bootstrap.js`：在样式与 React 之前设置 `data-theme` 与 `color-scheme`。
  标签必须是根 layout `<head>` 里的原生 `<script src>`，**不要用 `next/script`**：它是 Client Component，
  `beforeInteractive` 在客户端渲染时仍会产出一个 `<script>` 元素，React 19 会报
  `Encountered a script tag while rendering React component`。原生标签由 HTML 解析器同步执行，CSP
  `script-src 'self'` 已覆盖，不需要放宽。**不得**改成 inline script——SPA 的 `script-src 'self'` 会直接拦掉，
  SSR 还得额外维护 nonce 注入。
- antd 主题用 `buildAntdTheme(mode)`（`antd-theme.ts`）跟随切换，不要在组件里写死 brand 色。
- SSR 从 cookie 取初始模式传给 `AppProviders`。cookie 只存 `light | dark | system`，因此 `system` 在服务端
  恒解析为 light，由客户端挂载后修正；这是该模式的已知代价，不得用「hydration 后再纠正整棵树」实现。
  `<html suppressHydrationWarning>` 只豁免引导脚本对根元素的属性改动，不豁免子树。
- 主题切换按钮是共享原语 `ThemeToggle`：必须有 `aria-label`，并进 axe 夹具；不要在两个变体各写一份。

## 明暗主题的验证

- `pnpm test:a11y`：两种主题下都不允许 serious/critical 无障碍违规。
- 亮暗两套 token 由 `design-tokens.test.ts` 与 axe 对比度检查守住；需要像素级回归的项目按 `quality-tooling.md` 自建，模板不内置基线。

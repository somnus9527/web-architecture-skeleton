# 初始化产物可用性修复：Git 跟踪、运行期 env 与 BFF 前缀

- 日期：2026-12-01
- 状态：已实施
- 范围：`skeletons/spa/.gitignore`、`skeletons/spa/.github/workflows/check.yml`、
  `skeletons/ssr/config/deploy/runtime-env.keys`、`tools/project/scripts/render-compose.mjs`、
  `tools/init/ssr.mjs`、`tools/check-init-smoke.mjs`、SPA/SSR 部署文档与 SSR 规则源

## 1. 背景

对同一轮初始化出的 `b2b-web`（SPA）与 `b2c-web`（SSR）做完整度复核，并用 `build.sh` 的真实制品做本地
Docker 发布冒烟。页面与发布链路本身可用，但暴露出 4 个会让派生项目在「首个提交 / 首次生产发布 /
自带冒烟」阶段失效的问题。

## 2. 问题与修复

| 编号 | 问题                                                                                                              | 修复                                                                                           |
| ---- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| F1   | SPA `.gitignore` 的 `build` 未锚定根目录，误伤 `config/build/vite.config.ts`，首个提交漏文件，干净 clone 无法构建 | 改为 `/build`，并在初始化冒烟里 `git add` 后断言该文件被跟踪                                   |
| F2   | SSR 制品 `.runtime-env` 缺 `NEXT_PUBLIC_APP_ENV` / `NEXT_PUBLIC_APP_ORIGIN`，真实制品启动后 `/login` 等 500       | 两个 config 键写入 `runtime-env.keys`；文档明确 secret 与 `--include-secret-keys` 的注入边界   |
| F3   | SSR 冒烟的假制品硬编码 3001，掩盖真实 Next standalone 默认 3000 与 Nginx 上游不一致                               | `render-compose.mjs` 从 `appUpstream` 解析端口并注入 `PORT`；冒烟断言 compose 含 `export PORT` |
| F4   | SPA CI 与文档仍把浏览器 API 前缀写成 `/api`，与 `/spa-api → /api` 改写契约冲突                                    | CI、部署文档、SPA 安全规则统一为 `/spa-api`；SSR 文档同步固定 `/ssr-api` 前缀                  |

同时把 SSR 初始化遗漏的中文站点名补进替换表：`src/locale/zh-CN.json` 的
`SSR 应用骨架` 会替换为 `<project>-web`。

## 3. 验证

- `node tools/materialize.mjs` 幂等，`git diff` 不变；源侧 prettier、doc-links、toolchain 通过。
- `node tools/check-init-smoke.mjs`：四变体初始化、SPA 构建配置跟踪、SSR 运行键/compose 端口/中文站点名断言通过。
- `node tools/check-sync-upgrade-smoke.mjs` 通过。
- 用 working-tree 重新初始化 SPA/SSR 并真实构建：
  - SPA 提交后干净 clone，`pnpm install && pnpm env:init prod && pnpm build:prod` 成功。
  - SSR 只带 `.runtime-env` + 平台注入 secret + `PORT=3001` 启动，`/zh-CN`、`/login`、
    `/ssr-api/version`、`/ssr-api/health` 均 200，`<title>` 为 `<project>-web`。

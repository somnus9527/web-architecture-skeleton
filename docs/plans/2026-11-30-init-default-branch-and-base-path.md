# 初始化脚手架的默认分支与部署路径修复（B1–B5）

- 日期：2026-11-30
- 状态：已实施
- 范围：`tools/scaffold.mjs`、`tools/init/spa.mjs`、`tools/check-init-smoke.mjs`、
  `skills/initialize-project/SKILL.md`

## 1. 背景

用 `initialize-project` 技能按 tag `v1.1.1` 真实初始化 SPA（`b2b-web`）后复核生成物，确认五处在
初始化阶段就应该收口的问题。它们都不会让 `quality:check` 失败，但会让生成项目带着错误的起点或
占位身份继续开发。

## 2. 问题清单

| 编号 | 问题                                                                                              | 证据                                                                                         | 严重度 |
| ---- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------ |
| B1   | `git init` 未指定默认分支，生成项目落在 `master`                                                    | `tools/scaffold.mjs` 只执行 `git init`；本机未配置 `init.defaultBranch`，git 使用内置默认值   | P1     |
| B2   | env 的 `VITE_APP_BASE_PATH` 未替换，README/CI 是 `/b2b/`，实际运行仍是 `/`                          | `tools/init/spa.mjs` 用 `relativePath.startsWith('.env.')` 判断，而路径是 `config/env/.env.*`   | P1     |
| B3   | 无后端绑定时 README 的交付文档根缺反引号                                                            | 生成文本为「交付文档根为当前仓库 `。」                                                       | P2     |
| B4   | OpenAPI 的鉴权 cookie 仍是骨架占位名 `__Host-spa-app-session`                                       | `mocks/openapi.yaml` 在身份替换清单里，但替换项漏了该 cookie                                  | P2     |
| B5   | 骨架工作区残留的本地 env 被复制进新项目，随后 `init-local-env` 因文件已存在而跳过                  | `skeletons/spa/config/env/.env.prod` 未入库但会被 `copySkeleton` 复制；冒烟测试因此拿到 `/`     | P2     |

### B2 影响

生成项目的 `config/env/.env.*` 全部是 `VITE_APP_BASE_PATH=/`，而 `.github/workflows/check.yml`
已经按 `/b2b/` 替换。构建产物、Router basename 与 Nginx location 会因此对不上，属于初始化后才暴露的
部署错位。

## 3. 修复设计

### 3.1 B1：默认分支固定为 main

`tools/scaffold.mjs` 在 `git init` 之后显式执行
`git symbolic-ref HEAD refs/heads/main`：

- 不依赖 git 2.28+ 的 `git init -b`；
- 不受用户全局 `init.defaultBranch` 影响；
- 仍是「只初始化与暂存、不提交」，首个提交继续交给用户。

### 3.2 B2：按文件名识别 env 并绑定 base path

`tools/init/spa.mjs` 改用 `basename(relativePath).startsWith('.env.')`，覆盖
`config/env/.env.example`、`.env.mock` 与各环境 `.env.*.example`；生成后的本地 env 从模板派生，
base path 随之一致。

### 3.3 B3/B4：README 与 OpenAPI 身份收口

- 无后端绑定时输出「交付文档根为当前仓库 `.`。」；
- 增加 `__Host-spa-app-session` → `__Host-<project-id>-session` 的替换。

### 3.4 B5：本地 env 不继承骨架工作区

`initLocalEnvironments` 调用各变体的 `init-local-env.mjs` 时追加 `--force`。生成目标是临时
staging，不存在覆盖用户文件的风险；不这么做时，骨架工作区里被 `.gitignore` 忽略的
`config/env/.env.<env>` 会先被复制，脚本看到文件已存在就跳过，旧值（包括 `/` 的 base path）
会绕过模板进入新项目。

## 4. 回归测试

`tools/check-init-smoke.mjs` 增加断言：

- SPA 生成物的 OpenAPI 不再含 `__Host-spa-app-session`，且绑定到项目 ID；
- `config/env` 下模板、mock 与三个环境文件的 `VITE_APP_BASE_PATH` 均为 `/<project-id>/`；
- 骨架残留的本地 env 不会以旧值绕过模板（`--force` 覆盖）；
- README 的无后端交付文档根为完整 Markdown；
- git 初始化后的默认分支为 `main`（使用保留 git 的 env 用例）。

## 5. 验证

```bash
node tools/materialize.mjs && git diff --exit-code -- skeletons
node tools/check-doc-links.mjs
node tools/check-toolchain.mjs
node tools/check-init-smoke.mjs
```

- 物化后 `skeletons/**` 无差异；
- 文档链接检查通过：208 个 Markdown，432 条本地链接；
- 工具链检查通过：Node 24、pnpm 12.4.1；
- 冒烟测试通过：spa、ssr、rn、monorepo、来源记录、技能契约、env、base path、暂存与默认分支；
- 真实脚手架生成临时项目后，`git symbolic-ref --short HEAD` 为 `main`，229 个文件已暂存，
  `.env.*` 的 base path 与 OpenAPI cookie 均按项目 ID 绑定；
- 对已生成的 `b2b-web` 应用同一组修正后，`pnpm quality:check` 退出码 0（100 个测试通过，
  生产构建成功）并重新暂存，未代提交。

## 6. 影响与回滚

- 之后生成的项目默认分支为 `main`，部署路径与 README/CI 一致；
- `initialize-project` 技能版本从 `1.2.0` 提到 `1.3.0`（`metadata.contract` 仍为 `1`，CLI 参数未变）；
- 已存在但尚未初始化完的项目需要手工同步，或删除后按新骨架重新生成；
- 回滚：删除 `symbolic-ref` 调用、恢复 `startsWith('.env.')`、去掉 `--force` 并删除 cookie 替换项即可，无数据迁移。

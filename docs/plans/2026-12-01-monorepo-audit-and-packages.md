# monorepo 骨架审计：编排层契约、初始化门禁、packages 消费与发布

- 日期：2026-12-01
- 状态：已实施（2026-12-01，改动清单见第 6 节；packages 消费与发布按裁定保持现状）
- 修订：v2。上一版把三处「应用自己的职责」错写成「编排层缺口」（应用的本地 env、根 check 的门禁清单、
  CI 造 env），本版撤回并改写；同时补上 fan-out 实测结果
- 范围：`skeletons/monorepo/`、`tools/init/monorepo.mjs`、`tools/scaffold.mjs`、
  `tools/check-init-smoke.mjs`、`skills/initialize-project/SKILL.md`、`rules/frontend/monorepo-workspace.md`
- 触发：session-07dae0dd 用 v1.3.7 初始化 `monorepo-cook`（`spa:b2b` + `ssr:b2c`），首轮 `pnpm check`
  以 exit 2 失败；随后对 monorepo 的门禁委派、packages 消费与发布能力做核查

---

## 0. 分层原则（先定这个，再谈问题）

三层各管各的，互相不知道对方细节：

| 层                   | 负责                                                              | 不该负责                                                           |
| -------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------ |
| 编排层（仓库根）     | 包边界、catalog、根配置布局、仓库卫生；用固定动词 fan-out         | 不枚举应用类型、不抄应用门禁、不准备应用的 env、不写应用的 CI 步骤 |
| 应用层（`apps/*`）   | 自己的 `dev` / `build` / `quality:check` / `env:init` / CI 自足性 | 不引用根级脚本；不要求根知道自己的门禁集合                         |
| 包层（`packages/*`） | 自己的构建产物、类型入口、`check`                                 | 不反向依赖 apps，不跨包深导入                                      |

编排层对应用只有一个契约：`pnpm -r --if-present run <verb>`，`verb` 是一组固定的通用名。新增应用、换应用
类型、加减门禁，都只改应用自己。

## 1. 问题清单

16 项待处理（5 个 P0 / 9 个 P1 / 2 个 P2），另有 3 条降级为说明。严重度：P0 = 初始化即失败或假绿，P1 =
能力缺失但当前不报错，P2 = 交互与文档漂移。

### O. 编排层 ↔ 应用契约（5 项）

| 编号 | 级别 | 问题                                                                                                               | 证据                                                                                                                                                          | 处理                                                                                              |
| ---- | ---- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| O1   | P0   | 应用的 `quality:check` / `check:gates` / `check:hygiene` 包脚本被 `HOISTED_SCRIPTS` 删掉，脚本文件却都还在 apps 里 | `pnpm --filter monorepo-cook-b2b run verify:push` → `Command "check:gates" not found`                                                                         | `HOISTED_SCRIPTS` 只留 `prepare`；应用 `quality:check` 保留且自包含（去掉仓库级成员）             |
| O2   | P1   | 根 `check` 写死门禁清单，而不是委派                                                                                | 根 `check` = `check:workspace && check:config && typecheck && lint && check:hygiene && test && format:check`                                                  | 改成 `check:workspace && check:config && check:hygiene && pnpm -r --if-present run quality:check` |
| O3   | P1   | 应用 `check:config` 不认 workspace 布局                                                                            | 在 `monorepo-cook/apps/b2b` 实测 exit 1：要求 `config/lint/commitlint.config.cjs`、`config/policy/repo-hygiene.json`，这两个已按设计上提到根                  | 应用检查器识别 workspace 布局（向上找根），或这两项只由根 `check:config` 管                       |
| O4   | P1   | `env:init` 没有委派路径                                                                                            | `scaffold.mjs` 的 `initLocalEnvironments()` 只扫根 `config/env` + 根 `env:init`，monorepo 两者都没有，直接 return；应用自己的 `init-local-env.mjs` 从未被调用 | 根/脚手架用 `pnpm -r --if-present run env:init <env>` 委派；技能文案同步                          |
| O5   | P1   | 应用 `build` 在干净 checkout 上不自足                                                                              | 应用 `build:prod` 走 `run-vite-with-env.mjs config/env/.env.prod`，文件缺失且未注入 `APP_ENV` 就抛错；根 CI 直接 `pnpm build`                                 | 应用侧给 CI 入口（注入 `APP_ENV=prod` 或从 example 生成），根 CI 不碰 env                         |

### R. 初始化与根级通用（8 项）

| 编号 | 级别 | 问题                                                              | 证据                                                                                                                                 | 处理                                                                                                                          |
| ---- | ---- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| R1   | P0   | 根 `.prettierignore` 缺应用生成物条目                             | 首轮 `format:check` 报 `apps/*/docs/error-codes.md`、`apps/*/THIRD_PARTY_NOTICES.md`                                                 | 根忽略文件补 `**/THIRD_PARTY_NOTICES.md`、`**/docs/error-codes.md`（Prettier 不逐层查找，应用 `format:check` 也指向这份文件） |
| R2   | P0   | 根 `.prettierignore` 缺构建产物条目                               | 模拟 `.next/chunk.js`、`out/file.js` 后根 `prettier --check .` 直接报错                                                              | 补 `**/.next`、`**/out`、`**/output`、`**/test-results`、`**/.playwright-cli`、`**/next-env.d.ts`                             |
| R3   | P0   | `.agents/init-report.json` 在 `apps` 非空时不是 Prettier 稳定输出 | `JSON.stringify(...,2)` 把数组成多行，Prettier 压回一行；`apps: []` 时无差异                                                         | 四个变体 `.prettierignore` 忽略该文件                                                                                         |
| R4   | P0   | 生成物被格式化后与生成器冲突                                      | 实测：格式化过的 `docs/error-codes.md` 让 `generate-error-codes.mjs` exit 1、`THIRD_PARTY_NOTICES.md` 让 `check-licenses.mjs` exit 1 | 生成物只走 `error-codes:table` / `licenses:notice`；根 `lint-staged` 的 `prettier --write` 也要被 R1 的忽略规则挡住           |
| R5   | P1   | 根 `.gitignore` 缺 `.next/`、`out/`、`output/`                    | 根 `.gitignore` 只有 `node_modules/`、`dist/`、`coverage/`、`*.tsbuildinfo`、env                                                     | 二选一：根补通用模式，或保留应用自己的 `.gitignore`（git 天然分层，被 strip 才是问题）                                        |
| R6   | P2   | 初始化脚本打印即将被重命名的临时目录                              | 输出「完成：`…monorepo-cook.tmp-2965`」「下一步：cd `…tmp-2965` && pnpm install && pnpm check`」                                     | 被脚手架调用（`--no-install`）时不打印，或改指向正式目录                                                                      |
| R7   | P2   | 技能文案与 monorepo 实际命令不符                                  | `SKILL.md` 第 5、6 步写 `pnpm quality:check`（monorepo 根没有）、称自动生成各环境本地 env                                            | 按变体写命令；env 改为「委派到各应用」；退出码 2 的修复指引同步                                                               |
| R8   | P2   | 自检覆盖不到上述问题                                              | `check-init-smoke.mjs` 用 `--no-install --skip-check`，monorepo 分支只做结构性断言                                                   | 补「根 `.prettierignore` 覆盖生成物」「`init-report.json` 通过 prettier」两条断言                                             |

### P. packages 消费（4 项）

| 编号 | 级别 | 问题                               | 证据                                                                                         | 处理                                                     |
| ---- | ---- | ---------------------------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| P1   | P1   | 共享包只有源码，没有编译产物       | `exports` 指向 `./src/*.ts(x)`；`tsconfig.base` 是 `noEmit: true`；三个包都没有 `build` 脚本 | 改为 dist 消费（第 3 节）                                |
| P2   | P1   | 包边界从未被真实消费               | `apps/*/src` 里零 `@repo/*` 引用，应用也没声明这些依赖                                       | 至少接一条真实共享代码做活体样本                         |
| P3   | P1   | SSR 侧能否编译 workspace TS 未验证 | `next.config.ts` 没有 `transpilePackages`                                                    | 走 dist 后自然消失（dist 是 JS）                         |
| P4   | P2   | 样式与静态资源没有发布路径         | `tsc` 只出 JS 与 `.d.ts`                                                                     | `ui` 需要 CSS 时改 vite lib / tsup，或在 build 里加 copy |

### D. 发布（1 项）

| 编号 | 级别 | 问题                  | 证据                                                                                                                                             | 处理                               |
| ---- | ---- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------- |
| D1   | P1   | packages 当前不可发布 | `pnpm pack @repo/types` 只产出 `package.json` + `src/index.ts` + `tsconfig.json`；仍 `private: true`、`version 0.0.0`、无 `main`/`types`/`files` | 与 dist 改造同批；发布能力另开开关 |

### 降级为说明（不再算缺陷）

- **应用独立部署**：每 app 自带 `release.json`、`build:release`、`deploy.sh`、独立 entry-link，本来就能独立
  出包；根一条 CI fan-out 是对的，按 app 触发只是优化。
- **changesets / 版本流程**：现在没有也不该有，等真有第二个消费方再开。
- **`workspace:` / `catalog:` 阻塞发布**：已实测排除，`pnpm pack` 会重写成具体版本。

## 2. 编排层契约（目标形态）

```jsonc
// 仓库根 package.json
{
  "dev": "pnpm -r --parallel --if-present dev",
  "build": "pnpm -r --if-present build",
  "typecheck": "pnpm -r --if-present typecheck",
  "lint": "pnpm -r --if-present lint",
  "test": "pnpm -r --if-present test",
  "format:check": "pnpm -r --if-present format:check && prettier --check .",

  // 仓库级（编排层独有）
  "check:workspace": "node scripts/check-workspace.mjs",
  "check:config": "node scripts/check-config-layout.mjs",
  "check:hygiene": "node scripts/check-repo-hygiene.mjs --tracked",

  // 委派：不列举任何应用门禁
  "check": "pnpm check:workspace && pnpm check:config && pnpm check:hygiene && pnpm -r --if-present run quality:check",
  "verify:push": "pnpm check",
  "verify:push:changed": "pnpm check:workspace && pnpm check:config && pnpm check:hygiene",
}
```

应用侧契约：`quality:check` 自包含（只调自己的脚本，不引用根脚本），`dev` / `build` / `env:init` /
`typecheck` / `lint` / `test` / `format:check` 各自实现，CI 所需的环境准备由 `build` 自己承担。

**fan-out 实测**（`monorepo-cook/apps/b2b`，直接跑应用脚本）：

| 应用脚本                                                                                                     | 结果                                                 |
| ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| `check:logs` / `check:i18n` / `check:ui` / `check:reuse` / `check:security` / `check:seo` / `check:contract` | exit 0，可以直接委派                                 |
| `check:config`                                                                                               | exit 1，要求已上提到根的两个配置文件（O3）           |
| `check:error-codes` / `check:licenses`                                                                       | exit 1，生成物被格式化过（R4）                       |
| `check:architecture`                                                                                         | 未能判定（本次沙箱写不了 `node_modules/.vite-temp`） |

结论：委派这条路是通的，卡点只有「被删掉的包脚本」和「不认识 workspace 的应用检查器」两处，不需要在根上
抄门禁清单。

## 3. packages 在 development / production 下现在怎么用

**现在没有两套模式，只有一套「消费方构建器直接编译源码」。**

- `exports` 指向 `./src/**`，包没有 `build` 脚本，`tsconfig.base` 是 `noEmit: true`，根 `pnpm build`
  因 `--if-present` 跳过它们；
- development 与 production 的差别只在应用侧构建器（Vite / Turbopack），包这一层零差异；
- 这条链路目前是空的：`apps/*/src` 零 `@repo/*` 引用，应用也没声明依赖。

隐患是 P3：同一份 TS，Vite 能吃、Next 未必，一旦表现不同就是「开发能跑、SSR 构建挂」的隐性分叉。

**建议统一到编译产物**，dev 也读 dist：

```jsonc
// packages/*/package.json
{
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": { ".": { "types": "./dist/index.d.ts", "default": "./dist/index.js" } },
  "files": ["dist"],
  "scripts": {
    "build": "tsc -p tsconfig.build.json",
    "dev": "tsc -p tsconfig.build.json --watch --preserveWatchOutput",
    "typecheck": "tsc -p tsconfig.build.json --noEmit",
    "prepublishOnly": "pnpm build",
  },
}
```

`tsconfig.build.json` 继承本包 `tsconfig.json`，覆盖 `noEmit: false`、`declaration`、`declarationMap`、
`sourceMap`、`outDir: dist`、`rootDir: src`。根上补 `build:packages`，`predev` / `precheck` 前置一次。

规则要同步写明：`exports` 一律指向 dist、types 也读 dist、包内相对引用带 `.js` 扩展名、应用引用共享包必须
声明 `workspace:*`。

代价：冷启动多一步；`tsc --watch` 必须常驻，挂了会出现「改了包没生效」的假象；`check` 也要先构建包；
`ui` 引入 CSS 后要换出包工具。

## 4. 独立发布

- **apps**：本来就能独立构建与部署（各自 `release.json`、`build:release`、`deploy.sh`、独立 entry-link）。
  一条根 CI 委派下去就是正确形态，不需要按 app 拆流水线。
- **packages**：现在不能发布，四个硬阻塞（`private: true`、`version 0.0.0`、`exports` 指向 src、无
  `main`/`types`/`files`）。要开的最小链路：dist 构建 → 去 private + 真实 scope + 私服 registry →
  `files` + `prepublishOnly` → changesets → tag 触发。
- 建议本次只做 dist 消费，不启发布：薄 monorepo、第二个消费方出现前不拆包是既有口径。

## 5. 决策点

1. 应用聚合脚本的动词：统一叫 `check`，还是沿用派生项目既有的 `quality:check`？我建议沿用
   `quality:check`，根 `check` 委派它，少改文档与技能。
2. `check:gates` / `check:hygiene` 这类「看起来像仓库级、其实是应用自己的」脚本：保留在应用内（各自
   `scripts/verify-gates.mjs`、`check-repo-hygiene.mjs` 都在），还是只留根？我建议前者，应用自包含。
3. `packages/ui` 样式：现在裸 `tsc`，引入 CSS 再换 vite lib，还是现在换？

## 6. 实施顺序

1. P0：R1–R4（根忽略清单、`init-report`、生成物还原口径）→ 重新初始化 monorepo 验证零手工通过。
2. P0：O1（`HOISTED_SCRIPTS` 只留 `prepare`，应用 `quality:check` 自包含）→ 验证 `pnpm --filter … run
quality:check` 可用。
3. P1：O2、O3、O4、O5（根 `check` 改委派、应用检查器认 workspace、env 委派、应用 build 自足）。
4. P1：R5–R8（忽略、提示、技能文案、自检断言）。
5. P1：P1–P3 与 D1（dist 消费改造），至少让一个 app 真实引用 `@repo/types` 与 `@repo/ui`。
6. P2：P4（样式方案）。

## 7. 验证

```bash
# 骨架仓库自检
node tools/materialize.mjs && git diff --exit-code
node tools/check-source-format.mjs
node tools/check-doc-links.mjs
node tools/check-init-smoke.mjs
node tools/check-sync-upgrade-smoke.mjs
```

```bash
# 重新初始化一个 monorepo 后（期望全程零手工、根不列举应用门禁）
pnpm check                                  # exit 0，且日志里能看到各应用 quality:check 的输出
pnpm build && pnpm check                    # exit 0（构建产物不进 format:check）
pnpm --filter <app> run quality:check       # 应用自包含，可直接单独跑
pnpm --filter <app> run env:init dev        # 应用自己的 env 生成
```

## 6. 实施记录（2026-12-01）

按「编排层只委派、应用自包含」落地。

### 6.1 编排层契约（O1、O2、O5）

- `skeletons/monorepo/package.json`：`check` 改为
  `check:workspace && check:config && check:hygiene && format:check && pnpm -r --if-present run quality:check`；
  新增两个纯委派脚本 `env:init`、`licenses:notice`。
- `skeletons/monorepo/scripts/check-workspace.mjs`：新增契约断言——应用必须有 `quality:check`；根 `check`
  必须含 `-r --if-present run quality:check`；根 `env:init` 必须委派；根必须有 `licenses:notice`。
- `tools/init/monorepo.mjs`：`HOISTED_SCRIPTS` 只保留 `prepare`，不再删应用的 `quality:check` /
  `check:gates` / `check:hygiene`；新增 `--no-next-step`，被脚手架调用时不再打印临时目录与「下一步」。
- `skeletons/monorepo/.github/workflows/ci.yml`：由多步列举改为 `pnpm install` + `pnpm check`。

### 6.2 应用侧自包含（O3、O4、O5）

- `tools/project/scripts/check-config-layout.mjs`：识别 workspace 根，`config/lint/commitlint.config.cjs`
  与 `config/policy/repo-hygiene.json` 允许由根持有。
- `tools/project/scripts/verify-gates.mjs`：`.nvmrc`、`.husky/*`、`repo-hygiene.json` 在应用内缺失时回退到
  workspace 根；monorepo 应用跳过两条 hook 内容检查（hook 由根持有，推送时由根 `pnpm check` 覆盖）。
- `tools/project/scripts/init-local-env.mjs`、`skeletons/rn/scripts/init-local-env.mjs`：支持不带参数生成该
  应用的全部环境；修掉 `--force` 被当成环境名的问题。
- `skeletons/spa/scripts/run-vite-with-env.mjs`、`skeletons/ssr/scripts/run-next-with-env.mjs`：CI 缺
  `.env.<env>` 时回退到同名 `.example`，本地仍不静默回退。

### 6.3 初始化与根级通用（R1–R8）

- `skeletons/monorepo/.prettierignore`：补生成物（`**/THIRD_PARTY_NOTICES.md`、`**/docs/error-codes.md`、
  `.agents/init-report.json`）与构建产物忽略。
- `skeletons/monorepo/.gitignore`：补应用构建产物，并修正 `.env.*` 把应用 env 模板一并忽略的问题
  （补 `!.env.mock`、`!.env.*.example`）。
- 四个变体 `.prettierignore`：加 `.agents/init-report.json`。
- `tools/scaffold.mjs`：env 生成改为「单应用跑自己的脚本 / monorepo 委派 `pnpm -r --if-present run env:init`」；
  新增 `refreshDependencyNotices()`，monorepo 安装后委派 `pnpm -r --if-present run licenses:notice`——模板不带
  lockfile，实际装到的版本会让提交的 notices 过期。
- `tools/check-init-smoke.mjs`：monorepo 分支新增委派契约、忽略清单、env 模板例外、应用 `quality:check` 保留、
  应用 `check:config` 在 workspace 下通过等断言。
- `skills/initialize-project/SKILL.md`、`references/monorepo.md`：检查命令按变体区分（单应用
  `pnpm quality:check`，monorepo `pnpm check`），env 口径改为委派。
- `rules/frontend/monorepo-workspace.md`：新增 Orchestration Contract 一节，并写明共享包当前是
  「目标构建器直接消费」而非 dist。

### 6.4 未做（按裁定保留）

- packages 继续 src 直连：不做 dist 消费、不做独立发布链路（P1–P4、D1、D2 保持待办）。
- 不按 app 拆分流水线：apps 独立部署本来成立，根一条 `pnpm check` 委派即可。

### 6.5 验证结果（2026-12-01）

仓库自检：

- `node tools/materialize.mjs` 幂等（再跑一次 `git diff` 哈希不变）
- `node tools/check-source-format.mjs` 通过（prettier 3.9.6，9 个源路径 + 4 个变体）
- `node tools/check-doc-links.mjs` 通过（216 个 Markdown、434 条本地链接）
- `node tools/check-toolchain.mjs` 通过
- `node tools/check-init-smoke.mjs` 通过（spa、ssr、rn、monorepo、来源记录、技能契约、env、base path、暂存与默认分支）
- `node tools/check-sync-upgrade-smoke.mjs` 通过

真实 monorepo 初始化（干净目录，含 `pnpm install` 与全量检查，`scaffold` 退出码 0）：

- 委派日志：`apps/web env:init` 与 `apps/site env:init` 各生成 3 个本地 env；`licenses:notice` 由各应用重写
  `THIRD_PARTY_NOTICES.md`；`apps/* quality:check` 并行跑完。
- `pnpm check` 全绿：workspace 校验、根配置布局、仓库卫生、格式，以及两个应用的完整门禁
  （含 `build:prod` 与 `check:sri`）。
- 结束后 548 个文件已暂存、分支 `main`、无提交（首个提交留给使用者）。

过程中被真实验证揪出的额外问题（已一并修掉）：

- 根 `.gitignore` 的 `.env.*` 把 `apps/*/config/env` 的模板一并忽略，应用 `env:init` 会找不到模板。
- 骨架工作区里遗留的本地 `.env.prod` 会跟着复制进派生项目，且委派生成不会覆盖它，导致 SSR 构建读到
  `SESSION_COOKIE_NAME=ssr_app_auth` 占位值而失败。
- monorepo 模板不带 lockfile，初始化解析出的依赖版本与本应用提交的 `THIRD_PARTY_NOTICES.md` 不一致，
  `check:licenses` 必失败。
- 应用的 `check-repo-hygiene.mjs` 只读本地策略文件，策略文件上提到根后所有 env 变量都判「不在白名单」。

# 根目录配置收口：统一到 `config/`

- 日期：2026-11-30
- 状态：已实施（2026-11-30；按下方「实施口径」落地，与初稿建议的差异见第 10 节）
- 范围：`skeletons/{spa,ssr,rn,monorepo}`、`tools/**`、`rules/**`、`skills/**`
- 触发：新初始化项目根目录堆积 20+ 个配置/说明文件（见截图项目 `b2b`），需要在骨架层面统一收口

## 实施口径（最终）

- ESLint 与 Prettier 按评审结论**留在根目录**：`eslint.config.{js,mjs}` 与 `.prettierrc.json` /
  `.prettierignore` 不迁移；其余可下沉配置全部进 `config/`。
- RN 的 `env/` 统一并入 `config/env/`。
- 不提供派生项目迁移脚本；测试项目直接重新初始化。
- 最终根级文件数：SPA 13、SSR 14、RN 14、monorepo 10。
- 新增 `scripts/check-config-layout.mjs`，以 `pnpm check:config` 接入 `quality:check` / `check` 与
  `verify:push`。

## 0. 结论

1. 目标不是「所有文件都进 `config/`」，而是「能显式指定路径的进 `config/`，工具硬编码的留根，留根必须
   有书面理由并被门禁锁住」。一刀切会把 Next.js、Expo、Prettier 这类「按文件向上查找」的工具改成静默
   失效。
2. 推荐形态：`config/{env,lint,typescript,build,test,policy,deploy}`，根目录只留 11/13/12/8 个文件
   （初稿口径；ESLint/Prettier 最终留根后为 13/14/13/10，见「实施口径」）。
3. 值得特别说明的三个选择：
   - **Prettier 配置写进 `package.json#prettier`**，不单独放 `config/`。Prettier 按被格式化文件向上
     查找配置，放到 `config/lint/` 后编辑器和 monorepo 子包会静默退回默认值（printWidth 80、双引号），
     而 `--check` 未必能第一时间发现。
   - **ESLint 下沉**，所有调用点显式 `--config`。ESLint 找不到配置是硬失败，不会静默降级；`--config`
     下 `files`/`ignores` 相对 cwd（已实测），迁移不会改变匹配语义。
   - **SPA 根 `tsconfig.json` 只留 5 行 `references` 入口**；`tsconfig.app.json`/`tsconfig.node.json`
     下沉到 `config/typescript/`。TS 语言服务从源文件向上找 `tsconfig.json`，没有根入口编辑器会丢项目。
4. 新增 `check-config-layout.mjs` 门禁，防回潮；SPA 先试点，随后 SSR、RN、monorepo；最后统一文档并
   打 minor tag。已初始化的派生项目走迁移脚本（可延后到 Phase 6）。

## 1. 现状

### 1.1 四变体根目录构成

数字为 `git ls-files skeletons/<variant>` 的根级文件数，不含生成物与 `node_modules`：

| 变体       | 根级文件 | 根级目录 | 典型根文件                                                                                                                 |
| ---------- | -------- | -------- | -------------------------------------------------------------------------------------------------------------------------- |
| `spa`      | 29       | 9        | 5 个 `.env.*`、4 个策略 JSON、3 个 `tsconfig*`、`vite/vitest/playwright/eslint/commitlint` 配置、`a11y.html`、`index.html` |
| `ssr`      | 28       | 9        | 同 SPA，另有 `next.config.ts`、`ecosystem.config.cjs`、`pnpm-workspace.yaml`、`tsconfig.build.json`                        |
| `rn`       | 17       | 9        | `app.json`、`eas.json`、`babel.config.js`、`jest.config.js`、`eslint.config.mjs`、`.repo-gates.json`、`env/`               |
| `monorepo` | 13       | 8        | `eslint.config.mjs`、`commitlint.config.cjs`、`tsconfig.base.json`、`.prettierrc.json`、`.repo-hygiene.json`               |

截图中的 `b2b` 就是 SPA 初始化后的典型形态：`.agents`、`.github`、`.husky` 之外，还有 20 个散落的
配置/说明文件与 6 个点文件。

### 1.2 混杂的不是「文件多」，是五类东西混在一起

| 类别         | 例子                                                                                            | 合理的家                      |
| ------------ | ----------------------------------------------------------------------------------------------- | ----------------------------- |
| 工具配置     | `vite.config.ts`、`vitest.config.ts`、`playwright.config.ts`                                    | `config/build`、`config/test` |
| 规范/策略    | `.license-policy.json`、`.security-allowlist.json`、`.sri-allowlist.json`、`.repo-hygiene.json` | `config/policy`               |
| 环境模板     | `.env.example`、`.env.mock`、`.env.*.example`                                                   | `config/env`                  |
| 工具发现入口 | `tsconfig.json`、`eslint.config.js`、`next.config.ts`、`app.json`                               | 工具允许则下沉，否则留根      |
| 项目说明     | `README.md`、`AGENTS.md`、`THIRD_PARTY_NOTICES.md`                                              | 留根（生态约定）              |

### 1.3 工具约束（决定「能不能搬」）

| 工具                       | 外部配置机制                                                 | 相对路径基准                                                                 | 结论                   |
| -------------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------- | ---------------------- |
| ESLint 10                  | `--config`                                                   | 用 `--config` 时 `files`/`ignores` 相对 **cwd**（本机实测：`dist` 仍被忽略） | 下沉                   |
| Prettier 3                 | `package.json#prettier`、`--config`、`--ignore-path`         | 配置按被格式化文件向上查找；ignore 模式相对 **cwd**（本机实测）              | 配置进 `package.json`  |
| Vite                       | `--config`                                                   | `root` 默认 cwd；config 内 `alias`/`envDir` 相对 config 文件或 root，需显式  | 下沉                   |
| Vitest                     | `--config`                                                   | `root` 默认 cwd；`setupFiles` 相对 root（Phase 0 复核）                      | 下沉                   |
| Playwright                 | `--config`                                                   | `testDir` 相对 **配置文件**；`webServer.cwd` 默认配置文件目录                | 下沉 + 显式回指        |
| TypeScript                 | `tsc -b <path>`                                              | `include`/`paths`/`tsBuildInfoFile` 相对 **配置文件**                        | 片段下沉，根留入口     |
| Jest                       | `--config`                                                   | `rootDir` 默认 **配置文件目录**                                              | 下沉 + `rootDir: '..'` |
| commitlint                 | `-g, --config`（本机 `--help` 实测）                         | 配置路径显式                                                                 | 下沉                   |
| Next.js                    | 只读根 `next.config.*`；根 `tsconfig.json`                   | —                                                                            | 留根                   |
| Expo / Metro               | 根 `app.json`/`eas.json`/`babel.config.js`/`tsconfig.json`   | —                                                                            | 留根                   |
| pnpm / nvm / husky         | 根 `pnpm-workspace.yaml`/`pnpm-lock.yaml`/`.nvmrc`/`.husky/` | —                                                                            | 留根                   |
| editorconfig / .gitignore  | 固定位置，编辑器与 git 自动发现                              | —                                                                            | 留根                   |
| Vite 入口                  | `index.html` 必须是 Vite `root` 下的入口                     | —                                                                            | 留根                   |
| PM2 `ecosystem.config.cjs` | `pm2 start <path>`                                           | 发布包里仍复制到 dist 根，`__dirname` 语义不变                               | 可下沉                 |

## 2. 分类原则与目标结构

### 2.1 三类判定

- **M（Move）**：工具有官方外部配置入口，且调用点可统一改。下沉到 `config/`，所有脚本显式传参。
- **S（Shim）**：工具有「从源文件向上发现」的机制，但允许根入口引用。根只留 1 个极薄入口，内容在
  `config/`。本次只有 SPA 的根 `tsconfig.json` 属于这一类；SSR/RN 的根 `tsconfig.json` 是
  Next/Expo 的硬约束（K），内容仍留在根。
- **K（Keep）**：工具硬编码、生态约定、或搬了会静默失效。留根，并在 `config/README.md` 写明理由。

判定规则（写进 `config/README.md`）：**有官方 `--config` 且失败是硬失败 → M；只能向上发现且搬走会
静默降级 → K；两者之间用根入口 → S。**

### 2.2 目标结构

四个变体共用同一套 `config/` 语义，只按变体裁剪子目录：

```text
config/
  README.md                 # 哪些能改、哪些必须留根、如何新增配置
  env/                      # 环境模板；git 只提交 *.example 与 .env.mock
    .env.example
    .env.mock
    .env.dev.example
    .env.test.example
    .env.prod.example
  lint/
    eslint.config.js        # SPA/SSR
    eslint.config.mjs       # RN/monorepo（沿用生态文件名）
    commitlint.config.cjs   # SPA/SSR/monorepo
  typescript/
    tsconfig.app.json       # SPA
    tsconfig.node.json      # SPA
    tsconfig.base.json      # monorepo
    tsconfig.build.json     # SSR（Next 生产类型检查）
  build/
    vite.config.ts          # SPA（monorepo 各 app 自带）
  test/
    vitest.config.ts        # SPA/SSR
    playwright.config.ts    # SPA/SSR
    jest.config.js          # RN
  policy/
    license-policy.json
    security-allowlist.json
    sri-allowlist.json
    repo-hygiene.json
    repo-gates.json         # RN
  deploy/
    ecosystem.config.cjs    # SSR
```

目标根目录（`M` 下沉后剩下的）：

```text
spa:      package.json  pnpm-lock.yaml  index.html  tsconfig.json  .nvmrc  .editorconfig
          .gitignore  .prettierignore  README.md  AGENTS.md  THIRD_PARTY_NOTICES.md
          + .github/ .husky/ .vscode/ config/ docs/ e2e/ mocks/ public/ scripts/ src/

ssr:      package.json  pnpm-lock.yaml  pnpm-workspace.yaml  next.config.ts  next-env.d.ts
          tsconfig.json  .nvmrc  .editorconfig  .gitignore  .prettierignore  README.md
          AGENTS.md  THIRD_PARTY_NOTICES.md + 同上目录（无 index.html/public 可选）

rn:       package.json  pnpm-lock.yaml  pnpm-workspace.yaml  app.json  eas.json
          babel.config.js  tsconfig.json  .nvmrc  .gitignore  .prettierignore  README.md
          AGENTS.md + .github/ .husky/ .vscode/ config/ docs/ app/ assets/ scripts/ src/

monorepo: package.json  pnpm-workspace.yaml  .nvmrc  .editorconfig  .gitignore
          .prettierignore  README.md  AGENTS.md + .github/ .husky/ config/ apps/ packages/
          scripts/ src/ docs/
```

> `pnpm-lock.yaml` 在 monorepo 骨架里被根 `.gitignore` 忽略（每个派生项目自己生成），所以不计入。

## 3. 迁移映射

### 3.1 SPA：18 个文件下沉

| 现路径                     | 新路径                                  | 机制 / 命令变化                                               | 风险 |
| -------------------------- | --------------------------------------- | ------------------------------------------------------------- | ---- |
| `.env.example` 等 5 个     | `config/env/` 同名                      | `node --env-file=`、Vite `envDir`、`env:init`                 | 中   |
| `.license-policy.json`     | `config/policy/license-policy.json`     | `check-licenses.mjs` 常量                                     | 低   |
| `.security-allowlist.json` | `config/policy/security-allowlist.json` | `check-security.mjs` 常量                                     | 低   |
| `.sri-allowlist.json`      | `config/policy/sri-allowlist.json`      | `check-sri.mjs` 常量与 CLI 默认值                             | 低   |
| `.repo-hygiene.json`       | `config/policy/repo-hygiene.json`       | `check-repo-hygiene.mjs` 常量 + `materialize.mjs` 产物路径    | 低   |
| `eslint.config.js`         | `config/lint/eslint.config.js`          | `eslint --config`；lint-staged；IDE `overrideConfigFile`      | 中   |
| `.prettierrc.json`         | `package.json#prettier`                 | 无 flag；编辑器与子目录仍能向上发现                           | 低   |
| `vite.config.ts`           | `config/build/vite.config.ts`           | `vite --config`；alias 改 `../src`                            | 中   |
| `vitest.config.ts`         | `config/test/vitest.config.ts`          | `vitest --config`；根显式 `root`；alias 改 `../src`           | 中   |
| `playwright.config.ts`     | `config/test/playwright.config.ts`      | `playwright test --config`；`testDir` 改 `../e2e`、`cwd` 回根 | 中   |
| `tsconfig.app.json`        | `config/typescript/tsconfig.app.json`   | `include/paths/tsBuildInfoFile` 改 `../../`                   | 中   |
| `tsconfig.node.json`       | `config/typescript/tsconfig.node.json`  | 同上                                                          | 中   |
| `commitlint.config.cjs`    | `config/lint/commitlint.config.cjs`     | `commitlint --config`（commit-msg hook）                      | 低   |
| `a11y.html`                | `e2e/a11y/fixture.html`                 | `page.goto('/e2e/a11y/fixture.html')`；Vite dev 直接托管      | 低   |
| `tsconfig.json`            | 保留，缩成 5 行 `references`            | `tsc -b` 不变                                                 | 低   |

保留根：`package.json`、`pnpm-lock.yaml`、`index.html`、`tsconfig.json`、`.nvmrc`、`.editorconfig`、
`.gitignore`、`.prettierignore`、`README.md`、`AGENTS.md`、`THIRD_PARTY_NOTICES.md`。

### 3.2 SSR：15 个文件下沉，2 个根文件不动

与 SPA 相同的 5 个 env、4 个策略 JSON、ESLint、Vitest、Playwright、commitlint、`.prettierrc.json`
一致；差异项：

| 现路径                 | 新路径                                  | 说明                                                                      |
| ---------------------- | --------------------------------------- | ------------------------------------------------------------------------- |
| `ecosystem.config.cjs` | `config/deploy/ecosystem.config.cjs`    | `package-pm2-dist.mjs` 复制源改路径；dist 内仍叫原名、仍在根              |
| `tsconfig.build.json`  | `config/typescript/tsconfig.build.json` | `extends` 改 `../../tsconfig.json`；Next `typescript.tsconfigPath` 指过去 |
| `next.config.ts`       | 保留根                                  | Next 只读根配置，不提供外部路径                                           |
| `tsconfig.json`        | 保留根                                  | Next 类型检查与 Next 自动改写都依赖根 `tsconfig.json`                     |

### 3.3 RN：5 个文件下沉 + `env/` 改名为 `config/env/`

| 现路径               | 新路径                            | 说明                                                            |
| -------------------- | --------------------------------- | --------------------------------------------------------------- |
| `env/`               | `config/env/`                     | `--env-file=config/env/.env.*`；`init-local-env.mjs` 的目录常量 |
| `eslint.config.mjs`  | `config/lint/eslint.config.mjs`   | `eslint --config`；IDE `overrideConfigFile`                     |
| `.prettierrc.json`   | `package.json#prettier`           | 无 flag                                                         |
| `jest.config.js`     | `config/test/jest.config.js`      | `jest --config`；必须显式 `rootDir: '..'`                       |
| `.repo-gates.json`   | `config/policy/repo-gates.json`   | `verify-gates.mjs` 的 `readJson` 路径                           |
| `.repo-hygiene.json` | `config/policy/repo-hygiene.json` | 同 SPA                                                          |

保留根：`app.json`、`eas.json`、`babel.config.js`、`tsconfig.json`（Expo 会读写/补齐 include）、
`package.json`、lockfile、`pnpm-workspace.yaml`。

### 3.4 monorepo：5 个文件下沉，保持子包继承

| 现路径                  | 新路径                                 | 说明                                                                                       |
| ----------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------ |
| `eslint.config.mjs`     | `config/lint/eslint.config.mjs`        | 各 app 的 `eslint.config.mjs` 改成 `import ... from '../../config/lint/eslint.config.mjs'` |
| `commitlint.config.cjs` | `config/lint/commitlint.config.cjs`    | `.husky/commit-msg` 传 `--config`                                                          |
| `tsconfig.base.json`    | `config/typescript/tsconfig.base.json` | 各 app `extends: '../../config/typescript/tsconfig.base.json'`                             |
| `.prettierrc.json`      | `package.json#prettier`                | 子包向上找到根 `package.json`，`prettier --write .` 行为不变                               |
| `.repo-hygiene.json`    | `config/policy/repo-hygiene.json`      | 同 SPA                                                                                     |

`apps/*` 自己的 `config/` 保持原样（vite/vitest/tsconfig 片段都在各自 app 根下的 `config/`），
workspace 根只提供共享 lint/ts base 与策略。

## 4. 连带改动清单

### 4.1 骨架 `package.json`：所有调用点显式传参

以 SPA 为例（SSR 把 `run-vite-with-env` 换成 `run-next-with-env`、把 `vite` 相关项去掉即可）：

```jsonc
{
  "scripts": {
    "dev:dev": "vite --config config/build/vite.config.ts --host 127.0.0.1 --mode dev",
    "dev:test": "vite --config config/build/vite.config.ts --host 127.0.0.1 --mode test",
    "dev:mock": "concurrently -k -n mock,vite -c magenta,green \"pnpm mock:dev\" \"node --env-file=config/env/.env.mock scripts/start-vite-mock.mjs\"",
    "mock:dev": "node --env-file=config/env/.env.mock scripts/start-prism-mock.mjs",
    "preview": "vite preview --config config/build/vite.config.ts",
    "build:dev": "pnpm typecheck && node scripts/run-vite-with-env.mjs config/env/.env.dev build --mode dev",
    "build:test": "pnpm typecheck && node scripts/run-vite-with-env.mjs config/env/.env.test build --mode test",
    "build:prod": "pnpm typecheck && node scripts/run-vite-with-env.mjs config/env/.env.prod build --mode prod && node scripts/check-licenses.mjs --emit dist/THIRD_PARTY_NOTICES.md",
    "lint": "eslint . --config config/lint/eslint.config.js --max-warnings=0",
    "test": "vitest run --config config/test/vitest.config.ts",
    "test:watch": "vitest --config config/test/vitest.config.ts",
    "test:coverage": "vitest run --config config/test/vitest.config.ts --coverage",
    "test:architecture": "vitest run --config config/test/vitest.config.ts src/test/architecture",
    "check:architecture": "vitest run --config config/test/vitest.config.ts src/test/architecture",
    "check:architecture:full": "vitest run --config config/test/vitest.config.ts src/test/architecture",
    "test:a11y": "playwright test --config config/test/playwright.config.ts",
    "typecheck": "tsc -b --pretty false",
  },
  "lint-staged": {
    "*.{js,mjs,cjs,ts,mts,cts,tsx}": ["eslint --fix --config config/lint/eslint.config.js", "prettier --write"],
    "*.{css,html,json,md,yaml,yml}": ["prettier --write"],
  },
}
```

`start-vite-mock.mjs` 里 `spawn('pnpm', ['exec','vite', ...])` 也要补 `--config config/build/vite.config.ts`；
这是最容易漏的一处（漏了会静默用 Vite 默认配置，丢 base/proxy/version.json）。同理，**所有** Vitest
入口（`test`、`test:watch`、`test:coverage`、`test:architecture`、`check:architecture`、
`check:architecture:full`）都要带 `--config`，漏一个就会出现「两套测试配置」。

### 4.2 hooks / CI / gitignore / 编辑器

| 位置                                     | 改动                                                                                                                 |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `.husky/commit-msg`                      | `pnpm exec commitlint --config config/lint/commitlint.config.cjs --edit "$1"`                                        |
| `.github/workflows/check.yml`（SPA/SSR） | `cat > config/env/.env.prod`（原来写根 `.env.prod`）                                                                 |
| `.gitignore`                             | 现有 `.env` / `.env.*` / `!.env.*.example` 是「任意层级」匹配，迁到 `config/env/` 仍生效；建议加注释说明，不必改规则 |
| `.vscode/settings.json`（新增）          | `eslint.options.overrideConfigFile` 指向 `config/lint/eslint.config.*`；推荐 ESLint、Prettier 扩展                   |
| `config/README.md`（新增）               | 目录约定、根保留清单与理由、新增配置的判定规则                                                                       |

> Prettier 配置进 `package.json` 后，`prettier --check .` 与编辑器都不需要 `--config`；`.prettierignore`
> 保持在根，避免编辑器「格式化并保存」时误格式化 `docs/rules/`、`THIRD_PARTY_NOTICES.md`。

### 4.3 门禁脚本：路径常量

| 文件（源在 `tools/project/scripts/`） | 行      | 改动                                                                     |
| ------------------------------------- | ------- | ------------------------------------------------------------------------ |
| `check-licenses.mjs`                  | 23      | `POLICY_PATH = 'config/policy/license-policy.json'`                      |
| `check-security.mjs`                  | 28      | `ALLOWLIST_PATH = 'config/policy/security-allowlist.json'`               |
| `check-sri.mjs`                       | 24      | `DEFAULT_ALLOWLIST = 'config/policy/sri-allowlist.json'`                 |
| `check-repo-hygiene.mjs`              | 16      | `CONFIG_PATH = 'config/policy/repo-hygiene.json'`                        |
| `verify-gates.mjs`                    | 159     | `.repo-hygiene.json` 存在性 → 新路径                                     |
| `verify-gates.mjs`                    | 200     | ESLint 发现列表 → `config/lint/eslint.config.{js,mjs}`                   |
| `verify-gates.mjs`                    | 184     | RN `.repo-gates.json` → `config/policy/repo-gates.json`                  |
| `check-logging.mjs`                   | 132     | SPA 分支读取 `config/build/vite.config.ts`                               |
| `init-local-env.mjs`                  | 21-22   | 目录常量 `config/env`                                                    |
| `run-vite-with-env.mjs`               | 5-7     | `inferAppEnvFromFile` 先 `basename()` 再匹配（否则带目录的路径识别失败） |
| `run-next-with-env.mjs`（SSR）        | 38-40   | 同上                                                                     |
| `check-workspace.mjs`（monorepo）     | 195-224 | 根级剥离清单、ESLint/tsconfig 继承断言改新路径                           |

### 4.4 架构测试与 e2e

| 文件                                                           | 改动                                                                |
| -------------------------------------------------------------- | ------------------------------------------------------------------- |
| `skeletons/spa/src/test/architecture/deployment.test.ts`       | `readProjectFile('vite.config.ts')` → `config/build/vite.config.ts` |
| `shared-assets/src/test/architecture/logging-boundary.test.ts` | `vite.config.ts` / `ecosystem.config.cjs` 路径                      |
| `skeletons/spa/e2e/a11y/components.a11y.ts`                    | `goto('/a11y.html')` → `goto('/e2e/a11y/fixture.html')`             |

> `logging-boundary.test.ts` 是 `shared-assets/` 的产物源，必须改源再 `materialize`，不能只改 skeleton 副本。
> `src/test/a11y/harness-coverage.test.ts` 里的失败文案「只允许被 a11y.html 引用」也要改成
> `e2e/a11y/fixture.html`，避免测试说明与事实漂移。

### 4.5 `tools/`：物化、初始化、冒烟

| 文件                         | 位置         | 改动                                                                                                                                                                                                           |
| ---------------------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tools/materialize.mjs`      | 313          | `repo-hygiene.json` 目标从 `.repo-hygiene.json` 改为 `config/policy/repo-hygiene.json`，并 `mkdirSync`                                                                                                         |
| `tools/init/spa.mjs`         | 26-35, 168   | `RUNTIME_IDENTITY_FILES` 的 env 路径；`assertPristineSkeleton` 读取新路径                                                                                                                                      |
| `tools/init/ssr.mjs`         | 24-47        | env、`ecosystem.config.cjs` 路径                                                                                                                                                                               |
| `tools/init/rn.mjs`          | 227          | `env/${name}` → `config/env/${name}`                                                                                                                                                                           |
| `tools/init/monorepo.mjs`    | 24-49        | `WORKSPACE_ONLY_ENTRIES` 支持嵌套路径（`config/policy/repo-hygiene.json`、`config/lint/commitlint.config.cjs`）；`LOCAL_ENV_FILE` 适配 `config/env`；ESLint 导入与 tsconfig `extends` 路径（241-268、322-332） |
| `tools/check-init-smoke.mjs` | 181-190, 205 | monorepo 根级剥离清单、`apps/web` tsconfig 继承断言                                                                                                                                                            |
| `tools/scaffold.mjs`         | 45           | `IGNORED_COPY` 增加 `test-results`、`playwright-report`（可选顺手清理）                                                                                                                                        |

### 4.6 规则与文档

规则是单源，先改 `rules/**` 再 `node tools/materialize.mjs`：

| 文件                                          | 需要更新的内容                                          |
| --------------------------------------------- | ------------------------------------------------------- |
| `rules/frontend/environments-and-build.md`    | `.env.*` → `config/env/.env.*`；新增 `.gitignore` 说明  |
| `rules/frontend/quality-tooling.md`           | 卫生/许可证策略路径、`a11y.html` 夹具路径、新增布局门禁 |
| `rules/frontend/frontend-security.md`         | `.sri-allowlist.json` 路径                              |
| `rules/frontend/mock-and-integration.md`      | `.env.mock` 路径                                        |
| `rules/frontend/monorepo-workspace.md`        | `tsconfig.base`/ESLint 继承路径                         |
| `rules/spa/environments-and-build-variant.md` | 脚本示例里的 `--env-file` / `--config`                  |
| `rules/spa/spa-verification.md`               | `pnpm env:init` 后的产物路径                            |
| `rules/ssr/environments-and-build-variant.md` | env 路径、PM2 包内 `ecosystem` 位置                     |
| `rules/ssr/ssr-runtime-config.md`             | `ecosystem.config.*` 仓库路径                           |
| `rules/ssr/ssr-observability-and-logging.md`  | PM2 配置路径                                            |
| `rules/rn/naming.md`                          | 顶层目录 `env/` → `config/env/`                         |
| `rules/rn/release.md`                         | `env/.env.*` 全部路径与示例命令                         |
| `rules/rn/testing.md`                         | `eslint.config.js`/`jest.config.js` 路径                |
| `rules/rn/typescript.md`                      | `tsconfig.json` 保留根的例外说明                        |

骨架内文档（物化产物之外的 `docs/**`、`.agents/**`）：

- `docs/initialization/*.md`（SPA/SSR/RN 初始化清单里的 env 生成、配置位置）。
- `docs/deployment/*.md`（SSR 发布包的 `ecosystem` 来源）。
- `docs/decisions/adr-001-shared-assets-and-gates.md`（夹具/门禁路径）。
- `.agents/verification.md`（本地验证命令与配置文件位置）。

仓库文档：

- 根 `README.md` 的仓库结构、`AGENTS.md` 的 Routing 增加一条「改配置布局先读
  `docs/plans/2026-11-30-root-config-consolidation.md`」。
- `docs/migration.md` 增加「2026-11-30 config 收口」条目与派生项目迁移清单。

### 4.7 技能

`skills/initialize-project/SKILL.md` 只描述命令（`pnpm env:init`、`pnpm quality:check`），不写死配置
路径，预计不需要改；若为迁移工具补一句说明，则同步提升 `metadata.version`，`metadata.contract` 不变
（CLI 参数契约未变）。

## 5. 新增门禁：`check-config-layout.mjs`

目的：防止后续在根目录继续加配置，也防止改脚本时漏传 `--config`。

检查项（按变体白名单）：

1. 根目录条目必须命中白名单（目录与文件分开列），白名单外的新文件直接失败，错误信息给出
   「应放 `config/<subdir>`」的建议。
2. `config/` 必需文件存在；原根路径不存在（`tsconfig.json` 入口除外）。
3. `package.json` 每个 `scripts` 调用包含必要参数：
   - 含 `vite ` 且不是 `vite preview`/`vite --version` → 必须有 `--config config/build/vite.config.ts`；
   - 含 `vitest ` → 必须有 `--config config/test/vitest.config.ts`；
   - 含 `playwright test` → 必须有 `--config config/test/playwright.config.ts`；
   - 含 `eslint ` → 必须有 `--config config/lint/eslint.config.js|mjs`；
   - 含 `jest ` → 必须有 `--config config/test/jest.config.js`；
   - 含 `commitlint ` → 必须有 `--config config/lint/commitlint.config.cjs`；
   - 含 `--env-file=.env` → 必须带 `config/env/` 前缀。
4. `.husky/commit-msg` 含 `--config config/lint/commitlint.config.cjs`。
5. RN/monorepo 的 `.repo-gates.json` 读取路径已是新路径。

接入点：`scripts/`（`tools/project/scripts/check-config-layout.mjs`）+ `package.json` 的
`check:config` + `quality:check`/`verify:push` 首段 + `verify-gates.mjs` 断言脚本存在 + CI 的
`Gate self-check` 之后跑一次。RN/monorepo 的 `manifests/*.json` 的 `projectScripts` 要加这个文件名。

失败示例（可读性要求）：

```text
❌ 根目录出现未登记文件: eslint.config.js
   请移动到 config/lint/eslint.config.js，并在 package.json 的 lint 脚本加 --config。
❌ 脚本 dev:dev 使用 vite 但缺少 --config config/build/vite.config.ts
   缺失时 Vite 会静默使用默认配置，base/proxy/version.json 全部失效。
```

## 6. 分阶段实施与验收

| 阶段 | 内容                           | 主要产出                                                     |
| ---- | ------------------------------ | ------------------------------------------------------------ |
| 0    | 语义 spike（0.5 天）           | 6 个实验结论 + `check-config-layout.mjs` 草稿                |
| 1    | SPA 试点（1 天）               | `skeletons/spa` 全量迁移 + 门禁接入                          |
| 2    | SSR（1 天）                    | env/策略/测试配置下沉；Next 根文件保留；发布链回归           |
| 3    | RN（0.5 天）                   | `env/`、Jest、ESLint、策略下沉                               |
| 4    | monorepo（1 天）               | 根共享配置下沉 + 子包继承路径 + init/smoke 更新              |
| 5    | 规则/文档/版本（0.5 天）       | `rules/**` 改完并物化、README/AGENTS/migration、打 minor tag |
| 6    | 派生项目迁移工具（可选，1 天） | `tools/migrate-config-layout.mjs` + b2b 试点                 |

Phase 0 的 6 个实验（每个都写成一次性脚本或手测记录）：

1. `eslint . --config config/lint/eslint.config.js`：`dist` 是否仍被忽略（已在本机验证通过）。
2. `prettier --check .` + `package.json#prettier`：从 `src/` 子目录运行是否仍命中根配置。
3. `playwright test --config config/test/playwright.config.ts`：`testDir`/`webServer.cwd` 是否按预期
   回指根；跑 `pnpm test:a11y`。
4. `vitest run --config config/test/vitest.config.ts --coverage`：`setupFiles` 与覆盖率 include 是否
   仍相对根。
5. `tsc -b` + 根 `references` 入口：`paths`、`tsBuildInfoFile`、VS Code/Cursor 语言服务是否正常。
6. SSR `next build` + `typescript.tsconfigPath` 指向 `config/typescript/tsconfig.build.json`：Next 是否
   接受、是否改写文件。

每阶段验收命令（全部在对应 skeleton 目录执行）：

```bash
# 仓库级
node tools/materialize.mjs && git diff --exit-code
node tools/check-doc-links.mjs
node tools/check-toolchain.mjs
node tools/check-init-smoke.mjs

# 变体级
pnpm install --frozen-lockfile   # monorepo 根未提交 pnpm-lock.yaml，改用 pnpm install
pnpm quality:check          # 含 check:config、typecheck、lint、test、build
pnpm check:gates
pnpm test:a11y              # SPA/SSR，真实 Chromium
pnpm build:release          # SPA
pnpm build:dist:prod        # SSR；再 bash -n scripts/deploy.sh
```

手工验收（CI 覆盖不到）：VS Code/Cursor 打开项目，确认 ESLint 报错、保存时 Prettier 使用 120 列；
WebStorm 用户按 `config/README.md` 设置一次 ESLint 配置路径。

## 7. 风险与回滚

| 风险                               | 触发点                                        | 影响                                           | 缓解                                                                     | 回滚                    |
| ---------------------------------- | --------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------ | ----------------------- |
| 工具静默回退默认配置               | 漏传 `--config`、`start-vite-mock` 等间接调用 | base/proxy/version.json 丢失，构建“看起来成功” | `check-config-layout` 扫全部 scripts；启动日志确认配置；`vite --debug`   | 还原该变体提交          |
| 编辑器 ESLint/Prettier 失效        | 配置搬离根                                    | 保存不格式化、编辑器不报错                     | `.vscode/settings.json` + `config/README.md`；Phase 0 实测               | 恢复根 shim（见 D2）    |
| TS 语言服务丢项目                  | 根 `tsconfig.json` 删除或 references 写错     | 编辑器类型提示消失，`tsc -b` 仍可能通过        | 保留根 5 行入口；Phase 0 实测 VS Code/Cursor                             | 还原根入口              |
| Next 构建读不到配置                | `next.config.ts`/根 `tsconfig.json` 被搬      | 构建失败或类型检查被跳过                       | 明确留根；只搬 `tsconfig.build.json` 并实测                              | 还原 Next 配置          |
| env 加载路径错                     | `--env-file`、`envDir`、`loadEnv`、CI 写入点  | dev/build 拿不到变量，或 CI 读到空值           | 统一 `config/env`；`run-*-with-env` 用 `basename`；CI 与 `env:init` 同步 | 还原 env 路径           |
| 发布链断裂                         | SSR `ecosystem` 路径、build.sh 断言           | 制品里缺 PM2 配置，deploy 直接退出             | dist 布局不变；`build:dist:prod` + tar 内容检查 + `bash -n deploy.sh`    | 还原 `package-pm2-dist` |
| 文档/规则漂移                      | 只改骨架不改 `rules/**`                       | 物化后规则仍指向旧路径，新项目照旧             | 先改 rules 再 materialize；`check-doc-links`；PR 检查清单                | 重新物化                |
| monorepo 子包继承断裂              | app 的 ESLint/tsconfig 继承路径未改           | `pnpm lint`/`typecheck` 在子包失败             | init/monorepo 重写路径 + `check-workspace` + smoke                       | 还原 init 与 app 模板   |
| 已派生项目（如 b2b）与新骨架不一致 | 只改骨架                                      | 老项目文档说 config/，实际文件在根             | 迁移脚本或重新初始化；规则文档加迁移段                                   | 老项目保持旧 tag        |

回滚策略：每个变体一个独立提交，实施前记录当前 commit 并打 `v1.0.3`（脚手架只认
`vX.Y.Z` 语义化 tag）；全部完成后发 `v1.1.0`。出问题按变体 revert，不跨变体
混合提交。配置移动不涉及数据迁移，回滚只还原文件与脚本。

## 8. 待确认决策

> 评审结论：D2/D3 取「留根」、D4 取「统一」、D6 取「不做迁移脚本」、D7 取「新增门禁」；
> 下方表格保留初稿选项作为决策记录。

| 编号 | 决策点                                   | 建议                                              | 备选                                                         |
| ---- | ---------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------ |
| D1   | 是否接受 SPA 根 `tsconfig.json` 5 行入口 | 接受（TS 语言服务必需）                           | 不放根 → 编辑器丢项目，不可取                                |
| D2   | Prettier 配置位置                        | `package.json#prettier`（行为不变，根少一个文件） | `config/lint/prettier.config.json` + IDE 设置 + 所有子包传参 |
| D3   | ESLint 是否下沉                          | 下沉 + `.vscode/settings.json`                    | 留根（根仍多 1 个文件，但零 IDE 配置）                       |
| D4   | RN `env/` 是否并入 `config/env/`         | 并入（四变体统一）                                | 保留 `env/`（RN 已聚合，改动最小）                           |
| D5   | SSR `ecosystem.config.cjs` 是否下沉      | 下沉到 `config/deploy/`（发布包布局不变）         | 留根（发布链零改动）                                         |
| D6   | 是否为已派生项目提供迁移脚本             | 提供（b2b 等已有业务代码，重初始化成本高）        | 只发新 tag，老项目自行迁移                                   |
| D7   | 是否新增 `check-config-layout` 门禁      | 新增（否则半年后又长回来）                        | 只写文档约定                                                 |

## 9. 成本与收益

> 下表为初稿口径；ESLint/Prettier 留根后，最终根级文件数为 13/14/14/10，见「实施口径」。

| 指标              | 调整前 | 调整后                                                       |
| ----------------- | ------ | ------------------------------------------------------------ |
| SPA 根级文件      | 29     | 11                                                           |
| SSR 根级文件      | 28     | 13                                                           |
| RN 根级文件       | 17     | 12                                                           |
| monorepo 根级文件 | 13     | 8                                                            |
| 根级点文件（SPA） | 10     | 4（`.nvmrc`/`.editorconfig`/`.gitignore`/`.prettierignore`） |

成本估算：Phase 0-5 约 4.5 人日，Phase 6 迁移工具 1 人日，回归与浏览器门禁缓冲 1 人日，合计约
5.5-6.5 人日。主要成本不在搬文件，而在「每个调用点补 flag + 四变体回归 + 文档同步」。

收益：

- 根目录从「配置摊大饼」变成「入口 + 业务目录 + config」，新人只需看 `config/README.md` 就知道每个
  配置在哪、为什么在那。
- 初始化产物与骨架一致，截图里的 `b2b` 类项目不再出现 20+ 根文件。
- 布局门禁把「新增配置放哪」从口头约定变成可执行规则。

## 附录 A：根目录白名单（门禁输入）

| 变体       | 允许的根级文件                                                                                                                                                                                                  | 允许的根级目录                                                                      |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `spa`      | `package.json` `pnpm-lock.yaml` `index.html` `tsconfig.json` `.nvmrc` `.editorconfig` `.gitignore` `.prettierignore` `README.md` `AGENTS.md` `THIRD_PARTY_NOTICES.md`                                           | `.github` `.husky` `.vscode` `config` `docs` `e2e` `mocks` `public` `scripts` `src` |
| `ssr`      | `package.json` `pnpm-lock.yaml` `pnpm-workspace.yaml` `next.config.ts` `next-env.d.ts` `tsconfig.json` `.nvmrc` `.editorconfig` `.gitignore` `.prettierignore` `README.md` `AGENTS.md` `THIRD_PARTY_NOTICES.md` | `.github` `.husky` `.vscode` `config` `docs` `e2e` `mock` `public` `scripts` `src`  |
| `rn`       | `package.json` `pnpm-lock.yaml` `pnpm-workspace.yaml` `app.json` `eas.json` `babel.config.js` `tsconfig.json` `.nvmrc` `.editorconfig` `.gitignore` `.prettierignore` `README.md` `AGENTS.md`                   | `.github` `.husky` `.vscode` `config` `app` `assets` `docs` `scripts` `src`         |
| `monorepo` | `package.json` `pnpm-workspace.yaml` `.nvmrc` `.editorconfig` `.gitignore` `.prettierignore` `README.md` `AGENTS.md`                                                                                            | `.github` `.husky` `config` `apps` `packages` `scripts` `src` `docs`                |

生成物（`node_modules`、`dist`、`.next`、`coverage`、`test-results`、`.env.*` 本地文件）不在白名单
检查范围，门禁按忽略列表跳过；`config/env/` 内部允许任意 `.env.*`。

## 附录 B：迁移速查（old → new）

```text
.env.example                -> config/env/.env.example
.env.mock                   -> config/env/.env.mock
.env.{dev,test,prod}.example-> config/env/.env.{dev,test,prod}.example
.license-policy.json        -> config/policy/license-policy.json
.security-allowlist.json    -> config/policy/security-allowlist.json
.sri-allowlist.json         -> config/policy/sri-allowlist.json
.repo-hygiene.json          -> config/policy/repo-hygiene.json
.repo-gates.json (RN)       -> config/policy/repo-gates.json
eslint.config.{js,mjs}      -> config/lint/eslint.config.{js,mjs}
commitlint.config.cjs       -> config/lint/commitlint.config.cjs
.prettierrc.json            -> package.json#prettier
vite.config.ts              -> config/build/vite.config.ts
vitest.config.ts            -> config/test/vitest.config.ts
playwright.config.ts        -> config/test/playwright.config.ts
jest.config.js (RN)         -> config/test/jest.config.js
tsconfig.app.json           -> config/typescript/tsconfig.app.json
tsconfig.node.json          -> config/typescript/tsconfig.node.json
tsconfig.base.json          -> config/typescript/tsconfig.base.json
tsconfig.build.json (SSR)   -> config/typescript/tsconfig.build.json
ecosystem.config.cjs (SSR)  -> config/deploy/ecosystem.config.cjs
a11y.html                   -> e2e/a11y/fixture.html
env/ (RN)                   -> config/env/
```

## 10. 实施记录（2026-11-30）

- 已按第 6 节顺序完成 SPA → SSR → RN → monorepo；`tools/project/scripts/` 为脚本单源，改完统一
  `node tools/materialize.mjs` 物化。
- 与初稿的差异：ESLint/Prettier 留根（D2/D3 取备选）；RN `env/` 并入 `config/env/`（D4 取推荐）；
  不做迁移脚本（D6 取备选）；新增布局门禁（D7 取推荐）。
- 附带调整：SPA `tsconfig.node.json` 的 include 指向 `config/` 下的配置；SSR `next.config.ts` 的
  `typescript.tsconfigPath` 指向 `config/typescript/tsconfig.build.json`；monorepo 的
  `apps/packages` 继承路径同步改为 `config/typescript/tsconfig.base.json`。
- 验证：四变体 `check:config`、`check:gates`、`typecheck`、`lint`、`test` 通过；SPA `build:prod` 与
  `dist/version.json` 通过；SSR `next build`/`build:dist:prod` 见当次回归记录。

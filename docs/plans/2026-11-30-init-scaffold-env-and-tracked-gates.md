# 初始化脚手架的 env 生成与跟踪型门禁修复（A1–A3）

- 日期：2026-11-30
- 状态：已实施
- 范围：`tools/scaffold.mjs`、`tools/check-init-smoke.mjs`、`skeletons/spa/package.json`、
  `skeletons/spa/pnpm-lock.yaml`、`skills/initialize-project/SKILL.md`、`README.md`

## 1. 背景

用 `initialize-project` 技能真实初始化一个 SPA（`b2b-web`，tag `v1.1.0` @ `eef925e`）时，
脚手架以退出码 2 结束。逐条核对运行输出后，确认三处是真实问题，其余是正常噪声
（架构测试夹具主动打印的「复用检查失败」文案、`act(...)` 警告、jsdom 未实现
`getComputedStyle` 伪元素、registry 慢请求警告）。

原始证据：

```text
# 1) 退出码 2：quality:check 链尾 build:prod 失败
Error: Missing config/env/.env.prod. Provide it locally or inject APP_ENV=prod.
初始化完成，但 quality:check 未通过；请按上面的输出修复后重跑。

# 2) 跟踪型门禁空跑
安全扫描通过（tracked，0 个文件）
共享能力复用检查：未涉及业务源码，跳过

# 3) vitest 与覆盖率插件混版
Loaded  vitest@4.1.9  and  @vitest/coverage-v8@4.1.12 .
Running mixed versions is not supported and may lead into bugs
```

## 2. 问题清单

| 编号 | 问题                                                                                         | 证据                                                                                           | 严重度 |
| ---- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------ |
| A1   | 脚手架不做 `env:init` 就直跑 `quality:check`，而 `build:prod` 需要 `config/env/.env.prod`    | `tools/scaffold.mjs:361-374`；`.github/workflows/quality.yml:85` 有该步，脚手架没有            | P1     |
| A2   | 只 `git init` 不 `git add`，`--tracked` 门禁在空索引上扫 0 个文件后「通过/跳过」             | `tools/scaffold.mjs:335-337`；`check-reuse.mjs:501`、`check-security.mjs:93` 走 `git ls-files` | P2     |
| A3   | SPA 锁文件解析到 vitest 4.1.9 与 coverage-v8 4.1.12 混版；`package.json` 范围 `^4.0.15` 过宽 | `skeletons/spa/pnpm-lock.yaml:277`；`skeletons/spa/package.json:111`；SSR 已对齐 4.1.12        | P2     |

### A1 复现范围

不是偶发：`quality:check` 的最后一环是 `pnpm build:prod`，而 `.gitignore` 明确不提交
`config/env/.env.*`（只留 `*.example`）。因此**任何**全新初始化都会在第一次检查失败，
必须人工补 `pnpm env:init` 再重跑。CI 的 `quality` 工作流在 `Quality gate` 前有
`pnpm env:init prod`，脚手架漏掉了同一步。

### A2 影响

`check:security`、`check:hygiene`、`check:reuse`、`check:ui`、`check:i18n`、`check:logs` 都按
`git ls-files` 取文件。没有初始提交、也没暂存时索引为空，这些门禁扫 0 个文件便打印「通过」，
「61/61 全通过」里实际有一半是空转——它们不会报错，这比报错更危险。

## 3. 修复设计

### 3.1 A1：按模板生成本地 env

新增 `initLocalEnvironments(target)`：

- 扫描 `config/env/.env.<env>.example`，对每个 `<env>` 执行该变体自己的 env 初始化脚本；
- env 名称**从模板推导**，不写死：SPA/SSR 得到 `dev/test/prod`，RN 得到
  `development/mock/production/staging/test`（RN 的映射在它自己的 `init-local-env.mjs` 里）；
- 脚本路径从 `package.json` 的 `env:init` 解析，用 `node <script> <env>` 直接调用，不经过
  `pnpm env:init`——`pnpm run` 在缺少 `node_modules` 时会先自动安装依赖，`--no-install` 与冒烟
  测试会被拖成几分钟的联网安装；
- 已存在的文件由 `init-local-env.mjs` 自己跳过，重复执行幂等；
- `config/env` 不存在或没有 `env:init` 脚本（monorepo 根）直接返回，不报错。

时机：`pnpm install` 之后、`git add` 与 `quality:check` 之前。不新增命令行开关；
`--no-install` 时仍执行（脚本不依赖 `node_modules`，冒烟测试因此可以离线覆盖）。

### 3.2 A2：`git init` 后暂存生成物

在 `pnpm install` 与 env 生成之后、`quality:check` 之前执行 `git add --all`：

- 只暂存，不提交——保持「脚手架不代提交」的既有边界（`add` 让 `git ls-files` 有内容，
  `commit` 才涉及作者身份与提交规范）；
- `--no-git` 时跳过，并在启用检查时向 stderr 提示「`--tracked` 门禁将在空索引上运行，结果仅供参考」，
  避免再次出现静默假绿。

### 3.3 A3：SPA 测试栈对齐

- `skeletons/spa/package.json` 的 `vitest` 从 `^4.0.15` 收紧到 `^4.1.12`，与
  `@vitest/coverage-v8` 同档；
- `pnpm install --lockfile-only` 重解析，锁文件 `vitest@4.1.9` → `4.1.12`；
- SSR 已是 4.1.12，不动；RN 用 jest，不涉及。

### 3.4 回归测试

`tools/check-init-smoke.mjs` 增加一条离线、确定性的断言（不装依赖、不跑全量检查）：

- 以 `--type spa --no-install`（保留 git）生成一次；
- 断言 `config/env/.env.dev|test|prod` 已按模板生成；
- 断言 `git ls-files` 非空（暂存生效），且本地取值文件（`.env.dev|test|prod`）不在其中——
  模板与公开的 `.env.mock` 本就入库，不在拦截范围。

## 4. 验证

1. `node tools/check-init-smoke.mjs` 覆盖四变体 + monorepo + 来源记录 + 新增断言；
2. 真实端到端：生成 SPA 到临时目录，断言退出码 0、无 `Missing config/env/.env.prod`、
   无 vitest 混版告警、`git status` 为「已暂存待提交」；
3. 仓库四条自检（物化幂等、文档链接、工具链、冒烟）全过。

## 5. 影响与回滚

- 生成的项目会多出本地 env 文件（已被 `.gitignore` 忽略）与已暂存状态；
- monorepo 根没有 `config/env`，脚手架不为 `apps/*` 子应用生成 env：根 `pnpm check` 不构建应用，
  需要跑应用时按各 app README 执行 `pnpm env:init`；
- 技能话术与 README 同步描述「生成 env + 暂存」两步，`initialize-project` 版本从 `1.1.0` 提到
  `1.2.0`（`metadata.contract` 仍为 `1`，CLI 参数未变）；
- 回滚方式：删除 `initLocalEnvironments` 调用与 `git add` 调用即可恢复旧行为，无数据迁移。

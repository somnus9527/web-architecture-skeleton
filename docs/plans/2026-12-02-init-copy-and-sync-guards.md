# 2026-12-02 初始化复制范围与同步回退守卫

- 触发：session-6e94f769 用 `v1.4.1` 初始化 `monorepo-cook`（`spa:b2b` + `ssr:b2c`）后复核产物，
  发现骨架侧四处可复现问题：Next 两个 root 配置冲突、`--source` 复制骨架工作区产物、
  monorepo 根空 `src/` 残留、远端缺新 tag 时同步/升级会静默以旧 tag 为目标。
- 范围：`skeletons/ssr/next.config.ts`、`tools/scaffold.mjs`、`tools/init/monorepo.mjs`、
  `tools/lib/managed-sync.mjs`、`tools/sync-architecture.mjs`、`tools/upgrade.mjs`、
  `rules/ssr/environments-and-build-variant.md`，以及两个冒烟脚本的回归断言。
- 不改：`skills/initialize-project/SKILL.md` 与契约版本（仍 `1.3.1` / `contract 1`）；单应用的初始化
  参数、交互、身份绑定与目录布局；`--source` 的来源记录结构（`ref` 仍是标签，`commit` 仍是工作区
  HEAD）。

## 1. Next 的 `turbopack.root` 与 `outputFileTracingRoot` 对齐

`next.config.ts` 里 `outputFileTracingRoot` 按仓库布局解析（单应用=应用目录，monorepo=workspace 根），
但 `turbopack.root` 固定写了 `process.cwd()`。Next 16 会校验二者，不一致时每次构建都告警
（`Both \`outputFileTracingRoot\` and \`turbopack.root\` are set, but they must have the same value.`），
随后强制把 `turbopack.root`覆盖成`outputFileTracingRoot`。也就是说原写法在 monorepo 下只有噪音、
没有实际约束。

改为同一个解析函数：单应用布局仍返回应用目录（`pnpm-workspace.yaml` 没有 `packages:` 时不作为
workspace 根），行为不变；monorepo 下两者都指向 workspace 根，告警消失。

## 2. `--source` 只复制骨架源文件

`scaffold.mjs` 的 `IGNORED_COPY` 与 `init/monorepo.mjs` 的 `BUILD_ARTIFACTS` 都漏了测试产物：
新项目里出现了 `apps/b2b/test-results/.last-run.json`（内容是骨架自己 11-30 那次 a11y 用例的
`"status": "failed"`）；单应用 `--source` 初始化还会把 446KB 的 `tsconfig.tsbuildinfo` 带过去，
`tsc -b` 可能据此跳过检查。

两个集合补 `test-results`、`playwright-report`、`blob-report`；scaffold 侧另补
`tsconfig.tsbuildinfo`。`next-env.d.ts` 在单应用侧保留（体积小且生成内容稳定，缺了会影响
首次 `tsc -b`），monorepo 侧原本就排除。

同时删掉骨架工作区里未跟踪的空目录 `skeletons/monorepo/src/`：它会被 `cpSync` 带进产物根，
而远端 tag 初始化没有它，两种来源的产物不一致。

## 3. 同步/升级拒绝比当前基准旧的目标

远端只有 `v1.4.0`、项目来源是 `v1.4.1` 时，`sync-architecture-rules` 的 `--to latest` 会解析成
`v1.4.0`，计划显示 `unchanged` 并静默以旧版本为目标，规则同步因此看不到更新的内容。

`managed-sync.mjs` 新增 `isAncestor`；`sync-architecture.mjs` 与 `upgrade.mjs` 在解析出目标
commit 后校验：目标是当前基准的祖先且不相等时直接失败，提示先推 tag 或用 `--to` 指定不早于
当前基准的 ref。错误信息包含“旧”字样，便于冒烟断言与用户识别。

## 4. `--source` 与 `--ref` 不一致时给出提示

`--source` 的内容取自工作区 HEAD，`--ref` 只写入来源标签；两者不一致时（例如 HEAD 已含未打 tag
的提交）原来完全静默。现在 `scaffold.mjs` 会在 stderr 提示实际工作区 commit 与 `--ref` 解析结果，
来源记录结构不变。之所以不直接报错：`check-init-smoke` 的“来源记录”回归用例明确要求
`--source` + `--repo/--ref` 只做标签、允许离线传入任意 ref，报错会推翻既有契约。

## 验证

- `node tools/materialize.mjs`（规则文档物化）与 `node tools/check-source-format.mjs`。
- 六条仓库自检：materialize、source-format、doc-links、toolchain、init-smoke、sync-upgrade-smoke。
- 单应用：`spa` / `ssr` / `rn` 结构冒烟（init-smoke 覆盖）；另用 `--source` 完整初始化一个 SSR
  应用（安装依赖 + `pnpm quality:check`），确认 `turbopack.root` 改动不影响单应用 standalone。
- monorepo：`spa:web` + `ssr:site` 初始化后构建 SSR 应用并跑 `check:standalone`，确认构建日志
  不再出现两个 root 不一致的告警、standalone 冒烟通过。

## 结果

- 六条仓库自检通过：materialize 幂等、source-format、doc-links（217 篇/434 条）、toolchain、
  init-smoke（含新增的复制卫生与 root 配置断言）、sync-upgrade-smoke（含新增的回退断言）。
- 单应用 SSR 完整初始化（安装依赖 + `pnpm quality:check`）exit 0：门禁 65/65、测试 43 文件/
  213 用例、standalone 入口 `server.js` 冒烟通过、SRI 0；单应用布局与身份绑定未变。
- monorepo（`spa:web` + `ssr:site`）SSR 构建成功，日志不再出现 `outputFileTracingRoot` 与
  `turbopack.root` 不一致的告警；standalone 入口 `apps/site/server.js` 冒烟通过。
- 复制卫生：两种来源的生成物都没有 `test-results`、`playwright-report`、`blob-report`、
  `tsconfig.tsbuildinfo`，monorepo 根也没有空的 `src/`。
- 回退守卫实测：对来源 `v1.4.1` 的项目执行 `sync-architecture-rules --scope rules`，exit 1 并输出
  “目标 v1.4.0（3d84708e）比当前基准 v1.4.1（2f7133b1）旧，拒绝回退”。

## 发布

- 本批提交随 `main` 推送到 origin，同时补推此前只在本地存在的 `v1.4.1`，并在本提交打 `v1.4.2`。
- 推 tag 后，以 `v1.4.1` 为来源的派生项目可正常同步到 `v1.4.2`；`next.config.ts` 属于项目自持
  文件，不随同步自动改写，仍按升级计划手动合入。

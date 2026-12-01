# 前端骨架仓库

多技术栈前端骨架 + 规则单源 + 代码模板。取代原「每变体一个 git 分支」的做法：**变体由目录承载，
初始化不需要切分支，也不需要指定分支。**

## 结构

```text
AGENTS.md        本仓库自身的 Agent 入口：编辑边界、路由与自检
skeletons/      工程级模板：复制一个目录即得到完整项目
  spa/          Vite + React SPA
  ssr/          Next.js SSR/BFF（固定 BFF-only）
  rn/           Expo + expo-router 最小可运行工程
  monorepo/     pnpm workspace 组织骨架（apps/packages + 根工具链 + 边界校验）
rules/          规则单源，物化进各 skeleton 的 docs/rules/
  shared/       跨端共用
  frontend/     SPA / SSR 通用
  spa/ ssr/     变体专属与变体补段
  rn/           RN 规则，模板同层放在 rules/rn/templates/
templates/      文件级模板：单文件 / 单模块骨架
  frontend/     业务模块参考模板
skills/         initialize-project（spa/ssr/rn/monorepo 统一入口）、sync-architecture-rules、upgrade-project
tools/          materialize、check-init-smoke、check-sync-upgrade-smoke、check-doc-links、check-toolchain、check-source-format、project/
manifests/      每个变体消费的规则层与门禁集合
docs/           本仓库自身的迁移记录、规则归因与审计
```

各 skeleton 的项目配置统一收在根 `config/`（`env`、`lint`、`build`、`test`、`typescript`、`policy`、
`deploy`）；根目录只保留工具硬编码或生态约定的入口，清单与理由见各 skeleton 的 `config/README.md`。

`rules/`、`templates/`、`skills/`、`tools/`、`manifests/` 是源，只在这里编辑；RN 的代码模板刻意放在
`rules/rn/templates/`：规则里有 27 处引用它们，必须与规则一起交付，不能留在仓库级 `templates/`；
`skeletons/<variant>/docs/rules/` 与 `scripts/` 是物化产物，由脚本生成，CI 校验一致。

> 注意 `skeletons/*/scripts/` 的源在 `tools/project/scripts/`（`verify-gates.mjs`、`deploy.sh` 等都在那）。
> 直接改 `skeletons/*/scripts/` 会被下一次 `materialize` 覆盖回源版本，改完记得重新物化并核 diff。

## 使用方式

先安装技能，再由技能调用仓库里的脚手架：

```bash
npx skills add somnus9527/web-architecture-skeleton \
  --skill initialize-project --skill sync-architecture-rules --skill upgrade-project

# 只列出仓库里可装的技能，不安装
npx skills add somnus9527/web-architecture-skeleton --list

# 由技能完成提问与确认后执行，等价于：
node tools/scaffold.mjs --type spa --name my-app --target ../my-app
```

技能按仓库根 `skills/<name>/SKILL.md` 的标准布局摆放，任何识别该约定的安装器都能装（上面用的是
[skills](https://skills.sh) CLI：默认装进当前项目，加 `-g` 装到用户目录）。

`--type` 支持 `spa` / `ssr` / `rn` / `monorepo`；monorepo 用 `--apps spa:web,ssr:site` 指定子应用。
脚手架按最新 tag 拉取模板，装完依赖后按 `config/env/*.example` 生成各环境的本地 env（这些文件不入库），
再把生成物 `git add` 进索引（只暂存、不提交）——`quality:check` 里的 `--tracked` 门禁按 `git ls-files`
取文件，不暂存就会在空集上「通过」。最后自动执行 `pnpm quality:check`（monorepo 为 `pnpm check`）。

维护者本地调试可直接用 `--source <本仓库路径>` 跳过远程拉取。

### 更新技能

技能本体（`SKILL.md` 的话术、流程、参数契约）装的是快照，仓库改了它不会自动更新：

```bash
npx skills update initialize-project sync-architecture-rules upgrade-project   # 加 -g 更新全局安装
# 等价于重装
npx skills add somnus9527/web-architecture-skeleton --skill initialize-project --skill sync-architecture-rules --skill upgrade-project
```

模板、规则、门禁与脚本随**最新 tag** 自动生效，**新初始化**的项目不需要更新技能；已有项目要拿到
新版本，用 `upgrade-project`（完整版本升级）或 `sync-architecture-rules`（同版本规则/受管资产同步），
见下节。每份技能在 `metadata.version` 标注自身版本，`initialize-project` 另有
`metadata.contract` 与脚手架 `SKILL_CONTRACT_VERSION` 对应；契约不一致时脚手架会直接报错并提示更新
技能。技能执行时也会对比最新 tag 里同名 SKILL.md 的 `metadata.version`，落后就提示更新。

### 已有项目更新

- **只同步规则/受管资产**：`sync-architecture-rules`。规则默认同步；脚本、配置、门禁先扫描项目并出计划，
  用户确认后才写入，冲突逐项决策。不更新 `architecture-source.json`。
- **升级到新 tag**：`upgrade-project`。先产出计划与风险（版本跨度、脚本/依赖/配置变化、冲突），
  用户明确确认后才 apply；apply 后更新来源记录并执行 `pnpm quality:check`。
- 初始化时生成的 `.agents/architecture-rules-lock.json` 已按实际 `docs/rules` 播种，作为三方基线；
  空锁会导致所有规则被判冲突。

## 当前状态

| 项                     | 状态                                                      |
| ---------------------- | --------------------------------------------------------- |
| `skeletons/spa`        | 完整可运行，初始化后通过 `quality:check`                  |
| `skeletons/ssr`        | 完整可运行，固定 BFF-only，不提供 `next-backend`          |
| `skeletons/rn`         | 完整可运行，规则与骨架对齐中                              |
| `rules/`               | 已经抽取为单源，57 份共用/变体规则 + RN 30 份 + 19 份模板 |
| `skeletons/monorepo`   | 组织骨架：workspace + catalog + 根工具链 + 继承校验       |
| `templates/`           | 只剩 `frontend/` 业务模块参考模板                         |
| backend / next-backend | 不再分发；文档不再引用仓库外文件                          |

`skeletons/*/docs/rules/` 是物化产物，不要手改；改规则请改 `rules/` 后运行 `node tools/materialize.mjs`。

## 工具链版本

Node 24（各 `skeletons/<变体>/.nvmrc` + `engines.node` 写 `>=24.0.0 <25`）、pnpm 12.4.1（各
`skeletons/<变体>/package.json` 的 `packageManager`）。node 与 pnpm 在这两处各自只有一份权威声明：
CI 用 `node-version-file: .nvmrc` 与 `pnpm/action-setup` 的 `package_json_file` 读取，不在 workflow
里写死版本；GitHub Action 自身也统一到 node24 运行时（`actions/checkout`、`actions/setup-node`、
`pnpm/action-setup` 均不低于 `v5`）。升级时三处同步改，细则见
[`rules/frontend/quality-tooling.md`](./rules/frontend/quality-tooling.md)。

新机器与服务器不要裸装 pnpm：生成后的项目跑 `bash scripts/install-toolchain.sh`（只校验加
`--check`），它按 `.nvmrc` 与 `packageManager` 装精确版本并断言；`npm i -g pnpm` 会跟着漂移的
`latest` tag 走。脚本源在 `tools/project/scripts/install-toolchain.sh`，物化到各 skeleton 的
`scripts/`。

## 自检

仓库自身有六条纯 Node 检查，`.github/workflows/skeleton.yml` 会跑；
`.github/workflows/quality.yml` 另外对四个 skeleton 跑质量门禁（三个跑 `pnpm quality:check`，monorepo 跑 `pnpm check && pnpm build`）：

```bash
node tools/materialize.mjs && git diff --exit-code   # 物化产物与源一致
node tools/check-source-format.mjs                   # 源文件（tools/、rules/、docs/ 等）与四个变体符合 prettier 格式
node tools/check-doc-links.mjs                       # 文档不引用仓库外/不存在的文件
node tools/check-toolchain.mjs                       # Node/pnpm 版本与 Action 运行时一致
node tools/check-init-smoke.mjs                      # 四个变体能初始化且通过门禁自检
node tools/check-sync-upgrade-smoke.mjs              # 规则同步、受管资产确认、升级 plan/apply
```

第一条防止有人手改 `skeletons/*/docs/rules`；第二条防住源侧格式漂移——变体的 `format:check` 只扫
`skeletons/<变体>/` 内部，`tools/project/scripts/`、`rules/` 这类源要等物化后才被扫到，反馈慢且归因绕；
第三条防止跨仓库/跨变体死链；第四条防止 Node 与 pnpm
的版本在变体、CI 与文档之间漂移；第五条防止改文档时破坏初始化脚本的替换锚点，这是改 AGENTS/README
时最容易踩的坑；第六条用两个本地 tag 验证规则默认同步、受管资产确认和升级 plan/apply。质量矩阵会安装依赖、生成生产 env 并执行
`check:gates → typecheck → lint → hygiene → test → format → build`。

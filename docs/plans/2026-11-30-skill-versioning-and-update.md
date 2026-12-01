# 技能版本号、更新说明与技能内过期提示

- 日期：2026-11-30
- 状态：已实施
- 范围：`skills/initialize-project/SKILL.md`、`skills/sync-architecture-rules/SKILL.md`、
  `tools/scaffold.mjs`、`tools/check-init-smoke.mjs`、`README.md`

## 1. 背景

技能安装后是快照，不会自动更新。当前存在三个缺口：

1. **没有版本号**：两份 SKILL.md 的 frontmatter 只有 `name`/`description`，用户无法判断手上那份是否过期；
2. **没有更新说明**：README 只写"怎么装"，没写"技能更新怎么办、哪些更新其实不用管"；
3. **没有过期提示**：技能执行时不检查自身版本，旧技能调用新脚手架时可能因参数契约变化而失败。

需要分清三层更新（保持不变的事实）：

- 技能本体（SKILL.md 的话术/流程/参数契约）：装的是快照，**需重装**；
- 生成逻辑与模板（`tools/scaffold.mjs`、`skeletons/*`、`rules/*`）：运行时按最新 tag 拉取，**自动生效**；
- 已生成项目的规则：`sync-architecture-rules` 按项目维度同步，与技能更新无关。

## 2. 设计

### 2.1 版本号（frontmatter）

两份 SKILL.md 的 `metadata` 增加：

- `version`：技能自身语义化版本，本期均为 `1.1.0`；
- `contract`（仅 initialize-project）：技能与脚手架 CLI 的契约版本，本期 `1`。

### 2.2 脚手架契约校验

- `tools/scaffold.mjs` 增加常量 `SKILL_CONTRACT_VERSION = 1`；
- 新增可选参数 `--contract <n>`：传入且与常量不一致时，在生成前直接报错，提示
  `npx skills update`，不落任何文件；
- 不传 `--contract`（手动调用/冒烟）不阻断；旧版脚手架忽略该参数（按普通值参数解析），
  因此新技能配旧 tag 不会误伤。破坏性 CLI 变更时递增该常量。

### 2.3 技能内过期提示

`initialize-project` 执行流程调整为：取 tag → clone → **版本自检** → 带 `--contract` 运行脚手架：

- 读 `<tmp>/skills/initialize-project/SKILL.md` 的 `metadata.version`，与本技能自身版本比较；
- 远端更高：提示 `npx skills update initialize-project`（仅话术/契约可能过期，模板不受影响）；
- 远端主版本更高：停止，要求先更新技能；
- 脚手架若报合同不匹配：同样提示更新技能。

`sync-architecture-rules` 增加同样的版本对比（远端不高于本地时静默继续；更高时只提示不阻断）。

### 2.4 README 更新说明

在「使用方式」下新增「更新技能」小节：

- 技能本体更新：`npx skills update initialize-project sync-architecture-rules`（或 `-g` / 重跑 `add`）；
- 模板/规则/门禁/脚本更新：随最新 tag 自动生效，无需更新技能；
- 版本与契约位置：各 `skills/<name>/SKILL.md` 的 `metadata.version`、initialize 的 `metadata.contract`；
- 破坏性契约变更会需先更新技能（脚手架会报错提示）。

## 3. 验证

1. `node tools/scaffold.mjs --contract 999 …` 被拒绝且无落地文件；`--contract 1` 正常；
2. `node tools/check-init-smoke.mjs` 四变体 + monorepo + 来源记录 + 技能契约全过；
3. `node tools/materialize.mjs && git diff --exit-code`（无规则变更）；`check-doc-links`、`check-toolchain` 绿；
4. 远程用最新 tag 跑一次，确认生成物正常、版本自检口径可执行。

## 4. 回滚

改动集中在两份 SKILL.md、`tools/scaffold.mjs`、冒烟脚本与 README；`git revert` 即可，不涉及物化产物与依赖。

## 5. 遗留

- 版本自检依赖 agent 读取 frontmatter 比较，属流程约定；脚手架契约校验是硬约束。
- 既有已安装的旧技能（无 `--contract`）不会被告警，但当前 CLI 向后兼容，仍可正常运行。

## 6. 实施与验证记录（2026-11-30）

| 项       | 场景                                                                       | 结果                                                          |
| -------- | -------------------------------------------------------------------------- | ------------------------------------------------------------- |
| 版本号   | 两份 SKILL.md `metadata.version: 1.1.0`；initialize `metadata.contract: 1` | 已加                                                          |
| 契约拒绝 | `--contract 999`                                                           | 报「技能契约不匹配…请运行 npx skills update」，不创建目标目录 |
| 契约通过 | `--contract 1`（冒烟内覆盖）                                               | 正常生成                                                      |
| 冒烟     | `node tools/check-init-smoke.mjs`                                          | 通过：spa、ssr、rn、monorepo、来源记录、技能契约              |
| 物化一致 | `node tools/materialize.mjs` 后 `git status`                               | 仅本方案相关源文件，无 `skeletons/**` 变化                    |
| 文档链接 | `node tools/check-doc-links.mjs`                                           | 200 篇 / 432 条通过                                           |
| 工具链   | `node tools/check-toolchain.mjs`                                           | Node 24 / pnpm 12.4.1 一致                                    |

说明：旧 tag（如 v1.0.1）里同名 SKILL.md 无 `metadata.version`，技能自检按"缺失即旧版"提示更新；
新技能配旧 tag 因脚手架忽略未知参数而向后兼容。

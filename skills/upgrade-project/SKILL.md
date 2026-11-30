---
name: upgrade-project
description: 把由骨架生成的项目升级到新的骨架 tag。先产出升级计划与风险，用户明确确认后才写入；处理脚本、配置、门禁、规则和 package.json 的三方合并，并更新来源记录。
metadata:
  short-description: 骨架版本升级
  version: 1.0.0
---

# 骨架版本升级

## 适用场景

项目由骨架初始化（`.agents/architecture-source.json` 指向某个 tag/commit），现在要升级到更新的
骨架版本。只同步规则或受管文件、不换版本时用 `sync-architecture-rules`。

## 前置检查

1. 读取 `.agents/architecture-source.json`，确认 `variant`、`repository`、`ref`、`commit`。
2. 工作区必须干净（`git status --short` 为空）；有未提交改动时停止，先让用户提交或暂存。
3. 建议先打一个本地提交/标签，升级失败可按 git 回退。

## 执行方式

1. 解析目标 tag：用户指定优先；否则取最新语义化 tag。
2. 完整 clone 目标 tag（升级要读来源 commit 做三方比较，不能浅克隆）：

   ```bash
   git clone --quiet --branch <tag> <repo> <tmp>
   ```

3. 技能版本自检：对比 `<tmp>/skills/upgrade-project/SKILL.md` 的 `metadata.version`，落后时提示
   `npx skills update upgrade-project`。

4. **生成计划（只读）**：

   ```bash
   node <tmp>/tools/upgrade.mjs --root <project> --source <tmp> --to <tag> \
     --plan-file .agents/upgrade-plan.json
   ```

   把以下内容完整展示给用户：

   - 版本跨度（patch/minor/major）；
   - 新增/更新/删除/合并/冲突文件数与逐文件清单；
   - 构建与发布脚本变化；
   - `package.json` 依赖与脚本变化；
   - `config/deploy/release.json` 新增配置；
   - major 升级的兼容性提醒；
   - apply 会更新来源记录并执行 `pnpm install` + `pnpm quality:check`。

5. **必须等待用户明确确认**。未确认前不得执行 apply；用户要求调整时，按 `--accept`/`--keep`
   记录选择或先不改。

6. 确认后执行：

   ```bash
   node <tmp>/tools/upgrade.mjs --root <project> --apply \
     --plan-file .agents/upgrade-plan.json --confirm \
     [--accept <path>]... [--keep <path>]... [--no-install] [--no-verify]
   ```

   - 冲突未全部决策时工具会拒绝写入并列冲突；
   - 计划生成后项目文件被改动时，工具会因指纹/本地 hash 不匹配而拒绝执行，需重新生成计划；
   - apply 成功后会更新 `architecture-source.json`、`.agents/architecture-rules-lock.json`，
     并写 `.agents/upgrade-report.json`。

7. 验证并汇报：

   - 工具默认执行 `pnpm install`（package.json 变化时）和 `pnpm quality:check`；
   - 失败时报告具体命令与输出，不要声称升级成功；
   - 汇报写入文件、规则锁、来源 ref/commit、冲突决策和后续手工事项（如迁移、配置补齐）。

## 冲突处理

- `--accept <path>`：采用上游版本；`--keep <path>`：保留项目版本。
- 未决策的冲突不会写盘；上游内容备份在 `.agents/conflicts/<时间戳>/`。
- 结构性合并的冲突以 `package.json` 键为单位（例如同一依赖两边都改），需要用户决定版本。

## 边界

- 不修改业务代码 `src/**`、`README.md`、`AGENTS.md`、`docs/decisions/**`、真实 `.env.*`。
- 不自动提交 git；升级后让用户检查 `git diff` 再提交。
- 不支持直接跨多个大版本跳跃时跳过中间迁移；major 升级要求用户确认已阅读发布说明。
- monorepo 的 apps 内部文件不在受管范围，升级只覆盖根级受管资产与规则；子应用需要单独确认。

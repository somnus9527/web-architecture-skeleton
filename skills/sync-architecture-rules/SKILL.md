---
name: sync-architecture-rules
description: 同步骨架的规则、脚本、配置与门禁。规则默认同步；脚本/配置/门禁先扫描实际项目并给出计划，用户确认后才写入；冲突必须逐项决策。用户要求检查或同步上游规范时使用。
metadata:
  short-description: 同步规则与受管资产
  version: 1.3.0
---

# 同步架构规则与受管资产

## 适用场景

项目由骨架初始化而来，需要把上游 `docs/rules/`、`scripts/`、`config/` 和门禁同步到当前项目。
**跨版本升级（换 tag、更新 source ref）用 `upgrade-project`，不要用本技能。**

## 前置

项目根必须有 `.agents/architecture-source.json`，至少包含：

```json
{ "schemaVersion": 2, "variant": "spa", "repository": "<repo>", "ref": "v1.0.0", "commit": "<sha>" }
```

缺文件时停止，要求用户显式提供仓库与 tag，不要猜测。

## 执行方式

1. 解析目标 tag：用户指定优先；否则从仓库取最新语义化 tag。远程默认 HTTPS
   `https://github.com/somnus9527/web-architecture-skeleton.git`，失败回退 SSH。

2. 完整 clone 目标 tag（不要 `--depth 1`：同步需要项目来源 commit 做三方基线）：

   ```bash
   git clone --quiet --branch <tag> <repo> <tmp>
   ```

3. 技能版本自检：对比 `<tmp>/skills/sync-architecture-rules/SKILL.md` 的
   `metadata.version`，远端更高时提示 `npx skills update sync-architecture-rules`。

4. **规则默认同步**：

   ```bash
   node <tmp>/tools/sync-architecture.mjs --root <project> --source <tmp> --to <tag> --scope rules --check
   ```

   - 退出码 0：无冲突，直接执行 `--apply`（规则同步不需要额外确认）。
   - 退出码 2：有冲突。把冲突列表给用户，让用户选择 `--accept <path>`（取上游）或
     `--keep <path>`（保留本地），再执行 `--apply`。

5. **脚本/配置/门禁：先扫描，再确认**：

   ```bash
   node <tmp>/tools/sync-architecture.mjs --root <project> --source <tmp> --to <tag> --scope managed --check
   ```

   - 把 `add / update / merge / keep-local / conflict` 摘要和逐文件清单展示给用户；
   - **存在冲突或本地修改时，不得直接 apply**：列出每项冲突与建议（取上游 / 保留本地 / 手工合并），
     等用户逐项决定；
   - 没有冲突、也没有本地修改时，询问用户“是否同步脚本/配置/门禁”，得到明确同意后再执行：

     ```bash
     node <tmp>/tools/sync-architecture.mjs --root <project> --source <tmp> --to <tag> \
       --scope managed --apply --confirm-managed [--accept <path>]... [--keep <path>]...
     ```

6. 同步后校验：

   - `package.json` 有变化时执行 `pnpm install`；
   - 执行 `pnpm quality:check`（monorepo 用 `pnpm check`），失败则报告具体命令与输出；
   - 汇报写入/删除/冲突文件数、`architecture-source.json` 是否仍指向旧 ref。

## 输出与边界

- 计划文件可通过 `--json <path>` 保存；同步会写 `.agents/sync-report.json`，冲突上游内容放在
  `.agents/conflicts/<时间戳>/`。
- 只同步受管文件：`docs/rules/**`、`scripts/**`、`config/{build,test,lint,typescript,policy,deploy}/**`、
  `.husky/**`、`.github/workflows/**`、`src/shared/**`、`src/test/architecture/**`、部署文档。
- 不修改：`src/` 业务代码、`README.md`、`AGENTS.md`、`docs/decisions/**`、真实 `.env.*` 与
  `config/env/*.example`（初始化后属于项目自有配置）、
  `.agents/architecture-source.json`（规则锁与报告除外）。
- `package.json` 按 section 逐键合并：新增依赖/脚本会加入，项目自有项不会被删除；两边都改同一键时报冲突。
- `config/deploy/release.json` 只补新增键，不覆盖项目已配置的 `entryName/appRoot/webRoot` 等值。
- 冲突未全部决策时不写任何文件；退出码 2。
- 本技能不更新 source ref。同步到更新 tag 后，`architecture-source.json` 仍是旧值；需要完整升级时
  引导用户使用 `upgrade-project`。

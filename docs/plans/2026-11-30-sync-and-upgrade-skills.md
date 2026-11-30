# 同步与升级技能改造

## 背景

技能更新只影响新初始化的项目；已有项目没有升级通道。旧 `sync-architecture-rules` 还有两个阻断问题：

- 生成项目携带的 `.agents/architecture-rules-lock.json` 是空基线，所有规则都会被判冲突；
- 只同步 `docs/rules/**`，脚本、配置、门禁不会更新，且只认 `architecture-source.json` 里固定住的 ref。

## 决策

- **初始化时播种规则锁**：`tools/scaffold.mjs` 调用 `tools/seed-rules-lock.mjs`，按实际 `docs/rules/**`
  写入 hash 与真实 source commit；空锁不再进入生成项目。
- **sync-architecture-rules 分两档**：
  - 规则默认同步（无冲突直接 apply）；
  - 脚本/配置/门禁先 `--scope managed --check` 扫描项目，出计划；冲突或本地修改必须逐项
    `--accept/--keep` 决策；无冲突也要 `--confirm-managed` 才能 apply。
  - 不更新 `architecture-source.json`；跨版本升级引导到 `upgrade-project`。
- **新增 upgrade-project**：以项目 source commit 为基线、目标 tag 为 theirs 做三方合并；
  `--plan` 输出计划与风险（版本跨度、脚本/依赖/配置变化、冲突），`--apply` 必须带
  `--plan-file` + `--confirm`，计划生成后文件变化会因指纹/hash 不匹配拒绝执行。
- **共享引擎** `tools/lib/managed-sync.mjs`：受管路径分类、三方状态、package.json 按 section 合并、
  release.json 只补新键、冲突备份到 `.agents/conflicts/`、rules lock 由目标 commit 生成。
- **受管边界**：规则、scripts、config/{build,test,lint,typescript,policy,deploy}、.husky、workflows、
  src/shared、src/test/architecture、部署文档；不碰业务 `src/**`、README/AGENTS、ADR、真实 `.env.*`。

## 变更文件

- 新增 `tools/lib/managed-sync.mjs`、`tools/sync-architecture.mjs`、`tools/upgrade.mjs`、
  `tools/seed-rules-lock.mjs`、`tools/check-sync-upgrade-smoke.mjs`
- `tools/scaffold.mjs`、`tools/check-init-smoke.mjs`
- `skills/sync-architecture-rules/SKILL.md`（1.3.0）、`skills/upgrade-project/SKILL.md`（1.0.0）
- `README.md`、`AGENTS.md`、`.github/workflows/skeleton.yml`

## 验证

```bash
node tools/check-sync-upgrade-smoke.mjs
node tools/check-init-smoke.mjs
node tools/check-doc-links.mjs
node tools/check-toolchain.mjs
```

- 冒烟用两个本地 tag 覆盖：规则默认同步、managed 冲突/未确认拒绝、upgrade plan/confirm/apply、
  source ref 与 rules lock 更新、README 不被修改。
- 初始化冒烟额外断言 rules lock 非空且 sourceCommit 与来源一致、release.json 已绑定项目。

## 遗留

- `sync-rules.mjs` 保留给旧版技能兼容，新技能使用 `sync-architecture.mjs`。
- monorepo 的 `apps/**` 不在受管范围，升级只覆盖根级资产与规则。

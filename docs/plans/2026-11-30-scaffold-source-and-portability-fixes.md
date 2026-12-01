# 脚手架来源记录与跨平台修复（D1–D4）

- 日期：2026-11-30
- 状态：已实施
- 范围：`tools/scaffold.mjs`、`tools/check-init-smoke.mjs`、`skills/initialize-project/SKILL.md`

## 1. 背景

初始化骨架在正式测试前先做了一轮静态审查，发现 4 处需要修复的问题。其中 D1 已用真实运行复现：
生成的 `.agents/architecture-source.json` 会把上游来源记成 `working-tree` + 本地临时路径，
导致后续 `sync-architecture-rules` 第一步 `git fetch <repository> <ref>` 直接失败。

## 2. 问题清单

| 编号 | 问题                                                          | 证据                                                                                                        | 严重度                      |
| ---- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------- |
| D1   | `--source` 存在时丢弃 `--repo/--ref`，来源记录失真            | `tools/scaffold.mjs:115-124`；`skills/initialize-project/SKILL.md:86-90`；消费方 `tools/sync-rules.mjs:192` | P1                          |
| D2   | 冒烟脚本有死代码，且「通过门禁自检」实为仅静态 `verify-gates` | `tools/check-init-smoke.mjs:59`（`VARIANTS` 是数组）、`:107-114`                                            | P3                          |
| D3   | 远程模式默认只用 SSH，干净机器/CI 无 key 直接失败             | `tools/scaffold.mjs:29`、`:126`                                                                             | P2                          |
| D4   | 复制过滤用 `path.split('/')`，Windows 上 `\` 分隔符漏过滤     | `tools/scaffold.mjs:167`                                                                                    | P3（仅 Windows + 本地模式） |

### D1 复现记录

```bash
node tools/scaffold.mjs --type spa --name probe-app --target /tmp/probe-src \
  --source . --repo git@github.com:somnus9527/web-architecture-skeleton.git --ref v1.0.0 \
  --no-install --no-git --skip-check
# 生成 .agents/architecture-source.json：
# { "repository": "/Users/.../web-architecture-skeleton", "ref": "working-tree", ... }
git fetch --no-tags /Users/.../web-architecture-skeleton working-tree
# fatal: couldn't find remote ref working-tree  (exit 128)
```

## 3. 修复设计

### D1 来源记录

- 现状：`resolveSource` 命中 `--source` 分支后直接返回 `{ label: repoRoot, ref: 'working-tree' }`，
  即使命令行同时给了 `--repo/--ref` 也被忽略。
- 改法：
  - `label` 优先取显式 `--repo`，否则回落 `repoRoot`；
  - `ref` 优先取显式 `--ref`；给了 `--repo` 但没给 `--ref` 时尝试 `latestTag(--repo)` 解析；
    都没有才回落 `working-tree`；
  - 内容仍来自 `--source` 目录，`--repo/--ref` 只作为来源标识写入记录。
- 语义：技能流程先 clone 到 `<tmp>`（正好是该 tag 的内容）再传
  `--source <tmp> --repo <repo> --ref <tag>`，修复后记录即为 `repo@tag`；维护者 `--source` 单跑
  仍记 `working-tree`，符合本地调试预期。

### D2 冒烟脚本

- 删除 `const config = VARIANTS[variant];` 死代码。
- 顶部注释与失败信息改为「静态门禁自检（`verify-gates.mjs`，不含安装/编译）」，
  不再暗示覆盖 `quality:check` 全量。
- 新增 D1 回归断言：以 `--source ROOT --repo <固定值> --ref <固定值>` 生成一次，
  断言 `architecture-source.json` 的 `repository/ref` 等于传入值（离线、确定性）。

### D3 远程仓库 HTTPS

- 默认仓库由单一 SSH 字符改为候选列表，**优先 HTTPS，回退 SSH**：
  `https://github.com/somnus9527/web-architecture-skeleton.git` →
  `git@github.com:somnus9527/web-architecture-skeleton.git`。
- 显式 `--repo` 时只用该地址，不做回退。
- 拉取/克隆失败时清理临时目录并尝试下一个候选；全部失败时抛出包含「已尝试地址」和首个错误行的
  信息。
- SSH 候选加 `GIT_SSH_COMMAND='ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new'`，
  避免交互式提示挂起；`git` 子进程统一带 `GIT_TERMINAL_PROMPT=0`。
- 记录里写入实际成功的地址（`label`），不写候选列表。

### D4 跨平台过滤

- `import { basename } from 'node:path'`，`copySkeleton` 过滤改为 `!IGNORED_COPY.has(basename(path))`；
  Windows（win32 `basename` 同时识别 `\`）也能正确剔除 `node_modules/.next/dist/coverage`。

## 4. 验证计划

1. `node tools/check-init-smoke.mjs`：四变体 + monorepo + 新增 D1 回归全过；
2. 真实复现 D1 修复：`--source . --repo <https> --ref v1.0.0`，`architecture-source.json`
   的 `repository/ref` 分别为该 HTTPS 地址与 `v1.0.0`，且 `git fetch` 可解析；
3. 真实验证 D3：不传 `--source`、默认来源 clone 默认 tag（`--no-install --no-git --skip-check`），
   断言走 HTTPS 成功；`--repo` 指定 SSH 时成功；
4. `node tools/materialize.mjs && git diff --exit-code`（本修复不涉及物化产物，应无 diff）；
5. `node tools/check-toolchain.mjs`、`node tools/check-doc-links.mjs` 保持绿；
6. D4 无 Windows 机，按已知限制记录，代码用 `basename` 消除平台差异。

## 5. 回滚

改动集中在两个脚本与一份技能文档，`git revert` 对应提交即可；不涉及物化产物与依赖锁文件。

## 6. 遗留

- 远程全链路验证需要仓库存在比 `v1.0.0` 更新的 tag（`v1.0.0` 落后 HEAD 一个提交，
  `.agents` 文档为旧版）。修复完成后需先发 `v1.0.1` 再跑远程初始化验证。
- Windows 行为本次仅静态修复，未在 Windows 真机验证。

## 7. 实施与验证记录（2026-11-30）

| 项       | 命令 / 场景                                  | 结果                                                                                         |
| -------- | -------------------------------------------- | -------------------------------------------------------------------------------------------- |
| 冒烟     | `node tools/check-init-smoke.mjs`            | 通过：spa、ssr、rn、monorepo、来源记录                                                       |
| D1       | `--source . --repo <https> --ref v1.0.0`     | `architecture-source.json` 记 `https…` + `v1.0.0`；`git fetch <repository> v1.0.0` exit 0    |
| D3 正向  | 不传 `--source`（默认来源）                  | 走 HTTPS clone `v1.0.0`（commit `300fdba`，约 3.6s）                                         |
| D3 显式  | `--repo git@github.com:…`                    | 显式 SSH 成功，记录该 SSH 地址                                                               |
| 物化一致 | `node tools/materialize.mjs` 后 `git status` | 仅本次 3 个源文件 + 本方案；`skeletons/*/docs/rules`、`scripts`、`rules`、`manifests` 无变化 |
| 文档链接 | `node tools/check-doc-links.mjs`             | 199 篇 / 432 条链接通过                                                                      |
| 工具链   | `node tools/check-toolchain.mjs`             | Node 24 / pnpm 12.4.1 一致                                                                   |

说明：以 `--source` 指向本地工作树并同时给 `--ref` 时，`commit` 记的是本地 HEAD（内容真实来源），
与 tag 指向的 commit 可能不同；技能流程先 clone 到 tag 再 `--source <tmp>`，二者一致。

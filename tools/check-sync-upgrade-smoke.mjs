#!/usr/bin/env node
/**
 * 同步/升级引擎冒烟测试。
 *
 * 用两个本地 tag 模拟骨架版本，验证：
 * - rules 默认同步；
 * - managed 先出计划，冲突/未确认时拒绝写入；
 * - upgrade 必须先 plan，apply 需要 --plan-file + --confirm；
 * - apply 后更新 source ref、rules lock，且不碰 README/业务代码。
 *
 * 用法：node tools/check-sync-upgrade-smoke.mjs
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import process from 'node:process';

const ROOT = process.cwd();
const failures = [];

/**
 * 记录失败。
 *
 * @param {string} message - 失败描述。
 * @returns {void}
 */
function fail(message) {
  failures.push(message);
}

/**
 * 断言条件。
 *
 * @param {boolean} condition - 条件。
 * @param {string} message - 失败描述。
 * @returns {void}
 */
function expect(condition, message) {
  if (!condition) {
    fail(message);
  }
}

/**
 * 执行 git 命令。
 *
 * @param {string} cwd - 目录。
 * @param {string[]} args - 参数。
 * @returns {string} 输出。
 */
function git(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
}

/**
 * 执行 Node CLI 并返回退出码。
 *
 * @param {string[]} args - 参数。
 * @returns {{ status: number, stdout: string, stderr: string }} 结果。
 */
function runNode(args) {
  const result = spawnSync(process.execPath, args, { encoding: 'utf8' });
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

/**
 * 写入文件并创建父目录。
 *
 * @param {string} filePath - 文件路径。
 * @param {string} content - 内容。
 * @returns {void}
 */
function write(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, content);
}

/**
 * 从某个 tag 导出文件到项目目录。
 *
 * @param {string} repo - 仓库目录。
 * @param {string} tag - tag。
 * @param {string} project - 项目目录。
 * @param {string[]} paths - 文件列表。
 * @returns {void}
 */
function exportFiles(repo, tag, project, paths) {
  for (const relativePath of paths) {
    const content = execFileSync('git', ['-C', repo, 'show', `${tag}:skeletons/spa/${relativePath}`], {
      encoding: 'utf8',
    });
    write(join(project, relativePath), content);
  }
}

/**
 * 创建模拟骨架仓库。
 *
 * @param {string} repo - 仓库目录。
 * @returns {{ v1: string, v2: string }} 两个 commit。
 */
function createRepo(repo) {
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-q', repo]);
  git(repo, ['config', 'user.email', 'smoke@example.com']);
  git(repo, ['config', 'user.name', 'smoke']);

  const files = {
    'skeletons/spa/scripts/build.sh': '#!/usr/bin/env bash\necho v1\n',
    'skeletons/spa/docs/rules/a.md': '# rule a\n',
    'skeletons/spa/package.json': '{"name":"smoke","scripts":{"build":"v1"},"dependencies":{"a":"1.0.0"}}\n',
    'skeletons/spa/config/deploy/release.json': '{"projectId":"smoke","appRoot":"/srv/smoke"}\n',
    'skeletons/spa/src/shared/x.ts': 'export const x = 1;\n',
    'skeletons/spa/README.md': '# readme v1\n',
  };
  for (const [relativePath, content] of Object.entries(files)) {
    write(join(repo, relativePath), content);
  }
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-qm', 'v1']);
  git(repo, ['tag', 'v1.0.0']);

  const updated = {
    'skeletons/spa/scripts/build.sh': '#!/usr/bin/env bash\necho v2\n',
    'skeletons/spa/docs/rules/b.md': '# rule b\n',
    'skeletons/spa/package.json':
      '{"name":"smoke","scripts":{"build":"v2","lint":"v2"},"dependencies":{"a":"2.0.0","b":"1.0.0"}}\n',
    'skeletons/spa/config/deploy/release.json': '{"projectId":"smoke","appRoot":"/srv/smoke","webRoot":"/var/www"}\n',
    'skeletons/spa/src/shared/x.ts': 'export const x = 2;\n',
    'skeletons/spa/README.md': '# readme v2\n',
  };
  for (const [relativePath, content] of Object.entries(updated)) {
    write(join(repo, relativePath), content);
  }
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-qm', 'v2']);
  git(repo, ['tag', 'v1.1.0']);

  return {
    v1: git(repo, ['rev-parse', 'v1.0.0']).trim(),
    v2: git(repo, ['rev-parse', 'v1.1.0']).trim(),
  };
}

/**
 * 创建来源为 v1 的项目。
 *
 * @param {string} repo - 仓库目录。
 * @param {string} project - 项目目录。
 * @param {string} commit - 来源 commit。
 * @returns {void}
 */
function createProject(repo, project, commit) {
  const paths = [
    'scripts/build.sh',
    'docs/rules/a.md',
    'package.json',
    'config/deploy/release.json',
    'src/shared/x.ts',
    'README.md',
  ];
  exportFiles(repo, 'v1.0.0', project, paths);
  write(
    join(project, '.agents/architecture-source.json'),
    `${JSON.stringify({ schemaVersion: 2, variant: 'spa', repository: repo, ref: 'v1.0.0', commit }, null, 2)}\n`,
  );
}

const workdir = mkdtempSync(join(tmpdir(), 'skeleton-sync-smoke-'));

try {
  const repo = join(workdir, 'repo');
  const { v1, v2 } = createRepo(repo);

  // 1) 规则默认同步
  const project = join(workdir, 'project');
  createProject(repo, project, v1);
  const syncBase = [join(ROOT, 'tools/sync-architecture.mjs'), '--root', project, '--source', repo, '--to', 'v1.1.0'];

  const rulesCheck = runNode([...syncBase, '--scope', 'rules', '--check']);
  expect(rulesCheck.status === 0, `rules check 应通过，实际 ${rulesCheck.status}: ${rulesCheck.stderr}`);
  const rulesApply = runNode([...syncBase, '--scope', 'rules', '--apply']);
  expect(rulesApply.status === 0, `rules apply 应通过，实际 ${rulesApply.status}: ${rulesApply.stderr}`);
  expect(existsSync(join(project, 'docs/rules/b.md')), 'rules apply 未写入 b.md');

  // 2) managed 冲突与确认
  write(join(project, 'scripts/build.sh'), '#!/usr/bin/env bash\necho local\n');
  const managedCheck = runNode([...syncBase, '--scope', 'managed', '--check']);
  expect(managedCheck.status === 2, `managed check 应返回 2，实际 ${managedCheck.status}`);
  const managedNoConfirm = runNode([...syncBase, '--scope', 'managed', '--apply']);
  expect(managedNoConfirm.status === 2, `managed 未确认应返回 2，实际 ${managedNoConfirm.status}`);
  expect(
    readFileSync(join(project, 'scripts/build.sh'), 'utf8').includes('local'),
    'managed 未确认时不应改写 build.sh',
  );

  const managedApply = runNode([
    ...syncBase,
    '--scope',
    'managed',
    '--apply',
    '--confirm-managed',
    '--accept',
    'scripts/build.sh',
  ]);
  expect(managedApply.status === 0, `managed apply 应通过，实际 ${managedApply.status}: ${managedApply.stderr}`);
  expect(readFileSync(join(project, 'scripts/build.sh'), 'utf8').includes('echo v2'), 'managed 未采用上游 build.sh');
  expect(readFileSync(join(project, 'package.json'), 'utf8').includes('"lint"'), 'package.json 未合并新脚本');
  expect(
    readFileSync(join(project, 'config/deploy/release.json'), 'utf8').includes('webRoot'),
    'release.json 未补新增键',
  );
  expect(readFileSync(join(project, 'src/shared/x.ts'), 'utf8').includes('x = 2'), 'src/shared 未同步');
  expect(readFileSync(join(project, 'README.md'), 'utf8').includes('v1'), 'README 不应被同步修改');

  // 3) upgrade：plan -> confirm -> apply
  const upgradeProject = join(workdir, 'upgrade-project');
  createProject(repo, upgradeProject, v1);
  write(join(upgradeProject, 'scripts/build.sh'), '#!/usr/bin/env bash\necho local\n');
  const planFile = join(workdir, 'upgrade-plan.json');
  const upgradePlan = runNode([
    join(ROOT, 'tools/upgrade.mjs'),
    '--root',
    upgradeProject,
    '--source',
    repo,
    '--to',
    'v1.1.0',
    '--plan-file',
    planFile,
  ]);
  expect(upgradePlan.status === 0, `upgrade plan 应通过，实际 ${upgradePlan.status}: ${upgradePlan.stderr}`);
  expect(existsSync(planFile), 'upgrade plan 未落盘');
  const planDocument = JSON.parse(readFileSync(planFile, 'utf8'));
  expect(planDocument.targetCommit === v2, 'upgrade plan 的 targetCommit 不正确');
  expect(planDocument.risks.delta === 'minor', `upgrade 风险级别应为 minor，实际 ${planDocument.risks.delta}`);

  const upgradeNoConfirm = runNode([
    join(ROOT, 'tools/upgrade.mjs'),
    '--root',
    upgradeProject,
    '--source',
    repo,
    '--apply',
    '--plan-file',
    planFile,
  ]);
  expect(upgradeNoConfirm.status === 2, `upgrade 未确认应返回 2，实际 ${upgradeNoConfirm.status}`);

  const upgradeApply = runNode([
    join(ROOT, 'tools/upgrade.mjs'),
    '--root',
    upgradeProject,
    '--source',
    repo,
    '--apply',
    '--plan-file',
    planFile,
    '--confirm',
    '--accept',
    'scripts/build.sh',
    '--no-install',
    '--no-verify',
  ]);
  expect(upgradeApply.status === 0, `upgrade apply 应通过，实际 ${upgradeApply.status}: ${upgradeApply.stderr}`);

  const source = JSON.parse(readFileSync(join(upgradeProject, '.agents/architecture-source.json'), 'utf8'));
  expect(source.ref === 'v1.1.0', `source ref 未更新，实际 ${source.ref}`);
  expect(source.commit === v2, 'source commit 未更新');
  const lock = JSON.parse(readFileSync(join(upgradeProject, '.agents/architecture-rules-lock.json'), 'utf8'));
  expect(Object.keys(lock.files).length >= 2, 'upgrade 后 rules lock 未包含新规则');
  expect(lock.sourceCommit === v2, 'upgrade 后 rules lock 的 sourceCommit 不正确');
  expect(readFileSync(join(upgradeProject, 'docs/rules/b.md'), 'utf8').includes('rule b'), 'upgrade 未同步新规则');
  expect(readFileSync(join(upgradeProject, 'README.md'), 'utf8').includes('v1'), 'upgrade 不应修改 README');

  // 4) package.json 同键双改：--keep 保留本地，冲突可解
  const mergeProject = join(workdir, 'merge-project');
  createProject(repo, mergeProject, v1);
  const localPackage = JSON.parse(readFileSync(join(mergeProject, 'package.json'), 'utf8'));
  localPackage.scripts.build = 'local';
  write(join(mergeProject, 'package.json'), `${JSON.stringify(localPackage, null, 2)}\n`);
  write(join(mergeProject, 'scripts/build.sh'), '#!/usr/bin/env bash\necho local\n');
  const mergePlanFile = join(workdir, 'merge-plan.json');
  runNode([
    join(ROOT, 'tools/upgrade.mjs'),
    '--root',
    mergeProject,
    '--source',
    repo,
    '--to',
    'v1.1.0',
    '--plan-file',
    mergePlanFile,
  ]);
  const mergePlan = JSON.parse(readFileSync(mergePlanFile, 'utf8'));
  const packageEntry = mergePlan.plan.entries.find((entry) => entry.path === 'package.json');
  expect(packageEntry.status === 'merge-conflict', 'package.json 同键双改应产生 merge-conflict');
  const mergeApply = runNode([
    join(ROOT, 'tools/upgrade.mjs'),
    '--root',
    mergeProject,
    '--source',
    repo,
    '--apply',
    '--plan-file',
    mergePlanFile,
    '--confirm',
    '--accept',
    'scripts/build.sh',
    '--keep',
    'package.json',
    '--no-install',
    '--no-verify',
  ]);
  expect(mergeApply.status === 0, `merge-conflict --keep 应通过，实际 ${mergeApply.status}: ${mergeApply.stderr}`);
  expect(
    JSON.parse(readFileSync(join(mergeProject, 'package.json'), 'utf8')).scripts.build === 'local',
    '--keep package.json 未保留本地脚本',
  );
  // 5) 拒绝回退：目标 tag 比当前基准旧时必须失败，而不是把受管文件降级
  const downgradeProject = join(workdir, 'downgrade-project');
  exportFiles(repo, 'v1.1.0', downgradeProject, [
    'scripts/build.sh',
    'docs/rules/a.md',
    'docs/rules/b.md',
    'package.json',
    'config/deploy/release.json',
    'src/shared/x.ts',
    'README.md',
  ]);
  write(
    join(downgradeProject, '.agents/architecture-source.json'),
    `${JSON.stringify({ schemaVersion: 2, variant: 'spa', repository: repo, ref: 'v1.1.0', commit: v2 }, null, 2)}\n`,
  );

  const downgradeSync = runNode([
    join(ROOT, 'tools/sync-architecture.mjs'),
    '--root',
    downgradeProject,
    '--source',
    repo,
    '--to',
    'v1.0.0',
    '--scope',
    'rules',
    '--check',
  ]);
  expect(downgradeSync.status !== 0, `同步到更旧 tag 应失败，实际 ${downgradeSync.status}`);
  expect(downgradeSync.stderr.includes('旧'), `同步回退的失败信息应说明目标更旧，实际：${downgradeSync.stderr}`);

  const downgradeUpgrade = runNode([
    join(ROOT, 'tools/upgrade.mjs'),
    '--root',
    downgradeProject,
    '--source',
    repo,
    '--to',
    'v1.0.0',
  ]);
  expect(downgradeUpgrade.status !== 0, `升级到更旧 tag 应失败，实际 ${downgradeUpgrade.status}`);
  expect(downgradeUpgrade.stderr.includes('旧'), `升级回退的失败信息应说明目标更旧，实际：${downgradeUpgrade.stderr}`);
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
} finally {
  rmSync(workdir, { recursive: true, force: true });
}

if (failures.length > 0) {
  process.stderr.write(`同步/升级冒烟测试失败（${failures.length} 项）：\n`);
  for (const message of failures) {
    process.stderr.write(`  - ${message}\n`);
  }
  process.exitCode = 1;
} else {
  process.stdout.write('同步/升级冒烟测试通过：rules 默认同步、managed 计划确认、upgrade plan/confirm/apply。\n');
}

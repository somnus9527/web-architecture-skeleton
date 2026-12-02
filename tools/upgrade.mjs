#!/usr/bin/env node
/**
 * 骨架版本升级：先产出计划与风险，用户确认后再 apply。
 *
 * 用法：
 *   node tools/upgrade.mjs --root <project> [--to <tag>] [--source <skeleton repo>]
 *   node tools/upgrade.mjs --root <project> --apply --plan-file .agents/upgrade-plan.json --confirm
 *     [--accept <path>]... [--keep <path>]... [--no-install] [--no-verify]
 *
 * 退出码：0 完成；1 执行失败；2 仍有冲突或缺少确认。
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import {
  applyPlan,
  assertPlanStillValid,
  buildPlan,
  cloneRepository,
  computePlanHash,
  isAncestor,
  latestTag,
  normalizeManagedPath,
  readPlan,
  readProjectSource,
  resolveCommit,
  rulesLockFromCommit,
  updateSourceRef,
  versionDelta,
  writeJson,
} from './lib/managed-sync.mjs';

/**
 * 读取命令行参数。
 *
 * @returns {Record<string, any>} 参数。
 */
function parseArguments() {
  const args = process.argv.slice(2);
  const options = {
    root: process.cwd(),
    to: null,
    source: null,
    apply: false,
    planFile: '.agents/upgrade-plan.json',
    confirm: false,
    accept: [],
    keep: [],
    noInstall: false,
    noVerify: false,
  };

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--apply') {
      options.apply = true;
    } else if (argument === '--confirm') {
      options.confirm = true;
    } else if (argument === '--no-install') {
      options.noInstall = true;
    } else if (argument === '--no-verify') {
      options.noVerify = true;
    } else if (['--root', '--to', '--source', '--plan-file', '--accept', '--keep'].includes(argument)) {
      const value = args[index + 1];
      if (!value || value.startsWith('--')) {
        throw new Error(`${argument} 需要一个值。`);
      }
      const key = argument.slice(2).replace(/-([a-z])/gu, (_, letter) => letter.toUpperCase());
      if (key === 'accept' || key === 'keep') {
        options[key].push(value);
      } else {
        options[key] = value;
      }
      index += 1;
    } else {
      throw new Error(`未知参数: ${argument}`);
    }
  }

  options.root = resolve(options.root);

  return options;
}

/**
 * 输出升级计划和风险。
 *
 * @param {object} plan - 计划。
 * @param {object} risks - 风险摘要。
 * @returns {void}
 */
function printPlan(plan, risks) {
  const { summary } = plan;
  process.stdout.write(
    `骨架升级计划\n` +
      `variant: ${plan.variant}\n` +
      `base: ${risks.baseRef} @ ${plan.baseCommit.slice(0, 12)}\n` +
      `target: ${risks.targetRef} @ ${plan.targetCommit.slice(0, 12)}（${risks.delta}）\n` +
      `add=${summary.add} update=${summary.update} delete=${summary.delete} merge=${summary.merge} ` +
      `keep-local=${summary['keep-local']} local-deleted=${summary['local-deleted']} ` +
      `unchanged=${summary.unchanged} conflicts=${summary.conflict}\n`,
  );

  for (const entry of plan.entries) {
    if (entry.status === 'unchanged') {
      continue;
    }
    const label =
      entry.status === 'conflict' || entry.status === 'merge-conflict'
        ? '冲突'
        : entry.status === 'merge'
          ? '合并'
          : entry.status === 'keep-local'
            ? '保留本地'
            : entry.status === 'local-deleted'
              ? '本地已删除'
              : entry.status;
    const reason = entry.reason ? `：${entry.reason}` : '';
    const changes = entry.changes?.length ? `（${entry.changes.join('，')}）` : '';
    process.stdout.write(`- [${label}] ${entry.path}${reason}${changes}\n`);
  }

  if (plan.manual?.length) {
    process.stdout.write('\n需要手动合并（项目自有，不自动同步）：\n');
    for (const relativePath of plan.manual) {
      process.stdout.write(`- ${relativePath}：对照目标版本的同名文件，手工补上差异项\n`);
    }
  }

  process.stdout.write('\n风险与影响：\n');
  if (risks.delta === 'major') {
    process.stdout.write('- 主版本升级：默认策略可能变化，必须逐条阅读发布说明并跑完整质量门禁。\n');
  }
  if (risks.scripts.length > 0) {
    process.stdout.write(`- 构建/发布脚本变化：${risks.scripts.join('、')}\n`);
  }
  if (risks.packageChanges.length > 0) {
    process.stdout.write(`- package.json：${risks.packageChanges.join('；')}\n`);
  }
  if (risks.releaseChanges.length > 0) {
    process.stdout.write(`- release.json 新增配置：${risks.releaseChanges.join('、')}\n`);
  }
  if (risks.conflicts.length > 0) {
    process.stdout.write(`- 冲突 ${risks.conflicts.length} 项，必须逐项决策后才能 apply。\n`);
  }
  process.stdout.write(
    '- apply 会更新 architecture-source.json 与 rules lock，并默认执行 pnpm install + quality:check。\n',
  );
}

/**
 * 构建风险摘要。
 *
 * @param {object} plan - 计划。
 * @param {string} baseRef - 项目来源 ref。
 * @param {string} targetRef - 目标 ref。
 * @returns {object} 风险摘要。
 */
function buildRisks(plan, baseRef, targetRef) {
  const scripts = plan.entries
    .filter((entry) => entry.path.startsWith('scripts/') && ['add', 'update', 'delete'].includes(entry.status))
    .map((entry) => `${entry.path}(${entry.status})`);
  const packageEntry = plan.entries.find((entry) => entry.path === 'package.json');
  const releaseEntry = plan.entries.find((entry) => entry.path === 'config/deploy/release.json');

  return {
    baseRef,
    targetRef,
    delta: versionDelta(baseRef, targetRef),
    scripts,
    packageChanges: packageEntry?.changes ?? [],
    releaseChanges: releaseEntry?.changes ?? [],
    conflicts: plan.conflicts.map((entry) => entry.path),
  };
}

/**
 * 执行升级计划或 apply。
 *
 * @returns {void}
 */
function main() {
  const options = parseArguments();

  if (!options.apply) {
    createPlan(options);
    return;
  }

  applyUpgrade(options);
}

/**
 * 生成计划并写入 .agents/upgrade-plan.json。
 *
 * @param {Record<string, any>} options - 参数。
 * @returns {void}
 */
function createPlan(options) {
  const source = readProjectSource(options.root);
  const clone = options.source ? null : cloneRepository(source.repository);

  try {
    const repoRoot = options.source ? resolve(options.source) : clone.repoRoot;
    const baseCommit = source.commit ?? resolveCommit(repoRoot, source.ref);
    const targetRef =
      options.to === 'latest' ? (latestTag(repoRoot) ?? source.ref) : (options.to ?? latestTag(repoRoot) ?? source.ref);
    const targetCommit = resolveCommit(repoRoot, targetRef);

    if (targetCommit !== baseCommit && isAncestor(repoRoot, targetCommit, baseCommit)) {
      throw new Error(
        `没有可升级的版本：目标 ${targetRef}（${targetCommit.slice(0, 12)}）比当前基准 ${source.ref}（${baseCommit.slice(0, 12)}）旧；` +
          '请先把新 tag 推到远端，或用 --to 指定更新的 ref。',
      );
    }

    if (targetCommit === baseCommit) {
      process.stdout.write(`已是最新：${source.ref} @ ${baseCommit.slice(0, 12)}\n`);
      return;
    }

    const plan = buildPlan({
      projectRoot: options.root,
      repoRoot,
      baseCommit,
      targetCommit,
      variant: source.variant,
      scope: 'all',
    });
    const risks = buildRisks(plan, source.ref, targetRef);
    const planPath =
      options.planFile === '.agents/upgrade-plan.json'
        ? join(options.root, options.planFile)
        : resolve(options.planFile);
    writeJson(planPath, {
      kind: 'upgrade',
      schemaVersion: 1,
      repository: source.repository,
      variant: source.variant,
      baseRef: source.ref,
      targetRef,
      baseCommit,
      targetCommit,
      plan,
      risks,
      createdAt: new Date().toISOString(),
    });

    printPlan(plan, risks);
    process.stdout.write(
      `\n计划已写入：${planPath}\n确认后执行：\n  node tools/upgrade.mjs --root ${options.root} --apply --plan-file ${options.planFile} --confirm\n`,
    );
  } finally {
    clone?.cleanup();
  }
}

/**
 * 执行已确认的升级计划。
 *
 * @param {Record<string, any>} options - 参数。
 * @returns {void}
 */
function applyUpgrade(options) {
  if (!options.confirm) {
    process.stderr.write('apply 需要显式 --confirm；请先审阅计划与风险。\n');
    process.exitCode = 2;
    return;
  }

  const planPath =
    options.planFile === '.agents/upgrade-plan.json' ? join(options.root, options.planFile) : resolve(options.planFile);
  if (!existsSync(planPath)) {
    throw new Error(`计划文件不存在: ${planPath}`);
  }
  const document = JSON.parse(readFileSync(planPath, 'utf8'));
  if (document.kind !== 'upgrade') {
    throw new Error(`${planPath} 不是 upgrade 计划。`);
  }

  const { plan } = document;
  const source = readProjectSource(options.root);
  const clone = options.source ? null : cloneRepository(document.repository);

  try {
    const repoRoot = options.source ? resolve(options.source) : clone.repoRoot;
    assertPlanStillValid(plan, options.root);

    const decisions = new Map();
    for (const relativePath of options.accept) {
      decisions.set(normalizeManagedPath(relativePath), 'upstream');
    }
    for (const relativePath of options.keep) {
      decisions.set(normalizeManagedPath(relativePath), 'local');
    }

    const unresolved = plan.conflicts.filter((entry) => !decisions.has(entry.path));
    if (unresolved.length > 0) {
      process.stderr.write('存在未决策的冲突，未写入任何文件：\n');
      for (const entry of unresolved) {
        process.stderr.write(`  - ${entry.path}\n`);
      }
      process.exitCode = 2;
      return;
    }

    const result = applyPlan({ projectRoot: options.root, repoRoot, plan, decisions });
    const packageChanged = result.written.includes('package.json');

    updateSourceRef(options.root, document.targetRef, document.targetCommit);
    writeJson(
      join(options.root, '.agents', 'architecture-rules-lock.json'),
      rulesLockFromCommit(repoRoot, document.targetCommit, source.variant),
    );
    writeJson(join(options.root, '.agents', 'upgrade-report.json'), {
      schemaVersion: 1,
      baseRef: document.baseRef,
      targetRef: document.targetRef,
      baseCommit: document.baseCommit,
      targetCommit: document.targetCommit,
      planHash: computePlanHash(plan),
      appliedAt: new Date().toISOString(),
      written: result.written,
      deleted: result.deleted,
      unresolved: result.unresolved,
    });

    process.stdout.write(
      `\n升级完成：写入 ${result.written.length}，删除 ${result.deleted.length}，更新 source 至 ${document.targetRef}。\n`,
    );

    if (packageChanged && !options.noInstall) {
      process.stdout.write('package.json 有变化，执行 pnpm install...\n');
      run('pnpm', ['install'], options.root);
    }

    if (!options.noVerify) {
      process.stdout.write('执行 pnpm quality:check...\n');
      run('pnpm', ['quality:check'], options.root);
    }

    process.stdout.write('升级验证通过。请检查 git diff 后提交。\n');
  } finally {
    clone?.cleanup();
  }
}

/**
 * 在项目目录执行命令并转发输出。
 *
 * @param {string} command - 命令。
 * @param {string[]} args - 参数。
 * @param {string} cwd - 工作目录。
 * @returns {void}
 */
function run(command, args, cwd) {
  execFileSync(command, args, { cwd, stdio: 'inherit' });
}

try {
  main();
} catch (error) {
  const detail = error instanceof Error ? error.message : String(error);
  process.stderr.write(`骨架升级失败: ${detail}\n`);
  process.exitCode = 1;
}

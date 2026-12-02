#!/usr/bin/env node
/**
 * 同步骨架受管文件：规则默认同步；脚本/配置/门禁先出计划，确认无冲突后才允许 apply。
 *
 * 用法：
 *   node tools/sync-architecture.mjs --root <project> [--to <tag>] [--scope rules|managed|all] [--check]
 *   node tools/sync-architecture.mjs --root <project> --scope all --apply --confirm-managed
 *     [--accept <path>]... [--keep <path>]... [--source <skeleton repo>] [--json <plan>]
 *
 * 退出码：0 无差异/已完成；1 执行失败；2 存在冲突或需要确认。
 */

import { join, resolve } from 'node:path';
import process from 'node:process';
import {
  applyPlan,
  buildPlan,
  cloneRepository,
  computePlanHash,
  isAncestor,
  latestTag,
  normalizeManagedPath,
  readProjectSource,
  resolveCommit,
  rulesLockFromCommit,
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
    scope: 'rules',
    mode: 'check',
    to: null,
    source: null,
    json: null,
    confirmManaged: false,
    accept: [],
    keep: [],
  };

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--check') {
      options.mode = 'check';
    } else if (argument === '--apply') {
      options.mode = 'apply';
    } else if (argument === '--confirm-managed') {
      options.confirmManaged = true;
    } else if (['--root', '--scope', '--to', '--source', '--json', '--accept', '--keep'].includes(argument)) {
      const value = args[index + 1];
      if (!value || value.startsWith('--')) {
        throw new Error(`${argument} 需要一个值。`);
      }
      const key = argument.slice(2);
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

  if (!['rules', 'managed', 'all'].includes(options.scope)) {
    throw new Error('--scope 只能是 rules、managed 或 all。');
  }
  options.root = resolve(options.root);

  return options;
}

/**
 * 输出计划摘要。
 *
 * @param {object} plan - 计划。
 * @param {string} baseRef - 项目来源 ref。
 * @param {string} targetRef - 目标 ref。
 * @param {'check' | 'apply'} mode - 模式。
 * @returns {void}
 */
function printPlan(plan, baseRef, targetRef, mode) {
  const { summary } = plan;
  process.stdout.write(
    `${mode === 'apply' ? '受管文件同步' : '受管文件检查'}\n` +
      `variant: ${plan.variant}\n` +
      `scope: ${plan.scope}\n` +
      `base: ${baseRef} @ ${plan.baseCommit.slice(0, 12)}\n` +
      `target: ${targetRef} @ ${plan.targetCommit.slice(0, 12)}\n` +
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

  if (plan.conflicts.length > 0) {
    process.stdout.write(
      `\n冲突 ${plan.conflicts.length} 项；可用 --accept <path>（取上游）或 --keep <path>（保留本地）逐项决策。\n`,
    );
  }
}

/**
 * 执行同步。
 *
 * @returns {void}
 */
function main() {
  const options = parseArguments();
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
        `目标 ${targetRef}（${targetCommit.slice(0, 12)}）比当前基准 ${source.ref}（${baseCommit.slice(0, 12)}）旧，拒绝回退；` +
          '请先把新 tag 推到远端，或用 --to 指定不早于当前基准的 ref。',
      );
    }

    const plan = buildPlan({
      projectRoot: options.root,
      repoRoot,
      baseCommit,
      targetCommit,
      variant: source.variant,
      scope: options.scope,
    });

    if (options.json) {
      writeJson(resolve(options.json), { kind: 'sync', baseRef: source.ref, targetRef, ...plan });
    }

    printPlan(plan, source.ref, targetRef, options.mode);

    if (options.mode === 'check') {
      process.exitCode = plan.conflicts.length > 0 ? 2 : 0;
      return;
    }

    if (options.scope !== 'rules' && !options.confirmManaged) {
      process.stderr.write('脚本/配置/门禁同步需要先确认计划：加 --confirm-managed 后再执行 --apply。\n');
      process.exitCode = 2;
      return;
    }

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
    if (options.scope !== 'managed') {
      writeJson(
        join(options.root, '.agents', 'architecture-rules-lock.json'),
        rulesLockFromCommit(repoRoot, targetCommit, source.variant),
      );
    }
    writeJson(join(options.root, '.agents', 'sync-report.json'), {
      schemaVersion: 1,
      scope: options.scope,
      baseRef: source.ref,
      targetRef,
      baseCommit,
      targetCommit,
      planHash: computePlanHash(plan),
      createdAt: new Date().toISOString(),
      ...result,
    });

    process.stdout.write(
      `\n同步完成：写入 ${result.written.length}，删除 ${result.deleted.length}，冲突未解决 ${result.unresolved.length}。\n`,
    );
    if (targetRef !== source.ref) {
      process.stdout.write(
        `注意：本次只同步受管文件，architecture-source.json 仍指向 ${source.ref}；完整版本升级请使用 upgrade-project。\n`,
      );
    }
  } finally {
    clone?.cleanup();
  }
}

try {
  main();
} catch (error) {
  const detail = error instanceof Error ? error.message : String(error);
  process.stderr.write(`受管文件同步失败: ${detail}\n`);
  process.exitCode = 1;
}

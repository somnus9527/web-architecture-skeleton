#!/usr/bin/env node
/**
 * 源侧格式检查。
 *
 * 变体门禁里的 `prettier --check .` 只覆盖 `skeletons/<variant>/` 内部，管不到这些源：
 * `tools/project/scripts/` 物化成各变体的 `scripts/`，`rules/` 与 `templates/` 物化成
 * `docs/rules/`，`shared-assets/` 物化成源码。源文件格式不对时，四个变体的
 * format:check 要等物化 + 推送后才在 CI 里报错，反馈慢且归因绕。
 *
 * 因此这里在源侧跑两段 prettier：
 *   1. 仓库根的源目录（`TARGETS`），覆盖会进交付物、但不进任何变体门禁的文件；
 *   2. 四个变体目录内部的 `prettier --check .`，覆盖只会在 CI 质量矩阵里才暴露的问题。
 *
 * 第 2 段不能改成在仓库根扫 `skeletons/`：prettier 按 cwd 读 `.gitignore` 与
 * `.prettierignore`，变体里的生成物（`test-results/`、`THIRD_PARTY_NOTICES.md`、
 * `docs/error-codes.md`、`next-env.d.ts`）只有变体自己的忽略规则能排除，根级扫描会把它们
 * 误报成格式问题。进目录跑同时保证各变体的 `.prettierrc.json` 生效。
 *
 * prettier 版本不在这里另写一份：取 `skeletons/spa/pnpm-lock.yaml` 里解析出的版本，
 * 并校验四个变体的 `devDependencies.prettier` 声明一致。本机有装好的 prettier 就直接用，
 * 没有（如 CI）就用 `pnpm dlx prettier@<版本>`。
 *
 * 用法：
 *   node tools/check-source-format.mjs           # 只检查
 *   node tools/check-source-format.mjs --write   # 就地格式化
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';

const ROOT = process.cwd();
const SKELETON_ROOT = 'skeletons';

/** 检查范围：这些源会物化进骨架或直接构成交付文档，且不在变体门禁的覆盖内。 */
const TARGETS = [
  'tools',
  'rules',
  'skills',
  'manifests',
  'docs',
  'shared-assets',
  'templates',
  'AGENTS.md',
  'README.md',
];

/** prettier 版本的唯一来源。 */
const LOCKFILE = `${SKELETON_ROOT}/spa/pnpm-lock.yaml`;

const failures = [];

/**
 * 列出变体名（含 package.json 的 skeleton 目录）。
 *
 * @returns {string[]} 变体名。
 */
function listSkeletons() {
  return readdirSync(join(ROOT, SKELETON_ROOT), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(ROOT, SKELETON_ROOT, entry.name, 'package.json')))
    .map((entry) => entry.name)
    .sort();
}

/**
 * 从锁文件解析 prettier 的解析版本。
 *
 * @returns {string | null} 版本号，解析不到时返回 null。
 */
function resolvePrettierVersion() {
  const lockfile = join(ROOT, LOCKFILE);
  if (!existsSync(lockfile)) {
    failures.push(`${LOCKFILE} 不存在，无法确定 prettier 版本`);
    return null;
  }

  const match = readFileSync(lockfile, 'utf8').match(/^\s+prettier@(\d+\.\d+\.\d+):$/mu);
  if (!match) {
    failures.push(`${LOCKFILE} 里没有 prettier 的解析版本`);
    return null;
  }

  return match[1];
}

/**
 * 校验各变体声明的 prettier 范围一致。
 *
 * @returns {void}
 */
function checkDeclaredRanges() {
  const ranges = new Map();

  for (const variant of listSkeletons()) {
    const manifest = JSON.parse(readFileSync(join(ROOT, SKELETON_ROOT, variant, 'package.json'), 'utf8'));
    const range = manifest.devDependencies?.prettier;
    if (!range) {
      failures.push(`${SKELETON_ROOT}/${variant}/package.json 未声明 devDependencies.prettier`);
      continue;
    }
    ranges.set(variant, range);
  }

  const distinct = [...new Set(ranges.values())];
  if (distinct.length > 1) {
    const detail = [...ranges].map(([variant, range]) => `${variant}=${range}`).join('、');
    failures.push(`各变体的 prettier 版本声明不一致：${detail}`);
  }
}

/**
 * 选出可用的 prettier 命令。
 *
 * @param {string} version - 锁文件解析出的版本。
 * @returns {{ command: string, prefix: string[] }} 命令与固定参数。
 */
function resolveRunner(version) {
  for (const variant of listSkeletons()) {
    const binary = join(ROOT, SKELETON_ROOT, variant, 'node_modules', '.bin', 'prettier');
    if (!existsSync(binary)) {
      continue;
    }

    const probe = spawnSync(binary, ['--version'], { encoding: 'utf8' });
    if (probe.status === 0 && probe.stdout.trim() === version) {
      return { command: binary, prefix: [] };
    }
  }

  return { command: 'pnpm', prefix: ['dlx', `prettier@${version}`] };
}

/**
 * 逐个变体目录跑 prettier，让各变体自己的忽略规则与配置生效。
 *
 * @param {{ command: string, prefix: string[] }} runner - prettier 命令。
 * @param {string} flag - `--check` 或 `--write`。
 * @returns {string[]} 未通过的变体名。
 */
function checkVariantFormats(runner, flag) {
  const failedVariants = [];

  for (const variant of listSkeletons()) {
    const cwd = join(ROOT, SKELETON_ROOT, variant);
    const result = spawnSync(runner.command, [...runner.prefix, flag, '.'], { cwd, stdio: 'inherit' });
    if (result.error || result.status !== 0) {
      failedVariants.push(variant);
    }
  }

  return failedVariants;
}

const write = process.argv.includes('--write');
const version = resolvePrettierVersion();
checkDeclaredRanges();

if (failures.length > 0) {
  process.stderr.write(`源侧格式检查无法执行（${failures.length} 处配置问题）：\n`);
  for (const failure of failures) {
    process.stderr.write(`  - ${failure}\n`);
  }
  process.exitCode = 1;
} else {
  const runner = resolveRunner(version);
  const flag = write ? '--write' : '--check';
  const variants = listSkeletons();
  const rootResult = spawnSync(runner.command, [...runner.prefix, flag, ...TARGETS], { cwd: ROOT, stdio: 'inherit' });

  if (rootResult.error) {
    process.stderr.write(`源侧格式检查失败：无法执行 ${runner.command}（${rootResult.error.message}）。\n`);
    process.exitCode = 1;
  } else {
    const failedVariants = checkVariantFormats(runner, flag);

    if (rootResult.status !== 0) {
      process.stderr.write(
        `\n源侧格式检查未通过（prettier ${version}）。修复：node tools/check-source-format.mjs --write\n`,
      );
      process.exitCode = rootResult.status ?? 1;
    } else if (failedVariants.length > 0) {
      process.stderr.write(
        `\n变体格式检查未通过（prettier ${version}）：${failedVariants.join('、')}。` +
          '修复：node tools/check-source-format.mjs --write\n',
      );
      process.exitCode = 1;
    } else {
      process.stdout.write(
        `源侧格式检查通过（prettier ${version}，${TARGETS.length} 个源路径 + ${variants.length} 个变体）。\n`,
      );
    }
  }
}

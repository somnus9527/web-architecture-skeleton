#!/usr/bin/env node
/**
 * 源侧格式检查。
 *
 * 变体门禁里的 `prettier --check .` 只覆盖 `skeletons/<variant>/` 内部，管不到这些源：
 * `tools/project/scripts/` 物化成各变体的 `scripts/`，`rules/` 与 `templates/` 物化成
 * `docs/rules/`，`shared-assets/` 物化成源码。源文件格式不对时，四个变体的
 * format:check 要等物化 + 推送后才在 CI 里报错，反馈慢且归因绕。
 *
 * 因此这里在源侧直接跑一遍 prettier，范围是「会进交付物或不进任何变体门禁」的目录，
 * 骨架目录交给各变体自己的 format:check，不重复检查。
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
  const { command, prefix } = resolveRunner(version);
  const args = [...prefix, write ? '--write' : '--check', ...TARGETS];
  const result = spawnSync(command, args, { cwd: ROOT, stdio: 'inherit' });

  if (result.error) {
    process.stderr.write(`源侧格式检查失败：无法执行 ${command}（${result.error.message}）。\n`);
    process.exitCode = 1;
  } else if (result.status !== 0) {
    process.stderr.write(
      `\n源侧格式检查未通过（prettier ${version}）。修复：node tools/check-source-format.mjs --write\n`,
    );
    process.exitCode = result.status ?? 1;
  } else {
    process.stdout.write(`源侧格式检查通过（prettier ${version}，${TARGETS.length} 个路径）。\n`);
  }
}

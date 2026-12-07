#!/usr/bin/env node
/**
 * monorepo 根的增量检查：只对本次改动命中的 workspace 包跑各自的检查。
 *
 * 用法：node scripts/check-changed-workspace.mjs --base @{push}
 *       node scripts/check-changed-workspace.mjs --staged   # pre-commit，只看暂存区
 *
 * 选档规则：
 * - 包内改动：优先 `check:changed`，其次 `quality:check`，再次 typecheck / lint / test 里存在的子集；
 * - `packages/*` 改动：额外对 apps/* 与 features/* 跑 typecheck（共享包的下游）；
 * - 根目录文件改动：不做包级检查，交给根的结构校验（check:workspace / check:config / check:hygiene）；
 * - `--staged`：pre-commit 模式，只对暂存区命中的包跑各自的 `check:staged`，没有该脚本的包跳过。
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';

const ROOT = process.cwd();
const FALLBACK_SCRIPTS = ['typecheck', 'lint', 'test'];
const DOWNSTREAM_DIRS = ['apps', 'features'];

/**
 * 解析 --base。
 *
 * @returns {string} git diff base。
 */
function readBase() {
  const index = process.argv.indexOf('--base');
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : '@{push}';
}

/**
 * 取变更文件；base 不可用时逐级回退。
 *
 * @param {string} base - 用户给的 base。
 * @returns {string[]} 变更文件（相对仓库根）。
 */
function listChangedFiles(base) {
  const candidates = [base, 'origin/main', 'HEAD~1'];

  for (const candidate of candidates) {
    try {
      return execFileSync('git', ['diff', '--name-only', '--diff-filter=ACMR', `${candidate}...HEAD`], {
        encoding: 'utf8',
      })
        .split('\n')
        .filter(Boolean);
    } catch {
      // 继续尝试下一个 base。
    }
  }

  return [];
}

/**
 * 取暂存区文件（相对当前目录）。
 *
 * @returns {string[]} 暂存文件。
 */
function listStagedFiles() {
  try {
    return execFileSync('git', ['diff', '--cached', '--name-only', '--relative', '--diff-filter=ACMR'], {
      encoding: 'utf8',
    })
      .split('\n')
      .filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * 读 pnpm-workspace.yaml 里的 packages 模式。
 *
 * @returns {string[]} 形如 apps/* 的模式列表。
 */
function readWorkspacePatterns() {
  if (!existsSync('pnpm-workspace.yaml')) {
    return [];
  }

  const patterns = [];
  let inPackages = false;

  for (const line of readFileSync('pnpm-workspace.yaml', 'utf8').split('\n')) {
    if (/^packages:\s*$/u.test(line)) {
      inPackages = true;
      continue;
    }
    if (!inPackages) {
      continue;
    }
    // 遇到下一个顶级键就结束。
    if (/^\S/u.test(line)) {
      break;
    }
    const match = line.match(/^\s+-\s+['"]?([^'"\s]+)['"]?\s*$/u);
    if (match) {
      patterns.push(match[1]);
    }
  }

  return patterns;
}

/**
 * 把 workspace 模式展开成实际包目录。
 *
 * @param {string[]} patterns - packages 模式。
 * @returns {string[]} 包目录（相对仓库根）。
 */
function expandPatterns(patterns) {
  const directories = new Set();

  for (const pattern of patterns) {
    if (pattern.endsWith('/*')) {
      const parent = pattern.slice(0, -2);
      if (!existsSync(parent)) {
        continue;
      }
      for (const entry of readdirSync(parent, { withFileTypes: true })) {
        if (entry.isDirectory() && existsSync(join(parent, entry.name, 'package.json'))) {
          directories.add(`${parent}/${entry.name}`);
        }
      }
      continue;
    }
    if (!pattern.includes('*') && existsSync(join(pattern, 'package.json'))) {
      directories.add(pattern);
    }
  }

  return [...directories];
}

/**
 * 读取每个包的名称与脚本。
 *
 * @param {string[]} directories - 包目录。
 * @returns {Array<{ dir: string, name: string, scripts: Record<string, string> }>} 包信息。
 */
function readPackages(directories) {
  return directories
    .map((dir) => {
      const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
      return { dir, name: manifest.name, scripts: manifest.scripts ?? {} };
    })
    .sort((left, right) => right.dir.length - left.dir.length);
}

/**
 * 找文件命中的包（最长前缀优先，避免嵌套包误判）。
 *
 * @param {string} file - 变更文件。
 * @param {Array<{ dir: string }>} packages - 包列表。
 * @returns {{ dir: string, name: string, scripts: Record<string, string> }|undefined} 命中的包。
 */
function packageOf(file, packages) {
  return packages.find((pkg) => file === `${pkg.dir}/package.json` || file.startsWith(`${pkg.dir}/`));
}

/**
 * 在指定包内跑脚本。
 *
 * @param {{ dir: string, name: string }} pkg - 目标包。
 * @param {string} script - 脚本名。
 * @param {string} base - git base，仅 `check:changed` 需要。
 * @returns {void}
 */
function runScript(pkg, script, base) {
  const args = ['--filter', pkg.name, 'run', script];
  if (script === 'check:changed') {
    args.push('--', '--base', base);
  }
  process.stdout.write(`\n▶ ${pkg.dir} → pnpm ${script}\n`);
  execFileSync('pnpm', args, { stdio: 'inherit' });
}

/**
 * 按包的脚本能力挑一档检查。
 *
 * @param {{ dir: string, name: string, scripts: Record<string, string> }} pkg - 目标包。
 * @param {string} base - git base。
 * @returns {void}
 */
function runPackage(pkg, base) {
  if (pkg.scripts['check:changed']) {
    runScript(pkg, 'check:changed', base);
    return;
  }
  if (pkg.scripts['quality:check']) {
    runScript(pkg, 'quality:check', base);
    return;
  }

  const picked = FALLBACK_SCRIPTS.filter((name) => pkg.scripts[name]);
  if (picked.length === 0) {
    process.stdout.write(`- ${pkg.dir}: 没有可用检查，跳过\n`);
    return;
  }
  for (const name of picked) {
    runScript(pkg, name, base);
  }
}

const packages = readPackages(expandPatterns(readWorkspacePatterns()));

if (process.argv.includes('--staged')) {
  const stagedFiles = listStagedFiles();
  const touched = packages.filter((pkg) => stagedFiles.some((file) => packageOf(file, packages) === pkg));

  if (touched.length === 0) {
    process.stdout.write('提交检查：暂存区没有命中任何包，跳过\n');
    process.exit(0);
  }

  for (const pkg of touched) {
    if (!pkg.scripts['check:staged']) {
      process.stdout.write(`- ${pkg.dir}: 没有 check:staged，跳过\n`);
      continue;
    }
    runScript(pkg, 'check:staged', null);
  }

  process.stdout.write('\n提交检查通过（完整结论以交付前的 Full 档为准）\n');
  process.exit(0);
}

const base = readBase();
const files = listChangedFiles(base);
if (files.length === 0) {
  process.stdout.write('增量检查：没有可比较的变更，跳过\n');
  process.exit(0);
}

const affected = packages.filter((pkg) => files.some((file) => packageOf(file, packages) === pkg));

if (affected.length === 0) {
  process.stdout.write('增量检查：改动只在仓库根，包级检查跳过（结构校验已由根脚本执行）\n');
  process.exit(0);
}

for (const pkg of affected) {
  runPackage(pkg, base);
}

// 共享包改动会影响下游：对未命中的 app / feature 补跑一次 typecheck。
if (affected.some((pkg) => pkg.dir.startsWith('packages/'))) {
  const downstream = packages.filter(
    (pkg) =>
      DOWNSTREAM_DIRS.some((prefix) => pkg.dir.startsWith(`${prefix}/`)) &&
      pkg.scripts.typecheck &&
      !affected.includes(pkg),
  );
  for (const pkg of downstream) {
    runScript(pkg, 'typecheck', base);
  }
}

process.stdout.write('\n增量检查通过（完整结论以交付前的 Full 档为准）\n');

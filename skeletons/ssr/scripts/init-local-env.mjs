#!/usr/bin/env node
/**
 * 从 `config/env/.env.<env>.example` 生成本地 `config/env/.env.<env>`。
 *
 * 目的：新克隆的仓库不必为了能构建而提交真实 env 文件。
 *
 * 用法：
 *   node scripts/init-local-env.mjs             # 生成本目录下全部 *.example 对应的本地文件
 *   node scripts/init-local-env.mjs <env> [--force]
 *
 * 不带参数时按目录里实际存在的模板逐个生成：有哪些环境由应用自己决定，monorepo 根只需
 * `pnpm -r --if-present run env:init` 委派，不需要知道各应用的环境清单。
 */

import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';

const ENV_DIRECTORY = 'config/env';
const TEMPLATE_PATTERN = /^\.env\.([a-z][a-z0-9-]*)\.example$/u;

// 只有非 `--` 开头的才是环境名；`node scripts/init-local-env.mjs --force` 不能把 --force 当环境。
const argv = process.argv.slice(2);
const [argument] = argv.filter((value) => !value.startsWith('--'));
const force = argv.includes('--force');

/**
 * 列出目录里声明过的环境名。
 *
 * @returns {string[]} 环境名列表。
 */
function listEnvironments() {
  if (!existsSync(ENV_DIRECTORY)) {
    return [];
  }

  return readdirSync(ENV_DIRECTORY)
    .map((file) => TEMPLATE_PATTERN.exec(file)?.[1])
    .filter(Boolean);
}

const environments = argument ? [argument] : listEnvironments();

if (environments.length === 0) {
  process.stderr.write(`没有在 ${ENV_DIRECTORY} 找到任何 .env.<env>.example 模板。\n`);
  process.exit(1);
}

let failed = false;

for (const environment of environments) {
  const source = join(ENV_DIRECTORY, `.env.${environment}.example`);
  const target = join(ENV_DIRECTORY, `.env.${environment}`);

  if (!existsSync(source)) {
    process.stderr.write(`缺少模板 ${source}，无法生成 ${target}。\n`);
    failed = true;
    continue;
  }

  if (existsSync(target) && !force) {
    process.stdout.write(`${target} 已存在，跳过（使用 --force 覆盖）。\n`);
    continue;
  }

  mkdirSync(ENV_DIRECTORY, { recursive: true });
  copyFileSync(source, target);
  process.stdout.write(`已生成 ${target}；请按本地环境补充实际取值，该文件不会入库。\n`);
}

if (failed) {
  process.exit(1);
}

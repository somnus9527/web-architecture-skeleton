#!/usr/bin/env node
/**
 * 在打包节点收集运行时环境变量，写入制品内的 .runtime-env。
 *
 * 云效主机部署阶段读不到流水线变量，因此运行时需要的配置必须在构建阶段固化。
 * 哪些键随制品走由 config/deploy/runtime-env.keys 声明：
 *
 *   KEY=config          普通配置，总是收集
 *   KEY=config?         普通配置，缺失即失败
 *   KEY=secret          敏感值，需 --include-secret-keys 才收集
 *   KEY=secret?         敏感值 + 必需；未显式允许时按缺失处理
 *
 * 用法：
 *   node scripts/collect-runtime-env.mjs [--keys config/deploy/runtime-env.keys]
 *     [--env-file config/env/.env.prod] [--out dist/.runtime-env] [--include-secret-keys]
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import process from 'node:process';

const ROOT = process.cwd();
const DEFAULT_KEYS = 'config/deploy/runtime-env.keys';
const DEFAULT_OUT = 'dist/.runtime-env';
const KEY_NAME = /^[A-Z_][A-Z0-9_]*$/u;
const SECRET_HINT = /(SECRET|PASSWORD|PRIVATE_KEY|ENCRYPTION_KEY|TOKEN)$/u;

/**
 * 解析命令行参数。
 *
 * @returns {{ keys: string, out: string, includeSecretKeys: boolean }} 参数。
 */
function parseArguments() {
  const args = process.argv.slice(2);
  const options = { keys: DEFAULT_KEYS, envFile: '', out: DEFAULT_OUT, includeSecretKeys: false };

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--include-secret-keys') {
      options.includeSecretKeys = true;
    } else if (argument === '--keys' || argument === '--out' || argument === '--env-file') {
      const value = args[index + 1];
      if (!value || value.startsWith('--')) {
        throw new Error(`${argument} 需要一个值。`);
      }
      options[argument === '--env-file' ? 'envFile' : argument.slice(2)] = value;
      index += 1;
    } else {
      throw new Error(`未知参数: ${argument}`);
    }
  }

  return options;
}

/**
 * 读取并校验键声明文件。
 *
 * @param {string} path - 键声明路径。
 * @returns {Array<{ name: string, secret: boolean, required: boolean }>} 声明列表。
 */
function readKeyDeclarations(path) {
  const declarations = [];

  for (const rawLine of readFileSync(path, 'utf8').split('\n')) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith('#')) {
      continue;
    }

    const separator = line.indexOf('=');
    const name = (separator < 0 ? line : line.slice(0, separator)).trim();
    let spec = separator < 0 ? 'config' : line.slice(separator + 1).trim();
    const required = spec.endsWith('?');
    if (required) {
      spec = spec.slice(0, -1);
    }

    if (!KEY_NAME.test(name)) {
      throw new Error(`非法环境变量名: ${name}`);
    }
    if (spec !== 'config' && spec !== 'secret') {
      throw new Error(`${name} 的类型必须是 config 或 secret，实际是: ${spec || '<empty>'}`);
    }

    declarations.push({ name, secret: spec === 'secret', required });
  }

  return declarations;
}

/**
 * 收集变量并写入制品。
 *
 * @returns {void}
 */
function main() {
  const options = parseArguments();
  const keysPath = resolve(ROOT, options.keys);
  const outPath = resolve(ROOT, options.out);

  if (!existsSync(keysPath)) {
    process.stdout.write('');
    return;
  }

  if (options.envFile) {
    try {
      process.loadEnvFile(resolve(ROOT, options.envFile));
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        throw error;
      }
    }
  }

  const declarations = readKeyDeclarations(keysPath);
  const included = [];
  const missing = [];
  const skippedSecrets = [];

  for (const declaration of declarations) {
    const value = process.env[declaration.name];
    const isSecret = declaration.secret || SECRET_HINT.test(declaration.name);

    if (value === undefined || value === '') {
      if (declaration.required) {
        if (isSecret && !options.includeSecretKeys) {
          missing.push(`${declaration.name}(secret，需要 --include-secret-keys)`);
        } else {
          missing.push(declaration.name);
        }
      }
      continue;
    }

    if (isSecret && !options.includeSecretKeys) {
      skippedSecrets.push(declaration.name);
      continue;
    }

    if (value.includes('\n') || value.includes('\r')) {
      throw new Error(`${declaration.name} 的值不能包含换行。`);
    }

    included.push(`${declaration.name}=${value}`);
  }

  if (missing.length > 0) {
    process.stderr.write(`缺少必需的运行时环境变量: ${missing.join(', ')}\n`);
    process.exit(1);
  }

  if (skippedSecrets.length > 0) {
    process.stderr.write(
      `WARN: 以下敏感变量未写入制品（需要 --include-secret-keys）: ${skippedSecrets.join(', ')}\n`,
    );
  }

  if (included.length === 0) {
    process.stdout.write('');
    return;
  }

  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${included.join('\n')}\n`, { mode: 0o600 });
  process.stdout.write(included.map((line) => line.slice(0, line.indexOf('='))).join(','));
}

main();

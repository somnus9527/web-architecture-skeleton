#!/usr/bin/env node
/**
 * 按项目当前的 docs/rules 生成架构规则锁，作为后续 sync/upgrade 的三方基线。
 *
 * 生成项目在初始化时 rules 仍是干净副本，因此用本地文件 hash 作为基线是正确的；
 * 完成一次同步/升级后应改用目标 commit 的上游 hash，避免把本地修改误当成基线。
 *
 * 用法：
 *   node tools/seed-rules-lock.mjs --root <project> [--commit <sha>] [--variant <spa|ssr|rn|monorepo>]
 */

import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { readProjectSource, seedRulesLock } from './lib/managed-sync.mjs';

/**
 * 读取命令行参数。
 *
 * @returns {{ root: string, commit: string | null, variant: string | null }} 参数。
 */
function parseArguments() {
  const args = process.argv.slice(2);
  const options = { root: process.cwd(), commit: null, variant: null };

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--root' || argument === '--commit' || argument === '--variant') {
      const value = args[index + 1];
      if (!value || value.startsWith('--')) {
        throw new Error(`${argument} 需要一个值。`);
      }
      options[argument.slice(2)] = value;
      index += 1;
    } else {
      throw new Error(`未知参数: ${argument}`);
    }
  }

  return { ...options, root: resolve(options.root) };
}

const options = parseArguments();
const source = readProjectSource(options.root);
const variant = options.variant ?? source.variant;
const commit = options.commit ?? source.commit;

if (!commit || !/^[0-9a-f]{40,64}$/u.test(commit)) {
  throw new Error('无法确定 source commit：请在 --commit 传入完整 commit，或在 architecture-source.json 写入 commit。');
}

const lock = seedRulesLock(options.root, commit, variant);
writeFileSync(join(options.root, '.agents', 'architecture-rules-lock.json'), `${JSON.stringify(lock, null, 2)}\n`);
process.stdout.write(`规则锁已生成：${Object.keys(lock.files).length} 个文件，commit ${commit.slice(0, 12)}\n`);

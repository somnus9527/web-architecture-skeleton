#!/usr/bin/env node
/**
 * 前端骨架脚手架：从仓库（远程 tag 或本地目录）生成一个新项目。
 *
 * 用法：
 *   node tools/scaffold.mjs --type spa --name demo-app --target ../demo-app
 *   node tools/scaffold.mjs --type monorepo --name acme --target ../acme --apps spa:web,ssr:site
 *   node tools/scaffold.mjs --type ssr --name site --source ../web-architecture-skeleton
 *
 * 远程模式默认取最新 tag；--source 走本地目录，供离线与测试使用。
 */

import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import process from 'node:process';

/**
 * 默认仓库候选：优先 HTTPS（干净机器/CI 无 SSH key 也能用），失败再回退 SSH。
 */
const DEFAULT_REPOS = [
  'https://github.com/somnus9527/web-architecture-skeleton.git',
  'git@github.com:somnus9527/web-architecture-skeleton.git',
];

/**
 * SSH 地址的非交互环境，避免 host key / passphrase 提示把进程挂住。
 */
const SSH_ENVIRONMENT = {
  GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new',
};

const SUPPORTED_TYPES = new Set(['spa', 'ssr', 'rn', 'monorepo']);
const KEBAB_CASE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;

/**
 * 本层接受的布尔开关：出现即为真，不取值。
 *
 * 白名单同时用于校验未知参数。`--backend-root` / `--no-backend` 属于 `tools/init/*`，
 * 由脚手架内部按纯前端拼接，不在这一层暴露，误传时应该报“未知参数”而不是
 * “需要一个值”。
 */
const BOOLEAN_FLAGS = ['dry-run', 'no-install', 'no-git', 'skip-check', 'help'];

/**
 * 本层接受、且必须取值的参数。
 */
const VALUE_FLAGS = ['type', 'name', 'target', 'apps', 'ref', 'repo', 'source', 'contract', 'base-path'];

/**
 * 生成项目的默认分支。`git init` 会受全局 init.defaultBranch 影响，
 * 初始化统一落到 main，避免同一套骨架产出 master/main 两种起点。
 */
const DEFAULT_BRANCH = 'main';
const IGNORED_COPY = new Set([
  'node_modules',
  '.next',
  'dist',
  'coverage',
  '.git',
  'test-results',
  'playwright-report',
  'blob-report',
  'tsconfig.tsbuildinfo',
]);

/**
 * 技能与脚手架 CLI 的契约版本。SKILL.md 的 metadata.contract 必须与此一致；
 * 破坏性参数变更时递增，让旧技能在生成前就明确失败并提示更新技能。
 */
const SKILL_CONTRACT_VERSION = 1;

/**
 * 读取命令行参数。
 *
 * @returns {Record<string, string|boolean>} 参数集合。
 */
function parseArguments() {
  const args = process.argv.slice(2);
  const options = {};

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (!argument.startsWith('--')) {
      throw new Error(`未知参数：${argument}`);
    }

    const key = argument.slice(2);
    if (BOOLEAN_FLAGS.includes(key)) {
      options[key] = true;
      continue;
    }

    if (!VALUE_FLAGS.includes(key)) {
      throw new Error(`未知参数：--${key}；可用参数见 --help`);
    }

    const value = args[index + 1];
    if (!value || value.startsWith('--')) {
      throw new Error(`--${key} 需要一个值`);
    }
    options[key] = value;
    index += 1;
  }

  return options;
}

/**
 * 执行命令并把输出接到当前进程。
 *
 * @param {string} command - 可执行文件。
 * @param {string[]} args - 参数。
 * @param {string} cwd - 工作目录。
 * @returns {void}
 */
function run(command, args, cwd, environment = {}) {
  execFileSync(command, args, {
    cwd,
    stdio: 'inherit',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...environment },
  });
}

/**
 * 执行命令并返回标准输出。
 *
 * @param {string} command - 可执行文件。
 * @param {string[]} args - 参数。
 * @returns {string} 输出。
 */
function capture(command, args, environment = {}) {
  return execFileSync(command, args, {
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...environment },
  });
}

/**
 * 尝试把 ref 解析为 commit；ref 不存在时返回 null。
 *
 * @param {string} repoRoot - 骨架仓库目录。
 * @param {string} ref - tag/branch/commit。
 * @returns {string | null} 完整 commit，或 null。
 */
function tryResolveCommit(repoRoot, ref) {
  try {
    return capture('git', ['-C', repoRoot, 'rev-parse', '--verify', `${ref}^{commit}`]).trim();
  } catch {
    return null;
  }
}

/**
 * 判断地址是否为 SSH 形式。
 *
 * @param {string} repository - 仓库地址。
 * @returns {boolean} 是否 SSH。
 */
function isSshUrl(repository) {
  return repository.startsWith('git@') || repository.startsWith('ssh://');
}

/**
 * 按地址类型返回 Git 子进程需要的额外环境。
 *
 * @param {string} repository - 仓库地址。
 * @returns {Record<string, string>} 环境变量增量。
 */
function gitEnvironmentFor(repository) {
  return isSshUrl(repository) ? SSH_ENVIRONMENT : {};
}

/**
 * 取仓库最新语义化 tag。
 *
 * @param {string} repository - 仓库地址。
 * @param {Record<string, string>} environment - 额外环境变量。
 * @returns {string} tag 名。
 */
function latestTag(repository, environment = {}) {
  const output = capture('git', ['ls-remote', '--tags', '--refs', repository], environment);
  const tags = output
    .split('\n')
    .map((line) => line.split('refs/tags/')[1])
    .filter((tag) => tag && /^v?\d+\.\d+\.\d+$/u.test(tag));

  if (tags.length === 0) {
    throw new Error(`${repository} 没有任何语义化 tag；请先发版打 tag，或用 --ref 显式指定。`);
  }

  return tags.sort((left, right) => left.localeCompare(right, undefined, { numeric: true })).at(-1);
}

/**
 * 解析并准备模板来源。
 *
 * 内容来自 --source 或远程 clone；--repo/--ref 只决定写入 .agents/architecture-source.json 的
 * 来源标识（仓库地址与标签），--source 模式下内容仍取自工作区 HEAD。--source 与 --repo/--ref
 * 同时给出时，不再丢弃后者。
 *
 * @param {Record<string, string|boolean>} options - 参数。
 * @returns {{ repoRoot: string; label: string; ref: string; commit: string; cleanup: () => void }} 来源信息。
 */
function resolveSource(options) {
  const explicitRepo = typeof options.repo === 'string' ? options.repo : null;
  const explicitRef = typeof options.ref === 'string' ? options.ref : null;

  if (typeof options.source === 'string') {
    const repoRoot = resolve(options.source);
    if (!existsSync(join(repoRoot, 'skeletons')) || !existsSync(join(repoRoot, 'tools', 'init'))) {
      throw new Error(`--source 不是骨架仓库根目录：${repoRoot}`);
    }

    const commit = capture('git', ['-C', repoRoot, 'rev-parse', 'HEAD']).trim();
    const label = explicitRepo ?? repoRoot;
    let ref = explicitRef;
    if (!ref && explicitRepo) {
      ref = latestTag(explicitRepo, gitEnvironmentFor(explicitRepo));
    }

    // --source 的内容取自工作区 HEAD，--repo/--ref 只是写进来源记录的标签。两者不一致时提示，
    // 避免把一份工作区内容记成某个 tag；下游 sync/upgrade 以 commit 为基准，标签只用于展示。
    if (explicitRef) {
      const refCommit = tryResolveCommit(repoRoot, explicitRef);
      if (refCommit !== commit) {
        const described = refCommit ? `${explicitRef}@${refCommit.slice(0, 12)}` : `${explicitRef}（仓库里不存在）`;
        process.stderr.write(
          `提示：--source 内容取自工作区 ${commit.slice(0, 12)}，与 --ref ${described} 不一致；来源记录仍按 --ref 写入。\n`,
        );
      }
    }

    return { repoRoot, label, ref: ref ?? 'working-tree', commit, cleanup: () => undefined };
  }

  const candidates = explicitRepo ? [explicitRepo] : DEFAULT_REPOS;
  let lastError;
  for (const repository of candidates) {
    let temporary;
    try {
      const environment = gitEnvironmentFor(repository);
      const ref = explicitRef ?? latestTag(repository, environment);
      temporary = mkdtempSync(join(tmpdir(), 'web-skeleton-'));
      run(
        'git',
        ['clone', '--quiet', '--depth', '1', '--branch', ref, repository, temporary],
        process.cwd(),
        environment,
      );
      const commit = capture('git', ['-C', temporary, 'rev-parse', 'HEAD']).trim();
      return {
        repoRoot: temporary,
        label: repository,
        ref,
        commit,
        cleanup: () => rmSync(temporary, { recursive: true, force: true }),
      };
    } catch (error) {
      if (temporary) {
        rmSync(temporary, { recursive: true, force: true });
      }
      lastError = error;
    }
  }

  const detail = lastError instanceof Error ? lastError.message.split('\n')[0] : String(lastError);
  throw new Error(`无法拉取骨架仓库（已尝试 ${candidates.join('、')}）：${detail}`);
}

/**
 * 校验目标目录：不存在或为空目录。
 *
 * @param {string} target - 绝对路径。
 * @returns {void}
 */
function assertTargetUsable(target) {
  if (!existsSync(target)) {
    return;
  }
  if (readdirSync(target).length > 0) {
    throw new Error(`目标目录非空：${target}`);
  }
}

/**
 * 复制骨架目录，排除依赖与构建产物。
 *
 * @param {string} source - 骨架目录。
 * @param {string} destination - 目标目录。
 * @returns {void}
 */
function copySkeleton(source, destination) {
  mkdirSync(destination, { recursive: true });
  cpSync(source, destination, {
    recursive: true,
    filter: (path) => !IGNORED_COPY.has(basename(path)),
  });
}

/**
 * 按模板生成本地 env 文件。
 *
 * 骨架只提交 `config/env/.env.<env>.example`；构建与测试需要真实文件，而 `.gitignore` 不提交
 * 它们，所以初始化后必须补一步。env 名称由各应用自己决定（SPA/SSR 是 dev/test/prod，RN 是
 * development/mock/production/staging/test），这里不写死、也不枚举应用。
 *
 * - 单应用：直接跑它自己的 `env:init` 脚本（不带参数 = 生成该应用的全部环境），`--force` 覆盖
 *   骨架工作区里残留的本地 env。
 * - monorepo：根不生成、也不枚举应用，改用 `pnpm -r --if-present run env:init` 委派给各应用。
 *
 * 单应用用 `node <script>` 而不是 `pnpm env:init`：`pnpm run` 在缺少 `node_modules` 时会先自动
 * 安装依赖（`--no-install` 与冒烟测试因此会联网跑几分钟）。委派必须走 pnpm，所以只在依赖已装好
 * 时执行。
 *
 * @param {string} target - 项目根目录。
 * @param {{installed: boolean}} options - 是否已执行 pnpm install。
 * @returns {void}
 */
function initLocalEnvironments(target, { installed }) {
  if (existsSync(join(target, 'apps')) && existsSync(join(target, 'pnpm-workspace.yaml'))) {
    if (!installed) {
      process.stderr.write('未安装依赖，跳过各应用的本地 env 生成；安装后执行 pnpm env:init。\n');
      return;
    }
    run('pnpm', ['-r', '--if-present', 'run', 'env:init'], target);
    return;
  }

  const manifest = JSON.parse(readFileSync(join(target, 'package.json'), 'utf8'));
  const command = manifest.scripts?.['env:init'];
  if (typeof command !== 'string') {
    return;
  }

  const script = command.split(/\s+/u).find((token) => /\.(?:mjs|cjs|js)$/u.test(token));
  if (!script || !existsSync(join(target, script))) {
    return;
  }

  run(process.execPath, [join(target, script), '--force'], target);
}

/**
 * 重新生成依赖许可清单。
 *
 * monorepo 模板不带 lockfile，初始化时按当前 registry 解析依赖，实际装到的版本可能与本应用
 * 骨架里提交的 `THIRD_PARTY_NOTICES.md` 不一致；`check:licenses` 会因此失败。这一步由各应用
 * 自己的 `licenses:notice` 重新生成，根只做委派。
 *
 * @param {string} target - 项目根目录。
 * @param {{installed: boolean}} options - 是否已执行 pnpm install。
 * @returns {void}
 */
function refreshDependencyNotices(target, { installed }) {
  if (!installed) {
    return;
  }

  const isWorkspace = existsSync(join(target, 'apps')) && existsSync(join(target, 'pnpm-workspace.yaml'));
  if (!isWorkspace) {
    return;
  }

  run('pnpm', ['-r', '--if-present', 'run', 'licenses:notice'], target);
}

/**
 * 生成项目。
 *
 * @param {Record<string, string|boolean>} options - 参数。
 * @returns {void}
 */
function main() {
  const options = parseArguments();
  if (options.help) {
    process.stdout.write(
      '用法：node tools/scaffold.mjs --type <spa|ssr|rn|monorepo> --name <id> [--target <dir>] ' +
        '[--apps spa:web,ssr:site] [--base-path /|<entry-name>/] [--ref <tag>] [--repo <url>] [--source <dir>] ' +
        '[--contract <n>] [--no-install] [--no-git] [--skip-check] [--dry-run]\n' +
        '--base-path 只用于单应用 spa：缺省为根路径 /，也可显式指定与项目 ID 一致的 /<entry-name>/。' +
        'monorepo 各应用的 base path 在各自 config/deploy/release.json 与 env 中配置。\n' +
        '后端关系不在这一层：单应用一律按纯前端生成，--backend-root / --no-backend 是脚手架内部' +
        '传给 tools/init/* 的参数，不需要也不应该传给脚手架。\n',
    );
    return;
  }

  const type = String(options.type ?? '');
  const name = String(options.name ?? '');
  if (!SUPPORTED_TYPES.has(type)) {
    throw new Error('--type 必须是 spa / ssr / rn / monorepo 之一');
  }
  if (!KEBAB_CASE.test(name)) {
    throw new Error(`--name 必须是 kebab-case：${name}`);
  }

  if (options.contract !== undefined && String(options.contract) !== String(SKILL_CONTRACT_VERSION)) {
    throw new Error(
      `技能契约不匹配：当前脚手架要求 contract=${SKILL_CONTRACT_VERSION}，技能传入 ${options.contract}；` +
        '请运行 npx skills update 更新技能后重试。',
    );
  }

  if (options['base-path'] !== undefined && type !== 'spa') {
    throw new Error(
      '--base-path 只适用于单应用 spa：缺省根路径 /；monorepo 各应用在各自 config/deploy/release.json 与 env 中配置。',
    );
  }

  const target = resolve(typeof options.target === 'string' ? options.target : name);
  assertTargetUsable(target);

  const apps = String(options.apps ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  if (type === 'monorepo' && apps.length === 0) {
    throw new Error('monorepo 必须用 --apps 指定至少一个应用，例如 spa:web,ssr:site');
  }

  if (options['dry-run']) {
    process.stdout.write(`[dry-run] type=${type} name=${name} target=${target} apps=${apps.join(',') || '-'}\n`);
    return;
  }

  const source = resolveSource(options);
  const staging = `${target}.tmp-${process.pid}`;
  rmSync(staging, { recursive: true, force: true });

  try {
    if (type === 'monorepo') {
      const args = [
        join(source.repoRoot, 'tools', 'init', 'monorepo.mjs'),
        '--id',
        name,
        '--target',
        staging,
        '--no-install',
        '--no-next-step',
      ];
      for (const app of apps) {
        args.push('--app', app);
      }
      run(process.execPath, args, source.repoRoot);
    } else {
      copySkeleton(join(source.repoRoot, 'skeletons', type), staging);
      const initArgs = [join(source.repoRoot, 'tools', 'init', `${type}.mjs`), '--root', staging];
      if (type === 'spa' || type === 'ssr') {
        initArgs.push('--no-backend');
      }
      if (type === 'spa' && options['base-path'] !== undefined) {
        initArgs.push('--base-path', String(options['base-path']));
      }
      initArgs.push(name);
      run(process.execPath, initArgs, staging);
    }

    writeFileSync(
      join(staging, '.agents', 'architecture-source.json'),
      `${JSON.stringify(
        { schemaVersion: 2, variant: type, repository: source.label, ref: source.ref, commit: source.commit },
        null,
        2,
      )}\n`,
    );

    // 规则锁必须按实际生成的 docs/rules 播种；骨架里携带的锁只是占位，
    // 空基线会让后续 sync 把每个规则都判成冲突。
    run(
      process.execPath,
      [
        join(source.repoRoot, 'tools', 'seed-rules-lock.mjs'),
        '--root',
        staging,
        '--commit',
        source.commit,
        '--variant',
        type,
      ],
      source.repoRoot,
    );

    if (!options['no-git']) {
      run('git', ['init', '--quiet'], staging);
      run('git', ['symbolic-ref', 'HEAD', `refs/heads/${DEFAULT_BRANCH}`], staging);
    }

    if (existsSync(target)) {
      rmSync(target, { recursive: true, force: true });
    }
    renameSync(staging, target);

    writeFileSync(
      join(target, '.agents', 'init-report.json'),
      `${JSON.stringify(
        {
          type,
          name,
          apps,
          repository: source.label,
          ref: source.ref,
          commit: source.commit,
          generatedAt: new Date().toISOString(),
        },
        null,
        2,
      )}\n`,
    );

    if (!options['no-install']) {
      run('pnpm', ['install'], target);
    }

    initLocalEnvironments(target, { installed: !options['no-install'] });
    refreshDependencyNotices(target, { installed: !options['no-install'] });

    // 门禁里的 `--tracked` 检查走 `git ls-files`：没有提交、也没暂存时索引为空，它们会扫 0 个文件
    // 后打印「通过」。暂存（不提交）让这些门禁真正覆盖生成源码，同时保住「脚手架不代提交」的边界。
    if (!options['no-git']) {
      run('git', ['add', '--all'], target);
    } else if (!options['skip-check'] && !options['no-install']) {
      process.stderr.write('已跳过 git 初始化：--tracked 门禁将在空索引上运行，结果仅供参考。\n');
    }

    if (!options['skip-check'] && !options['no-install']) {
      const checkScript = type === 'monorepo' ? 'check' : 'quality:check';
      try {
        run('pnpm', [checkScript], target);
      } catch {
        process.stderr.write('初始化完成，但 quality:check 未通过；请按上面的输出修复后重跑。\n');
        process.exitCode = 2;
        return;
      }
    }

    process.stdout.write(`项目已生成：${target}（${type}，来源 ${source.ref}@${source.commit.slice(0, 7)}）\n`);
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  } finally {
    source.cleanup();
  }
}

main();

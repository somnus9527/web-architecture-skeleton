import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';

/**
 * 受管文件同步/升级的共享引擎。
 *
 * 所有比较都基于三方：项目来源 commit（base）、项目当前文件（local）、目标 commit（target）。
 * 只有 local == base 的文件才允许自动覆盖；两边都改的文件一律进入冲突，交给调用方决策。
 */

export const RULES_PREFIX = 'docs/rules/';
export const EXCLUDED_RULES = new Set(['docs/rules/shared/project-naming.md']);

export const MERGE_JSON = new Map([
  ['package.json', 'package'],
  ['config/deploy/release.json', 'release'],
]);

const MANAGED_PREFIXES = [
  'scripts/',
  'config/build/',
  'config/test/',
  'config/lint/',
  'config/typescript/',
  'config/policy/',
  'config/deploy/',
  '.husky/',
  '.github/workflows/',
  'src/test/architecture/',
  'src/shared/',
  'docs/deployment/',
];

const MANAGED_FILES = new Set([
  'eslint.config.js',
  'eslint.config.mjs',
  'tsconfig.json',
  'tsconfig.app.json',
  'tsconfig.node.json',
  'tsconfig.build.json',
  '.nvmrc',
  '.editorconfig',
  '.prettierrc.json',
  '.prettierignore',
]);

/**
 * 由项目自己持有、永不自动覆盖的配置文件。
 *
 * 它们承载必须跟随骨架演进的约定（例如 standalone 的 tracing root），
 * 因此变化时要在升级计划里点名，不能静默略过。
 */
const MANUAL_FILES = new Set(['next.config.ts']);

const NEVER_PREFIXES = [
  'src/',
  'docs/decisions/',
  'docs/initialization/',
  '.agents/',
  'dist/',
  'output/',
  'node_modules/',
  'coverage/',
  'test-results/',
  'playwright-report/',
  'e2e/',
  'mocks/',
  'mock/',
];

const NEVER_FILES = new Set([
  'README.md',
  'AGENTS.md',
  'index.html',
  'next.config.ts',
  'next-env.d.ts',
  'pnpm-workspace.yaml',
  'pnpm-lock.yaml',
  'THIRD_PARTY_NOTICES.md',
  '.gitignore',
]);

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)$/u;

/**
 * 执行 git 命令并把输出收敛为字符串或 Buffer。
 *
 * @param {string} cwd - 仓库目录。
 * @param {string[]} args - git 参数。
 * @param {{ encoding?: string | null }} [options] - 输出编码；传 null 返回 Buffer。
 * @returns {string | Buffer} 命令输出。
 */
export function git(cwd, args, options = {}) {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: options.encoding === null ? undefined : (options.encoding ?? 'utf8'),
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/**
 * 计算内容 SHA-256。
 *
 * @param {Buffer | string} content - 文件内容。
 * @returns {string} 十六进制摘要。
 */
export function hashContent(content) {
  return createHash('sha256').update(content).digest('hex');
}

/**
 * 读取 JSON 文件；不存在时返回 null。
 *
 * @param {string} filePath - 文件路径。
 * @returns {any | null} 解析结果。
 */
export function readJsonIfExists(filePath) {
  if (!existsSync(filePath)) {
    return null;
  }
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

/**
 * 把路径统一为 POSIX 风格，便于跨平台比较。
 *
 * @param {string} value - 路径。
 * @returns {string} POSIX 路径。
 */
export function toPosix(value) {
  return value.replaceAll('\\', '/');
}

/**
 * 列出某个 commit 下 skeleton 变体的全部普通文件。
 *
 * @param {string} cwd - 仓库目录。
 * @param {string} commit - commit 或 ref。
 * @param {string} variant - 变体名。
 * @returns {Map<string, { gitPath: string, mode: string }>} 相对 skeleton 根目录的文件表。
 */
export function listSkeletonTree(cwd, commit, variant) {
  const root = `skeletons/${variant}`;
  const output = git(cwd, ['ls-tree', '-r', '-z', commit, '--', root], { encoding: 'utf8' });
  const files = new Map();

  for (const record of output.split('\0')) {
    if (!record) {
      continue;
    }
    const separator = record.indexOf('\t');
    if (separator < 0) {
      throw new Error(`无法解析 git tree: ${record}`);
    }
    const [mode, type] = record.slice(0, separator).split(' ');
    const gitPath = record.slice(separator + 1);
    if (type !== 'blob') {
      continue;
    }
    files.set(gitPath.slice(root.length + 1), { gitPath, mode });
  }

  return files;
}

/**
 * 读取某个 commit 中的文件内容。
 *
 * @param {string} cwd - 仓库目录。
 * @param {string} commit - commit。
 * @param {string} gitPath - 仓库内路径。
 * @returns {Buffer} 文件内容。
 */
export function readGitFile(cwd, commit, gitPath) {
  return git(cwd, ['show', `${commit}:${gitPath}`], { encoding: null });
}

/**
 * 判断一个路径是否属于受管范围，以及属于哪一类。
 *
 * @param {string} relativePath - 相对项目根目录的 POSIX 路径。
 * @returns {'rules' | 'managed' | 'merge-json' | null} 分类。
 */
export function classifyPath(relativePath) {
  if (relativePath.startsWith(RULES_PREFIX) && relativePath.endsWith('.md')) {
    return EXCLUDED_RULES.has(relativePath) ? null : 'rules';
  }
  if (MERGE_JSON.has(relativePath)) {
    return 'merge-json';
  }
  // 先判受管前缀，保证 src/shared 与 src/test/architecture 不被 src/ 的 never 规则吞掉。
  if (MANAGED_FILES.has(relativePath) || MANAGED_PREFIXES.some((prefix) => relativePath.startsWith(prefix))) {
    return 'managed';
  }
  if (NEVER_FILES.has(relativePath) || NEVER_PREFIXES.some((prefix) => relativePath.startsWith(prefix))) {
    return null;
  }

  return null;
}

/**
 * 判断路径是否属于指定 scope。
 *
 * @param {'rules' | 'managed' | 'merge-json'} kind - 分类。
 * @param {'rules' | 'managed' | 'all'} scope - 范围。
 * @returns {boolean} 是否纳入本次计划。
 */
function inScope(kind, scope) {
  if (scope === 'all') {
    return true;
  }
  if (scope === 'rules') {
    return kind === 'rules';
  }

  return kind === 'managed' || kind === 'merge-json';
}

/**
 * 读取本地普通文件；目录、符号链接返回 null，避免把异常文件写进同步流程。
 *
 * @param {string} projectRoot - 项目根目录。
 * @param {string} relativePath - 相对路径。
 * @returns {{content: Buffer, mode: number} | null} 文件内容与权限；不存在返回 null。
 */
export function readLocalFile(projectRoot, relativePath) {
  const filePath = join(projectRoot, relativePath);
  if (!existsSync(filePath)) {
    return null;
  }
  const stat = lstatSync(filePath);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    return null;
  }

  return { content: readFileSync(filePath), mode: stat.mode & 0o777 };
}

/**
 * 计算一个文件的三方合并状态。
 *
 * @param {string | null} baseHash - 基线 hash。
 * @param {string | null} localHash - 本地 hash。
 * @param {string | null} targetHash - 目标 hash。
 * @returns {'add' | 'update' | 'delete' | 'keep-local' | 'local-deleted' | 'unchanged' | 'conflict'} 状态。
 */
export function decideStatus(baseHash, localHash, targetHash) {
  if (baseHash === null && targetHash === null && localHash === null) {
    return 'unchanged';
  }

  if (baseHash === null) {
    if (localHash === null) {
      return 'add';
    }
    return localHash === targetHash ? 'unchanged' : 'conflict';
  }

  if (targetHash === null) {
    if (localHash === null) {
      return 'unchanged';
    }
    return localHash === baseHash ? 'delete' : 'conflict';
  }

  if (localHash === null) {
    return targetHash === baseHash ? 'local-deleted' : 'conflict';
  }
  if (localHash === baseHash) {
    return targetHash === baseHash ? 'unchanged' : 'update';
  }
  if (localHash === targetHash) {
    return 'unchanged';
  }
  if (targetHash === baseHash) {
    return 'keep-local';
  }

  return 'conflict';
}

/**
 * 合并 package.json：按 section 逐键三方比较，项目自有依赖与脚本不会被删除。
 *
 * @param {any} base - 基线 package.json。
 * @param {any} local - 项目 package.json。
 * @param {any} target - 目标 package.json。
 * @returns {{ content: string, changes: string[], conflicts: string[] }} 合并结果。
 */
export function mergePackageJson(base, local, target) {
  const result = JSON.parse(JSON.stringify(local));
  const changes = [];
  const conflicts = [];

  for (const section of [
    'scripts',
    'dependencies',
    'devDependencies',
    'peerDependencies',
    'optionalDependencies',
    'engines',
  ]) {
    const baseSection = base?.[section] ?? {};
    const localSection = local?.[section] ?? {};
    const targetSection = target?.[section] ?? {};
    const mergedSection = { ...localSection };

    for (const [key, targetValue] of Object.entries(targetSection)) {
      const baseValue = baseSection[key];
      const localValue = localSection[key];

      if (localValue === undefined) {
        mergedSection[key] = targetValue;
        changes.push(`${section}.${key} 新增`);
      } else if (localValue === targetValue) {
        continue;
      } else if (localValue === baseValue) {
        mergedSection[key] = targetValue;
        changes.push(`${section}.${key} 更新`);
      } else if (baseValue !== targetValue) {
        conflicts.push(`${section}.${key} 本地与上游都修改`);
      }
    }

    if (Object.keys(mergedSection).length > 0) {
      result[section] = mergedSection;
    }
  }

  if (target.packageManager && target.packageManager !== local.packageManager) {
    if (!local.packageManager || local.packageManager === base.packageManager) {
      result.packageManager = target.packageManager;
      changes.push('packageManager 更新');
    } else if (base.packageManager !== target.packageManager) {
      conflicts.push('packageManager 本地与上游都修改');
    }
  }

  return { content: `${JSON.stringify(result, null, 2)}\n`, changes, conflicts };
}

/**
 * 合并 release.json：只补目标里新增的键，项目已配置的值一律保留。
 *
 * @param {any} base - 基线配置。
 * @param {any} local - 项目配置。
 * @param {any} target - 目标配置。
 * @returns {{ content: string, changes: string[], conflicts: string[] }} 合并结果。
 */
export function mergeReleaseJson(base, local, target) {
  const result = { ...local };
  const changes = [];

  for (const [key, value] of Object.entries(target ?? {})) {
    if (!(key in local)) {
      result[key] = value;
      changes.push(`${key} 新增`);
    }
  }

  return { content: `${JSON.stringify(result, null, 2)}\n`, changes, conflicts: [] };
}

/**
 * 计算计划指纹；apply 前必须匹配，防止用户确认后项目又被改动。
 *
 * @param {object} plan - 计划。
 * @returns {string} SHA-256。
 */
export function computePlanHash(plan) {
  const payload = {
    targetCommit: plan.targetCommit,
    entries: plan.entries.map((entry) => [entry.path, entry.status, entry.baseHash, entry.localHash, entry.targetHash]),
  };

  return hashContent(JSON.stringify(payload));
}

/**
 * 构建同步/升级计划。
 *
 * @param {object} options - 参数。
 * @param {string} options.projectRoot - 项目根目录。
 * @param {string} options.repoRoot - 骨架仓库目录（本地或临时 clone）。
 * @param {string} options.baseCommit - 项目来源 commit。
 * @param {string} options.targetCommit - 目标 commit。
 * @param {string} options.variant - 变体。
 * @param {'rules' | 'managed' | 'all'} options.scope - 范围。
 * @returns {object} 计划。
 */
export function buildPlan({ projectRoot, repoRoot, baseCommit, targetCommit, variant, scope }) {
  const baseTree = listSkeletonTree(repoRoot, baseCommit, variant);
  const targetTree = listSkeletonTree(repoRoot, targetCommit, variant);
  const paths = [...new Set([...baseTree.keys(), ...targetTree.keys()])].sort();
  const entries = [];

  for (const relativePath of paths) {
    const kind = classifyPath(relativePath);
    if (!kind || !inScope(kind, scope)) {
      continue;
    }

    const baseFile = baseTree.get(relativePath) ?? null;
    const targetFile = targetTree.get(relativePath) ?? null;
    const localFile = readLocalFile(projectRoot, relativePath);

    const baseContent = baseFile ? readGitFile(repoRoot, baseCommit, baseFile.gitPath) : null;
    const targetContent = targetFile ? readGitFile(repoRoot, targetCommit, targetFile.gitPath) : null;
    const baseHash = baseContent ? hashContent(baseContent) : null;
    const targetHash = targetContent ? hashContent(targetContent) : null;
    const localHash = localFile ? hashContent(localFile.content) : null;
    const mode = targetFile ? (targetFile.mode === '100755' ? 0o755 : 0o644) : 0o644;

    if (kind === 'merge-json') {
      const baseJson = baseContent ? JSON.parse(baseContent.toString('utf8')) : {};
      const localJson = localFile ? JSON.parse(localFile.content.toString('utf8')) : {};
      const targetJson = targetContent ? JSON.parse(targetContent.toString('utf8')) : {};
      const merged =
        relativePath === 'package.json'
          ? mergePackageJson(baseJson, localJson, targetJson)
          : mergeReleaseJson(baseJson, localJson, targetJson);
      const hasConflict = merged.conflicts.length > 0;
      entries.push({
        path: relativePath,
        kind,
        status: hasConflict ? 'merge-conflict' : 'merge',
        baseHash,
        localHash,
        targetHash,
        mode,
        changes: merged.changes,
        reason: hasConflict ? merged.conflicts.join('；') : undefined,
      });
      continue;
    }

    const status = decideStatus(baseHash, localHash, targetHash);
    entries.push({
      path: relativePath,
      kind,
      status,
      baseHash,
      localHash,
      targetHash,
      mode,
      reason:
        status === 'conflict'
          ? '本地与上游都修改，或本地删除/新增与上游冲突'
          : status === 'keep-local'
            ? '上游未改，本地已修改'
            : undefined,
    });
  }

  const summary = {
    add: 0,
    update: 0,
    delete: 0,
    merge: 0,
    'keep-local': 0,
    'local-deleted': 0,
    unchanged: 0,
    conflict: 0,
  };
  for (const entry of entries) {
    if (entry.status === 'merge-conflict') {
      summary.conflict += 1;
    } else {
      summary[entry.status] += 1;
    }
  }

  const manual = [...MANUAL_FILES].filter((relativePath) => {
    const baseFile = baseTree.get(relativePath) ?? null;
    const targetFile = targetTree.get(relativePath) ?? null;
    if (!targetFile) {
      return false;
    }
    if (!baseFile) {
      return true;
    }
    const baseContent = readGitFile(repoRoot, baseCommit, baseFile.gitPath);
    const targetContent = readGitFile(repoRoot, targetCommit, targetFile.gitPath);
    return hashContent(baseContent) !== hashContent(targetContent);
  });

  const plan = {
    schemaVersion: 1,
    variant,
    scope,
    baseCommit,
    targetCommit,
    entries,
    summary,
    manual,
    conflicts: entries.filter((entry) => entry.status === 'conflict' || entry.status === 'merge-conflict'),
    planHash: '',
  };
  plan.planHash = computePlanHash(plan);

  return plan;
}

/**
 * 校验 apply 前的计划指纹与本地文件是否仍与计划一致。
 *
 * @param {object} plan - 计划。
 * @param {string} projectRoot - 项目根目录。
 * @returns {void}
 */
export function assertPlanStillValid(plan, projectRoot) {
  if (computePlanHash(plan) !== plan.planHash) {
    throw new Error('计划指纹不匹配，计划文件可能被修改，请重新生成计划。');
  }

  for (const entry of plan.entries) {
    if (entry.localHash === null) {
      continue;
    }
    const localFile = readLocalFile(projectRoot, entry.path);
    if (!localFile || hashContent(localFile.content) !== entry.localHash) {
      throw new Error(`计划生成后项目文件已变化: ${entry.path}，请重新生成计划。`);
    }
  }
}

/**
 * 应用计划。冲突文件只有在 decisions 中显式给出 upstream/local 才会写入。
 *
 * @param {object} options - 参数。
 * @param {string} options.projectRoot - 项目根目录。
 * @param {string} options.repoRoot - 骨架仓库目录。
 * @param {object} options.plan - 计划。
 * @param {Map<string, 'upstream' | 'local'>} options.decisions - 冲突决策。
 * @returns {{ written: string[], deleted: string[], unresolved: string[] }} 执行结果。
 */
export function applyPlan({ projectRoot, repoRoot, plan, decisions }) {
  const written = [];
  const deleted = [];
  const unresolved = [];
  const conflictDir = join(projectRoot, '.agents', 'conflicts', new Date().toISOString().replaceAll(/[:.]/gu, '-'));
  const baseTree = listSkeletonTree(repoRoot, plan.baseCommit, plan.variant);
  const targetTree = listSkeletonTree(repoRoot, plan.targetCommit, plan.variant);

  for (const entry of plan.entries) {
    const decision = decisions.get(entry.path);
    const localPath = join(projectRoot, entry.path);
    const targetFile = targetTree.get(entry.path) ?? null;
    const targetContent = targetFile ? readGitFile(repoRoot, plan.targetCommit, targetFile.gitPath) : null;

    if (entry.status === 'add' || entry.status === 'update') {
      mkdirSync(dirname(localPath), { recursive: true });
      writeFileSync(localPath, targetContent, { mode: entry.mode });
      written.push(entry.path);
      continue;
    }

    if (entry.status === 'delete') {
      if (existsSync(localPath)) {
        rmSync(localPath);
        deleted.push(entry.path);
      }
      continue;
    }

    if (entry.status === 'merge' || entry.status === 'merge-conflict') {
      const baseFile = baseTree.get(entry.path) ?? null;
      const baseContent = baseFile ? readGitFile(repoRoot, plan.baseCommit, baseFile.gitPath) : null;
      const localFile = readLocalFile(projectRoot, entry.path);
      const baseJson = baseContent ? JSON.parse(baseContent.toString('utf8')) : {};
      const localJson = localFile ? JSON.parse(localFile.content.toString('utf8')) : {};
      const targetJson = targetContent ? JSON.parse(targetContent.toString('utf8')) : {};
      const merged =
        entry.path === 'package.json'
          ? mergePackageJson(baseJson, localJson, targetJson)
          : mergeReleaseJson(baseJson, localJson, targetJson);

      if (merged.conflicts.length > 0 && decision !== 'upstream') {
        if (decision === 'local' && localFile) {
          // 用户选择保留本地：写入本地原内容，不标记为未解决。
          mkdirSync(dirname(localPath), { recursive: true });
          writeFileSync(localPath, localFile.content, { mode: entry.mode });
          written.push(entry.path);
          continue;
        }
        mkdirSync(dirname(join(conflictDir, entry.path)), { recursive: true });
        writeFileSync(join(conflictDir, `${entry.path}.upstream`), merged.content);
        unresolved.push(entry.path);
        continue;
      }

      mkdirSync(dirname(localPath), { recursive: true });
      writeFileSync(localPath, merged.content, { mode: entry.mode });
      written.push(entry.path);
      continue;
    }

    if (entry.status === 'conflict') {
      if (decision === 'upstream') {
        if (targetContent === null) {
          if (existsSync(localPath)) {
            rmSync(localPath);
            deleted.push(entry.path);
          }
        } else {
          mkdirSync(dirname(localPath), { recursive: true });
          writeFileSync(localPath, targetContent, { mode: entry.mode });
          written.push(entry.path);
        }
        continue;
      }

      if (targetContent !== null) {
        mkdirSync(dirname(join(conflictDir, entry.path)), { recursive: true });
        writeFileSync(join(conflictDir, `${entry.path}.upstream`), targetContent);
      }
      unresolved.push(entry.path);
    }
  }

  return { written, deleted, unresolved };
}

/**
 * 按项目现有的 docs/rules 重新生成规则锁，作为后续同步的基线。
 *
 * @param {string} projectRoot - 项目根目录。
 * @param {string} commit - 对应的骨架 commit。
 * @param {string} variant - 变体。
 * @returns {{ files: Record<string, string> }} 生成的锁内容。
 */
export function seedRulesLock(projectRoot, commit, variant) {
  const rulesRoot = join(projectRoot, 'docs', 'rules');
  const files = {};

  if (existsSync(rulesRoot)) {
    for (const relativePath of walkMarkdown(rulesRoot)) {
      const localPath = `docs/rules/${relativePath}`;
      if (EXCLUDED_RULES.has(localPath)) {
        continue;
      }
      files[localPath] = hashContent(readFileSync(join(rulesRoot, relativePath)));
    }
  }

  return {
    schemaVersion: 2,
    variant,
    sourceCommit: commit,
    syncedAt: new Date().toISOString(),
    files,
  };
}

/**
 * 递归列出目录下的 Markdown 文件（相对目录）。
 *
 * @param {string} root - 根目录。
 * @param {string} [prefix] - 当前相对前缀。
 * @returns {string[]} 相对路径。
 */
function walkMarkdown(root, prefix = '') {
  const current = prefix ? join(root, prefix) : root;
  const files = [];

  for (const entry of readdirSync(current, { withFileTypes: true })) {
    const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...walkMarkdown(root, relativePath));
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      files.push(relativePath);
    }
  }

  return files;
}

/**
 * 解析最新语义化 tag。
 *
 * @param {string} repoRoot - 骨架仓库目录。
 * @returns {string | null} 最新 tag；没有时返回 null。
 */
export function latestTag(repoRoot) {
  const output = git(repoRoot, ['tag', '--list'], { encoding: 'utf8' });
  const tags = output
    .split('\n')
    .map((tag) => tag.trim())
    .filter((tag) => SEMVER.test(tag));

  if (tags.length === 0) {
    return null;
  }

  return tags.sort((left, right) => left.localeCompare(right, undefined, { numeric: true })).at(-1);
}

/**
 * 把 ref 解析为 commit。
 *
 * @param {string} repoRoot - 仓库目录。
 * @param {string} ref - tag/branch/commit。
 * @returns {string} 完整 commit。
 */
export function resolveCommit(repoRoot, ref) {
  return git(repoRoot, ['rev-parse', '--verify', `${ref}^{commit}`], { encoding: 'utf8' }).trim();
}

/**
 * 判断 ancestor 是否为 descendant 的祖先（相等也算）。
 *
 * 用于拒绝“目标比当前基准旧”的同步/升级：远端缺少新 tag 时 latestTag 会返回旧版本，
 * 不拦住就会把派生项目的受管文件回退到旧骨架。
 *
 * @param {string} repoRoot - 骨架仓库目录。
 * @param {string} ancestor - 候选祖先 commit。
 * @param {string} descendant - 候选后代 commit。
 * @returns {boolean} ancestor 是否为 descendant 的祖先。
 */
export function isAncestor(repoRoot, ancestor, descendant) {
  try {
    git(repoRoot, ['merge-base', '--is-ancestor', ancestor, descendant]);
    return true;
  } catch (error) {
    if (error && typeof error === 'object' && 'status' in error && error.status === 1) {
      return false;
    }
    throw error;
  }
}

/**
 * 按目标 commit 的 docs/rules 生成规则锁；锁里记录上游 hash，本地改动仍可被下次同步发现。
 *
 * @param {string} repoRoot - 骨架仓库目录。
 * @param {string} commit - 目标 commit。
 * @param {string} variant - 变体。
 * @returns {{ schemaVersion: number, variant: string, sourceCommit: string, syncedAt: string, files: Record<string, string> }} 规则锁。
 */
export function rulesLockFromCommit(repoRoot, commit, variant) {
  const tree = listSkeletonTree(repoRoot, commit, variant);
  const files = {};

  for (const [relativePath, file] of tree) {
    if (!relativePath.startsWith(RULES_PREFIX) || !relativePath.endsWith('.md') || EXCLUDED_RULES.has(relativePath)) {
      continue;
    }
    files[relativePath] = hashContent(readGitFile(repoRoot, commit, file.gitPath));
  }

  return {
    schemaVersion: 2,
    variant,
    sourceCommit: commit,
    syncedAt: new Date().toISOString(),
    files,
  };
}

/**
 * 更新项目的架构来源 ref/commit；只改这两个字段，其余内容保持。
 *
 * @param {string} projectRoot - 项目根目录。
 * @param {string} ref - 新 ref。
 * @param {string} commit - 新 commit。
 * @returns {void}
 */
export function updateSourceRef(projectRoot, ref, commit) {
  const sourcePath = join(projectRoot, '.agents', 'architecture-source.json');
  const source = JSON.parse(readFileSync(sourcePath, 'utf8'));
  source.ref = ref;
  source.commit = commit;
  writeJson(sourcePath, source);
}

/**
 * 比较两个语义化 tag，返回 major/minor/patch/none。
 *
 * @param {string} from - 起始 tag。
 * @param {string} to - 目标 tag。
 * @returns {'major' | 'minor' | 'patch' | 'none'} 变更级别。
 */
export function versionDelta(from, to) {
  const left = SEMVER.exec(from ?? '');
  const right = SEMVER.exec(to ?? '');
  if (!left || !right) {
    return 'none';
  }
  if (left[1] !== right[1]) {
    return 'major';
  }
  if (left[2] !== right[2]) {
    return 'minor';
  }
  if (left[3] !== right[3]) {
    return 'patch';
  }

  return 'none';
}

/**
 * 判断路径是否在受管范围内，供 CLI 过滤用户决策参数。
 *
 * @param {string} relativePath - 相对路径。
 * @returns {boolean} 是否受管。
 */
export function isManagedPath(relativePath) {
  return classifyPath(relativePath) !== null;
}

/**
 * 确保路径是项目根目录下的受管相对路径，防止 --accept/--keep 越界。
 *
 * @param {string} value - 用户输入。
 * @returns {string} 规范化路径。
 */
export function normalizeManagedPath(value) {
  const normalized = toPosix(value).replace(/^\.\//u, '');
  if (normalized.startsWith('/') || normalized.includes('../') || normalized === '..') {
    throw new Error(`路径必须是项目内相对路径: ${value}`);
  }
  if (!isManagedPath(normalized)) {
    throw new Error(`路径不在受管范围: ${normalized}`);
  }

  return normalized;
}

/**
 * 读取项目来源配置并校验必要字段。
 *
 * @param {string} projectRoot - 项目根目录。
 * @returns {{ variant: string, repository: string, ref: string, commit: string | null }} 来源配置。
 */
export function readProjectSource(projectRoot) {
  const sourcePath = join(projectRoot, '.agents', 'architecture-source.json');
  if (!existsSync(sourcePath)) {
    throw new Error('缺少 .agents/architecture-source.json，无法确定项目来源。');
  }
  const source = JSON.parse(readFileSync(sourcePath, 'utf8'));
  const variant = source.variant ?? source.architecture;
  if (!['spa', 'ssr', 'rn', 'monorepo'].includes(variant)) {
    throw new Error(`architecture-source.json 的 variant 不合法: ${variant}`);
  }

  return {
    variant,
    repository: source.repository,
    ref: source.ref ?? source.branch,
    commit: source.commit ?? null,
  };
}

/**
 * 在临时目录 clone 骨架仓库，供计划/执行阶段读取 git 内容。
 *
 * @param {string} repository - 仓库地址。
 * @returns {{ repoRoot: string, cleanup: () => void }} 临时仓库。
 */
export function cloneRepository(repository) {
  const temporary = mkdtempSync(join(tmpdir(), 'skeleton-upgrade-'));
  try {
    git(process.cwd(), ['clone', '--quiet', repository, temporary]);
  } catch (error) {
    rmSync(temporary, { recursive: true, force: true });
    throw error;
  }

  return { repoRoot: temporary, cleanup: () => rmSync(temporary, { recursive: true, force: true }) };
}

/**
 * 写入计划或报告 JSON。
 *
 * @param {string} filePath - 文件路径。
 * @param {unknown} value - 内容。
 * @returns {void}
 */
export function writeJson(filePath, value) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

/**
 * 读取计划文件。
 *
 * @param {string} filePath - 文件路径。
 * @returns {any} 计划。
 */
export function readPlan(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

/**
 * 返回当前时间戳（秒级），用于报告文件名。
 *
 * @returns {string} 时间戳。
 */
export function timestamp() {
  return new Date().toISOString().replaceAll(/[:.]/gu, '-');
}

/**
 * 判断文件是否存在且为普通文件。
 *
 * @param {string} filePath - 文件路径。
 * @returns {boolean} 是否为普通文件。
 */
export function isFile(filePath) {
  return existsSync(filePath) && statSync(filePath).isFile();
}

/**
 * 从目录读取文件内容；不存在返回 null。
 *
 * @param {string} root - 根目录。
 * @param {string} relativePath - 相对路径。
 * @returns {Buffer | null} 内容。
 */
export function readFileIfExists(root, relativePath) {
  const filePath = join(root, relativePath);
  return existsSync(filePath) ? readFileSync(filePath) : null;
}

/**
 * 把绝对路径转为项目内 POSIX 相对路径。
 *
 * @param {string} root - 根目录。
 * @param {string} absolutePath - 绝对路径。
 * @returns {string} 相对路径。
 */
export function relativePath(root, absolutePath) {
  return toPosix(relative(root, absolutePath));
}

#!/usr/bin/env node
/**
 * 校验当前项目是否具备骨架要求的门禁。
 *
 * 初始化完成、派生项目体检、CI 都可调用；缺任一项即退出码非 0。
 *
 * 用法：node scripts/verify-gates.mjs
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import process from 'node:process';

const ROOT = process.cwd();
const results = [];

/**
 * 向上查找 workspace 根：含 `pnpm-workspace.yaml` 的目录；单应用项目返回 undefined。
 *
 * @param {string} start - 起始目录。
 * @returns {string|undefined} workspace 根目录。
 */
function findWorkspaceRoot(start) {
  let current = start;
  for (;;) {
    if (existsSync(join(current, 'pnpm-workspace.yaml'))) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
}

const WORKSPACE_ROOT = findWorkspaceRoot(ROOT);

/**
 * 当前是否在 workspace（monorepo）里运行的应用目录。
 *
 * 为真时 `.husky/` 与 `.nvmrc` 由仓库根持有，应用侧只校验自己负责的门禁。
 */
const isWorkspaceApp = Boolean(WORKSPACE_ROOT && WORKSPACE_ROOT !== ROOT);

/**
 * 解析可能由 workspace 根持有的文件：应用内缺失时回退到 workspace 根。
 *
 * monorepo 里 `.nvmrc`、`.husky/` 与策略文件由根统一持有，应用内不再保留副本。
 *
 * @param {string} relativePath - 相对路径。
 * @returns {string} 绝对路径。
 */
function resolveWorkspaceFile(relativePath) {
  const local = join(ROOT, relativePath);
  if (existsSync(local) || !WORKSPACE_ROOT || WORKSPACE_ROOT === ROOT) {
    return local;
  }

  return join(WORKSPACE_ROOT, relativePath);
}

/**
 * 读取文件内容，缺失返回空串。
 *
 * @param {string} path - 绝对路径。
 * @returns {string} 文件内容。
 */
function readIfExists(path) {
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
}

/**
 * 记录一项检查结果。
 *
 * @param {string} name - 检查项名称。
 * @param {boolean} passed - 是否通过。
 * @param {string} [detail] - 失败说明。
 * @returns {void}
 */
function check(name, passed, detail = '') {
  results.push({ name, passed, detail });
}

/**
 * 读取 JSON 文件，失败返回 null。
 *
 * @param {string} relativePath - 相对路径。
 * @returns {any} 解析结果。
 */
function readJson(relativePath) {
  const path = join(ROOT, relativePath);
  if (!existsSync(path)) {
    return null;
  }

  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * 列出匹配前缀的配置文件。
 *
 * @param {string} directory - 相对目录。
 * @param {RegExp} pattern - 文件名模式。
 * @returns {string[]} 文件路径。
 */
function listFiles(directory, pattern) {
  const absolute = join(ROOT, directory);
  if (!existsSync(absolute)) {
    return [];
  }

  return readdirSync(absolute)
    .filter((name) => pattern.test(name))
    .map((name) => join(directory, name));
}

/**
 * 判断 workflow 是否在 pnpm/action-setup 步骤里写死了 version。
 *
 * pnpm 版本只允许由 package.json 的 packageManager 声明，workflow 里再写一份必然漂移。
 *
 * @param {string} text - workflow 原文。
 * @returns {boolean} 是否写死。
 */
function hasPnpmVersionPin(text) {
  const lines = text.split('\n');

  return lines.some((line, index) => {
    if (!/^\s*(?:-\s*)?uses:\s*['"]?pnpm\/action-setup@/u.test(line)) {
      return false;
    }

    return lines.slice(index + 1, index + 6).some((next) => /^\s+version:/u.test(next));
  });
}

const packageJson = readJson('package.json') ?? {};
const scripts = packageJson.scripts ?? {};
const sourceConfig = readJson('.agents/architecture-source.json');
const variant = sourceConfig?.variant ?? sourceConfig?.architecture;
const isWebVariant = variant === 'spa' || variant === 'ssr';

/**
 * 门禁三档脚本是否齐备：Full（quality:check）/ Fast / Changed。
 *
 * @param scripts - package.json scripts。
 * @returns 三档是否都存在。
 */
function hasPushTiers(scripts) {
  return ['quality:check', 'verify:push', 'verify:push:changed'].every((name) => typeof scripts[name] === 'string');
}
const requiredScripts = [
  'typecheck',
  'lint',
  'test',
  'format:check',
  'quality:check',
  'check:hygiene',
  'check:gates',
  'check:config',
  'env:init',
  ...(isWebVariant
    ? ['check:security', 'check:changed', 'check:architecture', 'check:seo', 'check:ui', 'check:reuse', 'check:logs']
    : []),
];

for (const script of requiredScripts) {
  check(`package.json 含 ${script}`, typeof scripts[script] === 'string');
}

check('packageManager 已固定', typeof packageJson.packageManager === 'string');

const enginesNode = typeof packageJson.engines?.node === 'string' ? packageJson.engines.node : '';
const nodeMajor = /(\d+)/u.exec(enginesNode)?.[1] ?? '';
const nvmrc = readIfExists(resolveWorkspaceFile('.nvmrc')).trim();
check('package.json 声明 engines.node', Boolean(enginesNode), enginesNode);
check(
  '.nvmrc 与 engines.node 主版本一致',
  Boolean(nvmrc) && nvmrc === nodeMajor,
  `.nvmrc=${nvmrc || '缺失'} / engines.node=${enginesNode || '缺失'}`,
);

for (const script of ['check-repo-hygiene.mjs', 'check-config-layout.mjs', 'verify-gates.mjs', 'init-local-env.mjs']) {
  check(`scripts/${script} 存在`, existsSync(join(ROOT, 'scripts', script)));
}
if (isWebVariant) {
  for (const script of [
    'check-security.mjs',
    'check-staged.mjs',
    'check-commit-evidence.mjs',
    'check-changed.mjs',
    'check-version-cache.mjs',
    'check-seo-routing.mjs',
    'check-seo-content.mjs',
    'check-seo-runtime.mjs',
    'check-ui-boundary.mjs',
    'check-logging.mjs',
    'check-i18n-copy.mjs',
    'check-a11y.mjs',
    'check-architecture-staged.mjs',
    'build.sh',
    'deploy.sh',
    'install-toolchain.sh',
  ]) {
    check(`scripts/${script} 存在`, existsSync(join(ROOT, 'scripts', script)));
  }
  check('package.json 含 build:release', typeof scripts['build:release'] === 'string');
  check('package.json 含 deploy', typeof scripts.deploy === 'string');
}

if (variant === 'ssr') {
  // standalone 是 SSR 的唯一交付形态：布局解析与冒烟必须成对存在，
  // 否则 pnpm 软链一旦跨出输出根，门禁全绿而制品在服务器上起不来。
  for (const script of ['standalone-layout.mjs', 'check-standalone-smoke.mjs']) {
    check(`scripts/${script} 存在`, existsSync(join(ROOT, 'scripts', script)));
  }
  check('package.json 含 check:standalone', typeof scripts['check:standalone'] === 'string');
  check('quality:check 串联 standalone 冒烟', /check:standalone/u.test(scripts['quality:check'] ?? ''));
}

check('config/policy/repo-hygiene.json 存在', existsSync(resolveWorkspaceFile('config/policy/repo-hygiene.json')));

const preCommit = readIfExists(resolveWorkspaceFile('.husky/pre-commit'));
check('pre-commit 调用卫生检查', /check-repo-hygiene|check-staged/u.test(preCommit));
if (isWebVariant) {
  // monorepo 里 hook 由仓库根持有、作用于整个仓库，应用侧不重复要求；
  // 推送时的门禁由根 pre-push 的 Changed 档覆盖，Full 在交付 / 合并前手动跑。
  if (!isWorkspaceApp) {
    check('pre-commit 调用分片安全检查', /check-staged/u.test(preCommit));

    const commitMsg = readIfExists(resolveWorkspaceFile('.husky/commit-msg'));
    check('commit-msg 调用提交证据检查', /check-commit-evidence/u.test(commitMsg));
  }

  const prePush = readIfExists(resolveWorkspaceFile('.husky/pre-push'));
  check('pre-push 调用门禁档位', /quality:check|verify:push|pnpm check/u.test(prePush));
  check('存在 Full / Fast / Changed 三档脚本', hasPushTiers(scripts));
  check('quality:check 串联安全扫描', /check:security/u.test(scripts['quality:check'] ?? ''));
  check('quality:check 串联共享复用检查', /check:reuse/u.test(scripts['quality:check'] ?? ''));
} else {
  const prePush = readIfExists(resolveWorkspaceFile('.husky/pre-push'));
  check('pre-push 调用门禁档位', /quality:check|verify:push|pnpm check/u.test(prePush));
  check('存在 Full / Fast / Changed 三档脚本', hasPushTiers(scripts));
}

const gateConfig = readJson('config/policy/repo-gates.json') ?? {};
const ciCommands = gateConfig.ciCommands ?? ['check:hygiene', 'check:gates', 'test', 'build'];

// 门禁权威在本地 hook：CI 可能是 GitHub Actions / 云效 Flow / Gitee Go，也可能是私有构建，
// 因此 workflow 只做「有则校验」；没有 CI 不失败，但必须有 pre-push 门禁档位。
const workflows = listFiles('.github/workflows', /\.ya?ml$/u);
if (workflows.length > 0) {
  const workflowText = workflows.map((file) => readFileSync(join(ROOT, file), 'utf8')).join('\n');
  for (const command of ciCommands) {
    check(`CI 包含 ${command}`, workflowText.includes(`pnpm ${command}`));
  }
  check('CI 不在 workflow 里写死 node-version', !/node-version:\s*['"]?\d/u.test(workflowText));
  check('CI 用 node-version-file 读取 .nvmrc', /node-version-file:\s*['"]?[^\n]*\.nvmrc/u.test(workflowText));
  check('CI 不写死 pnpm 版本（统一由 packageManager 声明）', !hasPnpmVersionPin(workflowText));
}

const eslintConfig = ['eslint.config.js', 'eslint.config.mjs'].find((file) => existsSync(join(ROOT, file)));
check('存在 ESLint 配置', Boolean(eslintConfig));
if (gateConfig.requireExplicitAnyRule !== false) {
  check(
    'ESLint 仍将 no-explicit-any 设为 error',
    Boolean(eslintConfig) &&
      /'@typescript-eslint\/no-explicit-any':\s*'error'/u.test(readFileSync(join(ROOT, eslintConfig), 'utf8')),
  );
}

const architectureTests = listFiles('src/test/architecture', /\.test\.tsx?$/u);
check('存在架构测试', architectureTests.length > 0);

const rules = listFiles('docs/rules', /\.md$/u);
check('存在 docs/rules', rules.length > 0);

check('architecture-source.json 已绑定变体', Boolean(variant));

const failed = results.filter((result) => !result.passed);
for (const result of results) {
  process.stdout.write(`${result.passed ? '✅' : '❌'} ${result.name}${result.detail ? `（${result.detail}）` : ''}\n`);
}
process.stdout.write(`\n门禁检查：${results.length - failed.length}/${results.length} 通过\n`);

if (failed.length > 0) {
  process.exitCode = 1;
}

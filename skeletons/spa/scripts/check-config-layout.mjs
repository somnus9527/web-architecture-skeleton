#!/usr/bin/env node
/**
 * 配置布局校验：根目录只允许保留工具硬编码/生态约定的入口，其余配置必须在 config/ 下，
 * 且所有调用点显式传入 --config。
 *
 * 目的：防止配置重新长回根目录，也防止漏传 --config 导致工具静默使用默认配置。
 *
 * 用法：node scripts/check-config-layout.mjs
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import process from 'node:process';

const ROOT = process.cwd();
const failures = [];

/**
 * 由 workspace 根统一持有、应用内不重复的配置；monorepo 里应用侧检查时向上解析。
 */
const WORKSPACE_OWNED = new Set(['config/lint/commitlint.config.cjs', 'config/policy/repo-hygiene.json']);

/**
 * 向上查找 workspace 根：含 `pnpm-workspace.yaml` 的目录。
 *
 * 单应用项目自己就是根，找不到时返回 undefined，行为与之前一致；monorepo 里应用目录往上
 * 命中的是仓库根，用于放行那些已被上提到根的共享配置。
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
 * 读取 JSON，失败返回 null。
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
 * 记录一项失败。
 *
 * @param {string} message - 失败说明。
 * @returns {void}
 */
function fail(message) {
  failures.push(message);
}

const sourceConfig = readJson('.agents/architecture-source.json') ?? {};
const variant = sourceConfig.variant ?? sourceConfig.architecture ?? 'spa';

const COMMON_FILES = [
  'package.json',
  'pnpm-lock.yaml',
  'README.md',
  'AGENTS.md',
  '.gitignore',
  '.nvmrc',
  '.editorconfig',
  '.prettierignore',
  '.prettierrc.json',
];

const COMMON_DIRECTORIES = ['.agents', '.github', '.husky', 'config', 'docs', 'scripts', 'src'];

const LAYOUTS = {
  spa: {
    files: [...COMMON_FILES, 'index.html', 'tsconfig.json', 'THIRD_PARTY_NOTICES.md', 'eslint.config.js'],
    directories: [...COMMON_DIRECTORIES, 'e2e', 'mocks', 'public'],
    required: [
      'config/README.md',
      'config/env/.env.example',
      'config/env/.env.mock',
      'config/env/.env.dev.example',
      'config/env/.env.test.example',
      'config/env/.env.prod.example',
      'config/build/vite.config.ts',
      'config/deploy/release.json',
      'config/test/vitest.config.ts',
      'config/test/playwright.config.ts',
      'config/typescript/tsconfig.app.json',
      'config/typescript/tsconfig.node.json',
      'config/lint/commitlint.config.cjs',
      'config/policy/license-policy.json',
      'config/policy/security-allowlist.json',
      'config/policy/sri-allowlist.json',
      'config/policy/repo-hygiene.json',
    ],
  },
  ssr: {
    files: [
      ...COMMON_FILES,
      'pnpm-workspace.yaml',
      'next.config.ts',
      'next-env.d.ts',
      'tsconfig.json',
      'THIRD_PARTY_NOTICES.md',
      'eslint.config.js',
    ],
    directories: [...COMMON_DIRECTORIES, 'e2e', 'mock', 'public'],
    required: [
      'config/README.md',
      'config/env/.env.example',
      'config/env/.env.mock',
      'config/env/.env.dev.example',
      'config/env/.env.test.example',
      'config/env/.env.prod.example',
      'config/test/vitest.config.ts',
      'config/test/playwright.config.ts',
      'config/typescript/tsconfig.build.json',
      'config/lint/commitlint.config.cjs',
      'config/deploy/ecosystem.config.cjs',
      'config/deploy/release.json',
      'config/policy/license-policy.json',
      'config/policy/security-allowlist.json',
      'config/policy/sri-allowlist.json',
      'config/policy/repo-hygiene.json',
    ],
  },
  rn: {
    files: [
      ...COMMON_FILES,
      'pnpm-workspace.yaml',
      'app.json',
      'eas.json',
      'babel.config.js',
      'tsconfig.json',
      'eslint.config.mjs',
    ],
    directories: [...COMMON_DIRECTORIES, '.expo', 'app', 'assets'],
    required: [
      'config/README.md',
      'config/env/.env.development.example',
      'config/env/.env.mock.example',
      'config/env/.env.production.example',
      'config/env/.env.staging.example',
      'config/env/.env.test.example',
      'config/test/jest.config.js',
      'config/policy/repo-gates.json',
      'config/policy/repo-hygiene.json',
    ],
  },
  monorepo: {
    files: [...COMMON_FILES, 'pnpm-workspace.yaml', 'eslint.config.mjs'],
    directories: [...COMMON_DIRECTORIES, 'apps', 'packages'],
    required: [
      'config/README.md',
      'config/lint/commitlint.config.cjs',
      'config/typescript/tsconfig.base.json',
      'config/policy/repo-hygiene.json',
    ],
  },
};

const layout = LAYOUTS[variant];
if (!layout) {
  throw new Error(`未知变体: ${variant}`);
}

/** 生成物与编辑器本地目录不参与布局检查。 */
const IGNORED_ENTRIES = new Set([
  '.git',
  '.DS_Store',
  '.vscode',
  '.idea',
  '.eslintcache',
  'pnpm-debug.log',
  'node_modules',
  /* pnpm 可能把 store 落到仓库根（.gitignore 已忽略），它是缓存不是配置。 */
  '.pnpm-store',
  'dist',
  '.next',
  'coverage',
  'output',
  'test-results',
  'playwright-report',
  'blob-report',
  'tsconfig.tsbuildinfo',
  '.expo',
  'expo-env.d.ts',
]);

/** 已下沉的历史根路径：出现即视为回潮。 */
const FORBIDDEN_ROOT_ENTRIES = [
  '.env.example',
  '.env.mock',
  '.env.dev.example',
  '.env.test.example',
  '.env.prod.example',
  '.license-policy.json',
  '.security-allowlist.json',
  '.sri-allowlist.json',
  '.repo-hygiene.json',
  'repo-hygiene.json',
  'vite.config.ts',
  'vitest.config.ts',
  'playwright.config.ts',
  'jest.config.js',
  'commitlint.config.cjs',
  'tsconfig.app.json',
  'tsconfig.node.json',
  'tsconfig.base.json',
  'tsconfig.build.json',
  'ecosystem.config.cjs',
  'a11y.html',
  'env',
];

const allowedFiles = new Set(layout.files);
const allowedDirectories = new Set(layout.directories);

for (const entry of readdirSync(ROOT, { withFileTypes: true })) {
  if (IGNORED_ENTRIES.has(entry.name)) {
    continue;
  }
  const allowed = entry.isDirectory() ? allowedDirectories : allowedFiles;
  if (!allowed.has(entry.name)) {
    fail(
      `根目录出现未登记${entry.isDirectory() ? '目录' : '文件'}: ${entry.name}；` +
        '配置请放 config/，入口文件请先在 config/README.md 与 scripts/check-config-layout.mjs 登记。',
    );
  }
}

for (const relativePath of FORBIDDEN_ROOT_ENTRIES) {
  if (existsSync(join(ROOT, relativePath)) && !layout.required.includes(relativePath)) {
    fail(`根目录仍存在已下沉的配置: ${relativePath}；请移动到 config/ 对应子目录。`);
  }
}

for (const relativePath of layout.required) {
  if (existsSync(join(ROOT, relativePath))) {
    continue;
  }

  // monorepo：这些配置由 workspace 根持有，应用侧不再要求副本。
  if (
    WORKSPACE_ROOT &&
    WORKSPACE_ROOT !== ROOT &&
    WORKSPACE_OWNED.has(relativePath) &&
    existsSync(join(WORKSPACE_ROOT, relativePath))
  ) {
    continue;
  }

  fail(`缺少配置: ${relativePath}`);
}

const packageJson = readJson('package.json') ?? {};
const scripts = packageJson.scripts ?? {};

/**
 * 断言命令包含必需的参数。
 *
 * @param {string} name - 脚本名或文件。
 * @param {string} command - 命令原文。
 * @param {RegExp} pattern - 工具调用模式。
 * @param {string} requiredFlag - 必须出现的参数。
 * @returns {void}
 */
function requireFlag(name, command, pattern, requiredFlag) {
  if (pattern.test(command) && !command.includes(requiredFlag)) {
    fail(`${name}: 调用 ${pattern.source} 时必须带 ${requiredFlag}`);
  }
}

for (const [name, command] of Object.entries(scripts)) {
  if (typeof command !== 'string') {
    continue;
  }

  requireFlag(name, command, /(?:^|[\s"'&|;])vite(?:\s|$)/u, '--config config/build/vite.config.ts');
  requireFlag(name, command, /(?:^|[\s"'|;&])vitest(?:\s|$)/u, '--config config/test/vitest.config.ts');
  requireFlag(name, command, /playwright\s+test/u, '--config config/test/playwright.config.ts');
  requireFlag(name, command, /(?:^|[\s"'|;&])jest(?:\s|$)/u, '--config config/test/jest.config.js');
  requireFlag(name, command, /commitlint(?:\s|$)/u, '--config config/lint/commitlint.config.cjs');
  requireFlag(name, command, /run-vite-with-env\.mjs/u, '--config config/build/vite.config.ts');

  for (const match of command.matchAll(/--env-file=([^\s"']+)/gu)) {
    if (!match[1].startsWith('config/env/')) {
      fail(`${name}: --env-file 必须指向 config/env/，当前为 ${match[1]}`);
    }
  }
}

const commitMsgPath = join(ROOT, '.husky', 'commit-msg');
if (existsSync(commitMsgPath)) {
  const commitMsg = readFileSync(commitMsgPath, 'utf8');
  if (commitMsg.includes('commitlint') && !commitMsg.includes('--config config/lint/commitlint.config.cjs')) {
    fail('.husky/commit-msg: commitlint 必须带 --config config/lint/commitlint.config.cjs');
  }
}

if (variant === 'spa' || variant === 'ssr') {
  for (const script of ['check-architecture-staged.mjs', 'check-changed.mjs']) {
    const path = join(ROOT, 'scripts', script);
    if (existsSync(path)) {
      const source = readFileSync(path, 'utf8');
      if (source.includes("'vitest'") || source.includes("'vitestBin'")) {
        if (!source.includes('config/test/vitest.config.ts')) {
          fail(`scripts/${script}: 直接调用 vitest 时必须带 --config config/test/vitest.config.ts`);
        }
      }
    }
  }
}

if (variant === 'spa') {
  const tsconfig = readJson('tsconfig.json') ?? {};
  const references = tsconfig.references ?? [];
  if (!references.some((entry) => String(entry.path).includes('config/typescript/tsconfig.app.json'))) {
    fail('tsconfig.json: 根入口必须 references config/typescript/tsconfig.app.json');
  }

  const mockStarter = join(ROOT, 'scripts', 'start-vite-mock.mjs');
  if (existsSync(mockStarter) && !readFileSync(mockStarter, 'utf8').includes('config/build/vite.config.ts')) {
    fail('scripts/start-vite-mock.mjs: 启动 Vite 时必须带 --config config/build/vite.config.ts');
  }
}

if (failures.length > 0) {
  process.stderr.write(`配置布局校验失败（${failures.length} 项）：\n`);
  for (const failure of failures) {
    process.stderr.write(`  - ${failure}\n`);
  }
  process.exit(1);
}

process.stdout.write(`配置布局校验通过（${variant}）\n`);

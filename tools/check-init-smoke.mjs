#!/usr/bin/env node
/**
 * 初始化冒烟测试。
 *
 * 对每个变体复制一份骨架到临时目录，运行真实初始化，再断言：
 * 1. 初始化脚本能跑完（文档锚点没有失配）；
 * 2. 生成物里没有已下线的后端规则与模板仓引用；
 * 3. 生成物仍能通过静态门禁自检（scripts/verify-gates.mjs，不含安装与编译）；
 * 4. 同时给 --source 与 --repo/--ref 时，来源记录取后者而非 working-tree；
 * 5. 生成物按模板生成本地 env，且被 git 暂存（跟踪型门禁有文件可扫）。
 *
 * 注意：本脚本用 --no-install --skip-check 运行，只覆盖身份绑定、env 生成、暂存与静态门禁；
 * 真装依赖后的 pnpm quality:check 由 CI 的质量矩阵另行覆盖。
 *
 * 用法：node tools/check-init-smoke.mjs
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';

const ROOT = process.cwd();
const PROJECT_ID = 'init-smoke-app';

/**
 * 已下线资源的引用模式：按 D7 后端规则不再分发。
 */
const FORBIDDEN_PATTERNS = [
  { pattern: 'docs/rules/backend', reason: 'Java 后端规则已不再分发' },
  { pattern: 'docs/rules/next-backend', reason: 'Next 后端规则已不再分发' },
  { pattern: 'backend-architecture-skeleton', reason: '后端模板仓已不再作为前置依赖' },
];

/**
 * 各变体。
 */
const VARIANTS = ['spa', 'ssr', 'rn'];

/**
 * 递归收集 markdown 文件。
 *
 * @param {string} directory - 目录绝对路径。
 * @returns {string[]} 文件绝对路径。
 */
function listMarkdown(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolute = join(directory, entry.name);
    if (entry.isDirectory()) {
      return listMarkdown(absolute);
    }
    return entry.name.endsWith('.md') ? [absolute] : [];
  });
}

/**
 * 在一个变体上执行冒烟测试。
 *
 * @param {string} variant - 变体名。
 * @returns {string[]} 失败描述。
 */
function checkVariant(variant) {
  const failures = [];
  const workdir = mkdtempSync(join(tmpdir(), `skeleton-${variant}-`));
  const target = join(workdir, PROJECT_ID);

  try {
    try {
      execFileSync(
        process.execPath,
        [
          join(ROOT, 'tools', 'scaffold.mjs'),
          '--type',
          variant,
          '--name',
          PROJECT_ID,
          '--target',
          target,
          '--source',
          ROOT,
          '--no-install',
          '--no-git',
          '--skip-check',
        ],
        { cwd: ROOT, stdio: 'pipe' },
      );
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return [`${variant}: 初始化失败 ${detail.split('\n')[0]}`];
    }

    if (existsSync(join(target, '.agents', 'skills'))) {
      failures.push(`${variant}: 生成物不应再携带 .agents/skills`);
    }

    const source = JSON.parse(readFileSync(join(target, '.agents', 'architecture-source.json'), 'utf8'));
    if (!source.ref || !source.commit) {
      failures.push(`${variant}: architecture-source.json 缺少 ref/commit`);
    }

    const rulesLock = JSON.parse(readFileSync(join(target, '.agents', 'architecture-rules-lock.json'), 'utf8'));
    if (!rulesLock.files || Object.keys(rulesLock.files).length === 0) {
      failures.push(`${variant}: architecture-rules-lock.json 未按 docs/rules 播种`);
    }
    if (rulesLock.sourceCommit !== source.commit) {
      failures.push(`${variant}: rules lock 的 sourceCommit 与来源 commit 不一致`);
    }

    // --source 只复制骨架源文件，不把工作区里跑测试/构建留下的产物带进新项目。
    for (const leaked of ['test-results', 'playwright-report', 'blob-report', 'tsconfig.tsbuildinfo']) {
      if (existsSync(join(target, leaked))) {
        failures.push(`${variant}: --source 复制了骨架工作区的产物 ${leaked}`);
      }
    }

    if (variant === 'spa' || variant === 'ssr') {
      const releaseConfig = JSON.parse(readFileSync(join(target, 'config', 'deploy', 'release.json'), 'utf8'));
      if (releaseConfig.entryName !== PROJECT_ID || releaseConfig.projectId !== PROJECT_ID) {
        failures.push(`${variant}: release.json 未绑定 ${PROJECT_ID}`);
      }
    }

    if (variant === 'spa') {
      const contract = readFileSync(join(target, 'mocks', 'openapi.yaml'), 'utf8');
      if (contract.includes('__Host-spa-app-session')) {
        failures.push('spa: OpenAPI 仍使用占位 cookie __Host-spa-app-session');
      }
      if (!contract.includes(`__Host-${PROJECT_ID}-session`)) {
        failures.push(`spa: OpenAPI cookie 未绑定为 __Host-${PROJECT_ID}-session`);
      }

      // .gitignore 的 build 规则不能误伤 config/build；否则首个提交会漏掉 Vite 配置。
      execFileSync('git', ['-c', 'init.defaultBranch=main', 'init', '-q'], { cwd: target });
      execFileSync('git', ['add', '-A'], { cwd: target });
      const trackedFiles = execFileSync('git', ['ls-files'], { cwd: target, encoding: 'utf8' }).split('\n');
      if (!trackedFiles.includes('config/build/vite.config.ts')) {
        failures.push('spa: config/build/vite.config.ts 未被 Git 跟踪（.gitignore 误伤构建配置）');
      }
    }

    if (variant === 'ssr') {
      const runtimeKeys = readFileSync(join(target, 'config', 'deploy', 'runtime-env.keys'), 'utf8');
      for (const key of ['NEXT_PUBLIC_APP_ENV', 'NEXT_PUBLIC_APP_ORIGIN']) {
        if (!new RegExp(`^${key}=config\\?$`, 'mu').test(runtimeKeys)) {
          failures.push(`ssr: runtime-env.keys 未声明必需运行变量 ${key}`);
        }
      }

      const composeOutput = join(workdir, 'compose.yml');
      execFileSync(
        process.execPath,
        [join(target, 'scripts', 'render-compose.mjs'), '--root', target, '--out', composeOutput, '--port', '18080'],
        { cwd: target, stdio: 'pipe' },
      );
      const compose = readFileSync(composeOutput, 'utf8');
      if (!/^\s+export PORT=3001$/mu.test(compose)) {
        failures.push('ssr: 冒烟 compose 未把 appUpstream 端口注入 SSR 进程（PORT）');
      }

      const zhLocale = JSON.parse(readFileSync(join(target, 'src', 'locale', 'zh-CN.json'), 'utf8'));
      if (zhLocale.metadata?.siteName !== `${PROJECT_ID}-web`) {
        failures.push(`ssr: zh-CN siteName 未绑定为 ${PROJECT_ID}-web`);
      }

      // Next 16 要求 turbopack.root 与 outputFileTracingRoot 取值一致，否则每次构建都告警。
      if (readFileSync(join(target, 'next.config.ts'), 'utf8').includes('root: process.cwd()')) {
        failures.push('ssr: turbopack.root 必须与 outputFileTracingRoot 取同一解析结果');
      }
    }

    for (const file of listMarkdown(target)) {
      const content = readFileSync(file, 'utf8');
      for (const { pattern, reason } of FORBIDDEN_PATTERNS) {
        if (content.includes(pattern)) {
          failures.push(`${variant}: ${file.slice(target.length + 1)} 仍引用 ${pattern}（${reason}）`);
        }
      }
    }

    try {
      execFileSync(process.execPath, [join(target, 'scripts', 'verify-gates.mjs')], {
        cwd: target,
        stdio: 'pipe',
      });
    } catch {
      failures.push(`${variant}: 初始化产物未通过静态门禁自检（verify-gates）`);
    }

    return failures;
  } finally {
    rmSync(workdir, { recursive: true, force: true });
  }
}

/**
 * monorepo 组合生成冒烟测试：生成 spa + ssr 两个应用，校验继承与剥离结果。
 *
 * @returns {string[]} 失败描述。
 */
function checkMonorepo() {
  const failures = [];
  const workdir = mkdtempSync(join(tmpdir(), 'skeleton-monorepo-'));
  const target = join(workdir, 'smoke-mono');

  try {
    execFileSync(
      process.execPath,
      [
        join(ROOT, 'tools', 'scaffold.mjs'),
        '--type',
        'monorepo',
        '--name',
        'smoke-mono',
        '--target',
        target,
        '--apps',
        'spa:web,ssr:site',
        '--source',
        ROOT,
        '--no-install',
        '--no-git',
        '--skip-check',
      ],
      { cwd: ROOT, stdio: 'pipe' },
    );

    const rootManifest = JSON.parse(readFileSync(join(target, 'package.json'), 'utf8'));
    if (rootManifest.name !== 'smoke-mono') {
      failures.push('monorepo: 根 package.json 名称未替换');
    }
    if (existsSync(join(target, 'apps', 'example-app'))) {
      failures.push('monorepo: example-app 夹具未被删除');
    }

    for (const [directory, expectedName] of [
      ['apps/web', 'smoke-mono-web'],
      ['apps/site', 'smoke-mono-site'],
    ]) {
      const appDirectory = join(target, directory);
      const manifest = JSON.parse(readFileSync(join(appDirectory, 'package.json'), 'utf8'));
      if (manifest.name !== expectedName) {
        failures.push(`${directory}: 包名应为 ${expectedName}，实际 ${manifest.name}`);
      }
      if (manifest.private !== true) {
        failures.push(`${directory}: 必须声明 private: true`);
      }
      for (const hoisted of [
        '.github',
        '.husky',
        '.nvmrc',
        '.prettierrc.json',
        '.editorconfig',
        'README.md',
        'AGENTS.md',
        'pnpm-lock.yaml',
        'config/lint/commitlint.config.cjs',
        'config/policy/repo-hygiene.json',
      ]) {
        if (existsSync(join(appDirectory, hoisted))) {
          failures.push(`${directory}: 根级配置 ${hoisted} 未被剥离`);
        }
      }
    }

    // 应用目录不得带上骨架工作区里的产物；根也不保留空 src/ 残留。
    for (const appDir of ['apps/web', 'apps/site']) {
      for (const leaked of [
        'test-results',
        'playwright-report',
        'blob-report',
        'tsconfig.tsbuildinfo',
        'next-env.d.ts',
      ]) {
        if (existsSync(join(target, appDir, leaked))) {
          failures.push(`${appDir}: 复制了骨架工作区的产物 ${leaked}`);
        }
      }
    }
    if (existsSync(join(target, 'src'))) {
      failures.push('monorepo: 根不应出现空 src/（骨架工作区残留目录不得复制）');
    }
    if (readFileSync(join(target, 'apps', 'site', 'next.config.ts'), 'utf8').includes('root: process.cwd()')) {
      failures.push('apps/site: turbopack.root 必须与 outputFileTracingRoot 取同一解析结果');
    }

    // 编排层契约：根只委派，应用的聚合脚本不能被 hoist 删掉，否则根没有门禁可委派。
    const rootCheck = String(rootManifest.scripts?.check ?? '');
    if (!/-r (?:--parallel )?--if-present run quality:check/u.test(rootCheck)) {
      failures.push('monorepo: 根 check 必须委派 pnpm -r [--parallel] --if-present run quality:check');
    }
    const rootEnvInit = String(rootManifest.scripts?.['env:init'] ?? '');
    if (!rootEnvInit.includes('-r --if-present run env:init')) {
      failures.push('monorepo: 根 env:init 必须委派 pnpm -r --if-present run env:init');
    }

    // 生成物不进格式门禁，env 模板必须可入库。
    const prettierIgnore = readFileSync(join(target, '.prettierignore'), 'utf8');
    for (const pattern of ['**/THIRD_PARTY_NOTICES.md', '**/docs/error-codes.md', '.agents/init-report.json']) {
      if (!prettierIgnore.includes(pattern)) {
        failures.push(`monorepo: 根 .prettierignore 缺少 ${pattern}（生成物会被格式门禁改写）`);
      }
    }
    const gitignore = readFileSync(join(target, '.gitignore'), 'utf8');
    for (const pattern of ['!.env.mock', '!.env.*.example']) {
      if (!gitignore.includes(pattern)) {
        failures.push(`monorepo: 根 .gitignore 缺少 ${pattern} 例外（应用 env 模板会被忽略）`);
      }
    }

    // 应用侧聚合脚本仍在，且应用自己的配置检查器认得 workspace 布局。
    for (const directory of ['apps/web', 'apps/site']) {
      const manifest = JSON.parse(readFileSync(join(target, directory, 'package.json'), 'utf8'));
      if (typeof manifest.scripts?.['quality:check'] !== 'string') {
        failures.push(`${directory}: 应用 quality:check 被 hoist 删除`);
      }
    }

    try {
      execFileSync(process.execPath, [join(target, 'apps', 'web', 'scripts', 'check-config-layout.mjs')], {
        cwd: join(target, 'apps', 'web'),
        stdio: 'pipe',
      });
    } catch {
      failures.push('apps/web: monorepo 下 check:config 未通过（应用检查器未识别 workspace 布局）');
    }

    const appTsconfigs = readdirSync(join(target, 'apps', 'web')).filter((name) => /^tsconfig.*\.json$/u.test(name));
    const inherited = appTsconfigs.some((name) =>
      readFileSync(join(target, 'apps', 'web', name), 'utf8').includes('../../config/typescript/tsconfig.base.json'),
    );
    if (!inherited) {
      failures.push('apps/web: tsconfig 未继承 ../../config/typescript/tsconfig.base.json');
    }

    try {
      execFileSync(process.execPath, [join(target, 'scripts', 'check-workspace.mjs')], { cwd: target, stdio: 'pipe' });
    } catch {
      failures.push('monorepo: workspace 边界校验未通过');
    }

    return failures;
  } finally {
    rmSync(workdir, { recursive: true, force: true });
  }
}

/**
 * 来源记录回归测试：同时给 --source 与 --repo/--ref 时，来源必须记后者而非 working-tree。
 * 离线、确定性：--repo/--ref 只写入记录，不参与克隆。
 *
 * @returns {string[]} 失败描述。
 */
function checkSourceRecord() {
  const failures = [];
  const workdir = mkdtempSync(join(tmpdir(), 'skeleton-source-'));
  const target = join(workdir, 'smoke-source');
  const repo = 'https://example.com/web-architecture-skeleton.git';
  const ref = 'v9.9.9';

  try {
    execFileSync(
      process.execPath,
      [
        join(ROOT, 'tools', 'scaffold.mjs'),
        '--type',
        'spa',
        '--name',
        'smoke-source',
        '--target',
        target,
        '--source',
        ROOT,
        '--repo',
        repo,
        '--ref',
        ref,
        '--no-install',
        '--no-git',
        '--skip-check',
      ],
      { cwd: ROOT, stdio: 'pipe' },
    );

    const source = JSON.parse(readFileSync(join(target, '.agents', 'architecture-source.json'), 'utf8'));
    if (source.repository !== repo) {
      failures.push(`source-record: repository 应记录 --repo（${repo}），实际 ${source.repository}`);
    }
    if (source.ref !== ref) {
      failures.push(`source-record: ref 应记录 --ref（${ref}），实际 ${source.ref}`);
    }

    return failures;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return [`source-record: 初始化失败 ${detail.split('\n')[0]}`];
  } finally {
    rmSync(workdir, { recursive: true, force: true });
  }
}

/**
 * 技能契约校验回归：错误的 --contract 必须被拒绝并提示更新，正确的可正常生成。
 *
 * @returns {string[]} 失败描述。
 */
function checkSkillContract() {
  const failures = [];
  const workdir = mkdtempSync(join(tmpdir(), 'skeleton-contract-'));
  try {
    let rejected = false;
    let detail = '';
    try {
      execFileSync(
        process.execPath,
        [
          join(ROOT, 'tools', 'scaffold.mjs'),
          '--type',
          'spa',
          '--name',
          'smoke-contract',
          '--target',
          join(workdir, 'bad'),
          '--source',
          ROOT,
          '--contract',
          '999',
          '--no-install',
          '--no-git',
          '--skip-check',
        ],
        { cwd: ROOT, stdio: 'pipe' },
      );
    } catch (error) {
      rejected = true;
      detail = error && error.stderr ? String(error.stderr) : '';
    }

    if (!rejected) {
      failures.push('skill-contract: 错误的 --contract 未被拒绝');
    } else if (!detail.includes('契约')) {
      failures.push('skill-contract: 拒绝信息未提示契约/更新');
    }

    execFileSync(
      process.execPath,
      [
        join(ROOT, 'tools', 'scaffold.mjs'),
        '--type',
        'spa',
        '--name',
        'smoke-contract',
        '--target',
        join(workdir, 'ok'),
        '--source',
        ROOT,
        '--contract',
        '1',
        '--no-install',
        '--no-git',
        '--skip-check',
      ],
      { cwd: ROOT, stdio: 'pipe' },
    );

    return failures;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return [`skill-contract: 正确 --contract 生成失败 ${message.split('\n')[0]}`];
  } finally {
    rmSync(workdir, { recursive: true, force: true });
  }
}

/**
 * env 生成、部署路径与暂存回归：模板里的每个 env 都要落地成可构建的本地文件，
 * base path 要按项目 ID 绑定，生成物要进索引，默认分支必须是 main。
 * 否则 `quality:check` 里走 `git ls-files` 的门禁会在空集上「通过」，部署路径也会退回根路径。
 *
 * 用 --no-install 运行（不联网、不占磁盘）：env 初始化脚本由脚手架直接用 `node` 调用，
 * 不经过 `pnpm run`，因此不需要 node_modules。
 *
 * @returns {string[]} 失败描述。
 */
function checkEnvAndStaging() {
  const failures = [];
  const workdir = mkdtempSync(join(tmpdir(), 'skeleton-env-'));
  const target = join(workdir, 'smoke-env');
  const projectId = 'smoke-env';
  const expectedBasePath = '/';

  try {
    execFileSync(
      process.execPath,
      [
        join(ROOT, 'tools', 'scaffold.mjs'),
        '--type',
        'spa',
        '--name',
        'smoke-env',
        '--target',
        target,
        '--source',
        ROOT,
        '--no-install',
      ],
      { cwd: ROOT, stdio: 'pipe' },
    );

    for (const environment of ['dev', 'test', 'prod']) {
      if (!existsSync(join(target, 'config', 'env', `.env.${environment}`))) {
        failures.push(`env: 未按模板生成 config/env/.env.${environment}`);
      }
    }

    for (const name of [
      '.env.example',
      '.env.mock',
      '.env.dev.example',
      '.env.test.example',
      '.env.prod.example',
      '.env.dev',
      '.env.test',
      '.env.prod',
    ]) {
      const envFile = join(target, 'config', 'env', name);
      if (!existsSync(envFile)) {
        failures.push(`env: 缺少 config/env/${name}`);
      } else if (!readFileSync(envFile, 'utf8').includes(`VITE_APP_BASE_PATH=${expectedBasePath}`)) {
        failures.push(`env: ${name} 的 VITE_APP_BASE_PATH 未绑定为 ${expectedBasePath}`);
      }
    }

    const branch = execFileSync('git', ['-C', target, 'symbolic-ref', '--short', 'HEAD'], {
      encoding: 'utf8',
    }).trim();
    if (branch !== 'main') {
      failures.push(`git: 默认分支应为 main，实际 ${branch}`);
    }

    // 默认部署契约：basePath 为根路径；同时必须仍支持 /<entry-name>/ 子路径。
    const releaseConfigPath = join(target, 'config', 'deploy', 'release.json');
    const releaseConfig = JSON.parse(readFileSync(releaseConfigPath, 'utf8'));
    if (releaseConfig.basePath !== '/') {
      failures.push(`release.json: 默认 basePath 应为 /，实际 ${releaseConfig.basePath}`);
    }

    const renderer = join(target, 'scripts', 'render-nginx.mjs');
    const template = join(target, 'docs', 'deployment', 'nginx.example.conf');
    const renderNginx = (configPath, outDir) =>
      execFileSync(process.execPath, [renderer, '--config', configPath, '--template', template, '--out', outDir], {
        cwd: target,
        stdio: 'pipe',
      });

    const rootOut = join(workdir, 'nginx-root');
    renderNginx(releaseConfigPath, rootOut);
    const rootConf = readFileSync(join(rootOut, `${projectId}.conf`), 'utf8');
    if (!/location \/ \{/u.test(rootConf) || !/location = \/version\.json/u.test(rootConf)) {
      failures.push('nginx: 根路径部署渲染结果缺少根 location 或 /version.json');
    }

    const subConfigPath = join(workdir, 'release-subpath.json');
    writeFileSync(subConfigPath, `${JSON.stringify({ ...releaseConfig, basePath: `/${projectId}/` }, null, 2)}\n`);
    const subOut = join(workdir, 'nginx-subpath');
    renderNginx(subConfigPath, subOut);
    const subConf = readFileSync(join(subOut, `${projectId}.conf`), 'utf8');
    if (!new RegExp(`location = /${projectId}/version\\.json`, 'u').test(subConf)) {
      failures.push('nginx: 子路径部署渲染结果缺少 /<entry-name>/ 前缀（部署契约不应只支持根路径）');
    }

    const readme = readFileSync(join(target, 'README.md'), 'utf8');
    if (!readme.includes('交付文档根为当前仓库 `.`。')) {
      failures.push('README: 无后端绑定的交付文档根描述不完整');
    }

    const tracked = execFileSync('git', ['-C', target, 'ls-files'], { encoding: 'utf8' }).split('\n').filter(Boolean);
    if (tracked.length === 0) {
      failures.push('staging: 生成物未进入 git 索引，--tracked 门禁会扫 0 个文件');
    }

    // 模板（*.example）与公开的 .env.mock 本来就入库，只拦 init-local-env 生成的本地取值文件。
    const stagedLocalEnv = tracked.filter((file) => {
      const name = file.slice(file.lastIndexOf('/') + 1);
      return (
        file.startsWith('config/env/') && name.startsWith('.env.') && !name.endsWith('.example') && name !== '.env.mock'
      );
    });
    if (stagedLocalEnv.length > 0) {
      failures.push(`staging: 本地 env 文件被暂存（应被忽略）：${stagedLocalEnv.join('、')}`);
    }

    return failures;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return [`env/staging: 初始化失败 ${detail.split('\n')[0]}`];
  } finally {
    rmSync(workdir, { recursive: true, force: true });
  }
}

const failures = [
  ...VARIANTS.flatMap(checkVariant),
  ...checkMonorepo(),
  ...checkSourceRecord(),
  ...checkSkillContract(),
  ...checkEnvAndStaging(),
];

if (failures.length === 0) {
  process.stdout.write(
    `初始化冒烟测试通过：${VARIANTS.join('、')}、monorepo、来源记录、技能契约、env、base path、暂存与默认分支\n`,
  );
} else {
  process.stderr.write(`初始化冒烟测试失败（${failures.length} 项）：\n`);
  for (const failure of failures) {
    process.stderr.write(`  - ${failure}\n`);
  }
  process.exitCode = 1;
}

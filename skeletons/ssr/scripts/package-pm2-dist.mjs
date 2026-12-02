import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { findEscapedSymlinks, resolveStandaloneLayout } from './standalone-layout.mjs';

const ROOT_DIR = process.cwd();
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const NEXT_STATIC_DIR = path.join(ROOT_DIR, '.next', 'static');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const PM2_CONFIG_FILE = path.join(ROOT_DIR, 'config', 'deploy', 'ecosystem.config.cjs');
const DEPLOY_SCRIPT_FILE = path.join(ROOT_DIR, 'scripts', 'deploy.sh');
const APP_ENTRY_FILE = path.join(DIST_DIR, '.app-entry');

const layout = resolveStandaloneLayout(ROOT_DIR);

/**
 * 复制目录或文件到发布目录，保留 Next standalone 运行时需要的相对路径。
 *
 * @param sourcePath - 当前构建产物或部署配置的源路径。
 * @param targetPath - `dist` 发布包内的目标路径。
 * @returns 复制完成后的 Promise。
 */
async function copyIntoDist(sourcePath, targetPath) {
  await mkdir(path.dirname(targetPath), { recursive: true });
  await cp(sourcePath, targetPath, {
    recursive: true,
    force: true,
    errorOnExist: false,
    verbatimSymlinks: true,
  });
}

/**
 * 生成可整体部署的 PM2 发布包。
 *
 * 发布包包含 standalone 运行时、静态资源、PM2 配置与统一部署脚本。
 * 生产环境变量由 PM2、云效或平台运行时注入，不随发布包传输。
 *
 * standalone 的入口位置由 `outputFileTracingRoot` 决定（单应用在包根，monorepo 在 `apps/<name>`），
 * 因此把入口写进 `.app-entry`，交给 PM2 配置在部署机读取，避免两边各写一份推断逻辑。
 *
 * @returns 发布包生成完成后的 Promise。
 */
async function packagePm2Dist() {
  const escapedSymlinks = findEscapedSymlinks(layout.standaloneDir);
  if (escapedSymlinks.length > 0) {
    const detail = escapedSymlinks
      .map(({ link, target }) => `  - ${path.relative(ROOT_DIR, link)} -> ${target}`)
      .join('\n');
    throw new Error(`standalone 产物存在指向输出根之外的软链，部署后会断链：\n${detail}`);
  }

  await rm(DIST_DIR, { recursive: true, force: true });
  await mkdir(path.join(DIST_DIR, '.next'), { recursive: true });

  await copyIntoDist(layout.standaloneDir, DIST_DIR);
  await copyIntoDist(NEXT_STATIC_DIR, path.join(DIST_DIR, layout.appRelativeDir, '.next', 'static'));
  await copyIntoDist(PUBLIC_DIR, path.join(DIST_DIR, layout.appRelativeDir, 'public'));
  await copyIntoDist(PM2_CONFIG_FILE, path.join(DIST_DIR, 'ecosystem.config.cjs'));
  await copyIntoDist(DEPLOY_SCRIPT_FILE, path.join(DIST_DIR, 'deploy.sh'));
  await writeFile(APP_ENTRY_FILE, `${layout.entryRelativePath}\n`, 'utf8');

  console.log(`PM2 dist package created at dist/（entry: ${layout.entryRelativePath}）`);
}

await packagePm2Dist();

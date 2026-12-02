import { existsSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** standalone 输出里 Next 固定的启动文件名。 */
const ENTRY_FILE = 'server.js';

/** 遍历时直接跳过的目录；`.next` 下的产物不是应用入口。 */
const SKIPPED_DIRECTORIES = new Set(['node_modules', '.next', '.git']);

/** 入口文件可能出现的最大深度；单应用是 `.next/standalone/server.js`，monorepo 是 `.next/standalone/apps/<name>/server.js`。 */
const ENTRY_SEARCH_DEPTH = 4;

/** 检查软链时向下探索的最大深度。 */
const SYMLINK_SEARCH_DEPTH = 3;

/**
 * 把绝对路径转成 POSIX 风格，保证产出的相对路径在文档与 shell 里都好用。
 *
 * @param value - 平台相关的相对路径。
 * @returns 使用 `/` 分隔的相对路径。
 */
function toPosix(value) {
  return value.split(path.sep).join('/');
}

/**
 * 在 standalone 输出里定位 Next 的启动入口。
 *
 * `outputFileTracingRoot` 决定产物布局：追踪根等于应用目录时入口在输出根，等于 workspace 根时
 * 入口在 `<apps>/<name>/server.js`。这里从产物本身反推，不重复实现配置解析。
 *
 * @param standaloneDir - standalone 输出根目录。
 * @param depth - 当前递归深度。
 * @returns 相对 standalone 根目录的入口路径，找不到时返回 null。
 */
function findEntryRelativePath(standaloneDir, depth = 0) {
  if (depth > ENTRY_SEARCH_DEPTH) {
    return null;
  }

  const entries = readdirSync(standaloneDir, { withFileTypes: true }).sort((left, right) =>
    left.name.localeCompare(right.name),
  );

  for (const entry of entries) {
    if (entry.isFile() && entry.name === ENTRY_FILE) {
      return toPosix(path.relative(standaloneDir, path.join(standaloneDir, entry.name)));
    }
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || SKIPPED_DIRECTORIES.has(entry.name)) {
      continue;
    }

    const found = findEntryRelativePath(path.join(standaloneDir, entry.name), depth + 1);
    if (found) {
      return toPosix(path.join(entry.name, found));
    }
  }

  return null;
}

/**
 * 收集 node_modules 里指向 standalone 之外的软链。
 *
 * pnpm 的软链布局一旦跨出输出根，产物拷到别的机器就会断链；这里是唯一能提前发现它的地方。
 * 只检查 node_modules 的直接子项：pnpm 的包内软链都落在这一层，继续下探只会把 `.pnpm` 整个扫一遍。
 *
 * @param directory - 当前遍历目录。
 * @param rootRealPath - standalone 根目录的真实路径。
 * @param depth - 当前递归深度。
 * @returns 断链清单，每项含软链路径与解析目标。
 */
function collectEscapedSymlinks(directory, rootRealPath, depth = 0) {
  if (depth > SYMLINK_SEARCH_DEPTH) {
    return [];
  }

  const escaped = [];

  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (!entry.isDirectory()) {
      continue;
    }

    if (entry.name !== 'node_modules') {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) {
        escaped.push(...collectEscapedSymlinks(entryPath, rootRealPath, depth + 1));
      }
      continue;
    }

    for (const child of readdirSync(entryPath, { withFileTypes: true })) {
      if (!child.isSymbolicLink()) {
        continue;
      }

      const childPath = path.join(entryPath, child.name);
      let target;
      try {
        target = realpathSync(childPath);
      } catch {
        escaped.push({ link: childPath, target: '（目标不存在）' });
        continue;
      }

      if (!target.startsWith(`${rootRealPath}${path.sep}`) && target !== rootRealPath) {
        escaped.push({ link: childPath, target });
      }
    }
  }

  return escaped;
}

/**
 * 解析 standalone 产物的目录布局。
 *
 * @param rootDir - 应用根目录，默认当前工作目录。
 * @returns 入口、应用相对目录与静态资源目标目录。
 */
export function resolveStandaloneLayout(rootDir = process.cwd()) {
  const standaloneDir = path.join(rootDir, '.next', 'standalone');
  if (!existsSync(standaloneDir)) {
    throw new Error(`找不到 standalone 产物：${standaloneDir}，请先执行构建。`);
  }

  const entryRelativePath = findEntryRelativePath(standaloneDir);
  if (!entryRelativePath) {
    throw new Error(`standalone 产物里没有 ${ENTRY_FILE}：${standaloneDir}`);
  }

  const appRelativeDir = toPosix(path.dirname(entryRelativePath));
  const appDirectory = path.join(standaloneDir, appRelativeDir);

  return {
    standaloneDir,
    entryRelativePath,
    appRelativeDir,
    appDirectory,
    staticDirectory: path.join(appDirectory, '.next', 'static'),
    publicDirectory: path.join(appDirectory, 'public'),
  };
}

/**
 * 找出 standalone 产物里指向输出根之外的软链。
 *
 * @param standaloneDir - standalone 输出根目录。
 * @returns 断链清单。
 */
export function findEscapedSymlinks(standaloneDir) {
  return collectEscapedSymlinks(standaloneDir, realpathSync(standaloneDir));
}

/**
 * 命令行入口：供 shell 脚本读取布局，避免在 bash 里重写一遍判定逻辑。
 *
 * @returns 无返回值；按 `--field` 输出单个字段或整份 JSON。
 */
function runCli() {
  const fieldIndex = process.argv.indexOf('--field');
  const field = fieldIndex === -1 ? null : process.argv[fieldIndex + 1];
  const layout = resolveStandaloneLayout();

  if (!field) {
    process.stdout.write(`${JSON.stringify(layout, null, 2)}\n`);
    return;
  }

  const value = layout[field];
  if (typeof value !== 'string') {
    throw new Error(`--field 只支持路径类字段，收到：${field}`);
  }
  process.stdout.write(`${value}\n`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli();
}

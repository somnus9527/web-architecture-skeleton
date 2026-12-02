import { cpSync, existsSync } from 'node:fs';
import path from 'node:path';
import { resolveStandaloneLayout } from './standalone-layout.mjs';

/**
 * 把 standalone 默认不打入的静态资源拷进自包含目录，满足无 CDN 部署形态。
 *
 * 目标目录随 `outputFileTracingRoot` 变化：单应用的产物根就是应用根，monorepo 的产物根是仓库根，
 * 应用位于 `<apps>/<name>` 下，静态资源也必须跟着落到同一层，否则启动后读不到。
 */
const rootDir = process.cwd();
const layout = resolveStandaloneLayout(rootDir);

const assetPairs = [
  [path.join(rootDir, '.next', 'static'), layout.staticDirectory],
  [path.join(rootDir, 'public'), layout.publicDirectory],
];

for (const [from, to] of assetPairs) {
  if (existsSync(from)) {
    cpSync(from, to, { recursive: true });
  }
}

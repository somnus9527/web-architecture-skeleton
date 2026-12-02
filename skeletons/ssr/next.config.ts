import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

/**
 * 解析 standalone 产物的追踪根。
 *
 * pnpm 把真实包放在 workspace 根的 `node_modules/.pnpm`。应用目录就是仓库根时（单应用变体），
 * 默认追踪根已经覆盖它，产物里的 `node_modules/next` 是指向输出根内部的相对软链，standalone
 * 自包含，不能再往上指——指向仓库外的父目录会把产物路径多套一层，还会把无关目录纳入追踪。
 *
 * 应用位于 `apps/<name>` 时（monorepo 变体），虚拟存储在应用目录之外，默认追踪根跨不出去：
 * Next 会用一条指向仓库根的相对软链兜底，并丢弃它判定在根之外的文件，产物离开构建机即断链。
 * 这种情况必须把追踪根抬到 workspace 根。
 *
 * @returns 追踪根的绝对路径。
 */
function resolveOutputTracingRoot() {
  let current = process.cwd();

  for (;;) {
    const workspaceFile = path.join(current, 'pnpm-workspace.yaml');
    if (existsSync(workspaceFile) && /^packages:/mu.test(readFileSync(workspaceFile, 'utf8'))) {
      return current;
    }

    const parent = path.dirname(current);
    if (parent === current) {
      return process.cwd();
    }
    current = parent;
  }
}

const isProductionApp = process.env.APP_ENV === 'prod';
const isProductionMode = process.env.NODE_ENV === 'production';
const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');
const deploymentVersion = process.env.NEXT_DEPLOYMENT_ID?.trim();

if (isProductionMode && !deploymentVersion) {
  throw new Error('Missing production deployment version. Build Next through scripts/run-next-with-env.mjs.');
}

/**
 * Next.js SSR/BFF 单应用基线配置。
 *
 * - `output: 'standalone'` 产出自包含服务，配合 `scripts/copy-standalone-assets.mjs` 满足无 CDN 部署。
 * - `outputFileTracingRoot` 按仓库布局解析：单应用保持应用目录，monorepo 抬到 workspace 根，
 *   否则 pnpm 的虚拟存储在应用目录之外，standalone 里会留下指向构建机的断链。
 * - `turbopack.root` 必须与 `outputFileTracingRoot` 取同一值：Next 16 会校验二者，不一致时每次构建
 *   都告警，并强制以 `outputFileTracingRoot` 覆盖 `turbopack.root`；单应用布局下两者都解析为应用目录。
 * - production 构建必须固化 release id；development 不要求版本变量，也不启用自动刷新。
 * - 生产构建移除非 error/warn 的 console，避免泄漏与噪声。
 * - 不开 `experimental.globalNotFound`：该开关会在构建期把 `/_not-found` 路由的**根 layout 摘掉**，换成
 *   `src/app/global-not-found.tsx` 那份自包含文档，反而丢掉根 layout 提供的 `<html lang>` 与应用样式
 *   （antd 主题、字体）。路由层 404 与组件内 `notFound()` 统一由 `src/app/not-found.tsx` 承运。只有改成
 *   多 root layout（`[locale]` 自带 `<html>`、删除 `src/app/layout.tsx`）时才需要重新评估这个开关。
 * - `images.remotePatterns` 仅为占位示例，接入真实媒体域名时按需扩展白名单。
 */
const nextConfig: NextConfig = {
  output: 'standalone',
  outputFileTracingRoot: resolveOutputTracingRoot(),
  deploymentId: deploymentVersion,
  env: {
    NEXT_PUBLIC_DEPLOYMENT_VERSION: deploymentVersion ?? 'development',
  },
  turbopack: {
    root: resolveOutputTracingRoot(),
  },
  compiler: {
    removeConsole: isProductionApp ? { exclude: ['error', 'warn'] } : false,
  },
  typescript: {
    tsconfigPath: process.env.NODE_ENV === 'production' ? 'config/typescript/tsconfig.build.json' : 'tsconfig.json',
  },
  images: {
    // 骨架默认允许宽泛 hostname 以便复制后可运行；正式应用必须替换为显式白名单。
    remotePatterns: [
      {
        protocol: 'https',
        hostname: '**',
        pathname: '/**',
      },
      {
        protocol: 'http',
        hostname: '**',
        pathname: '/**',
      },
    ],
  },
};

export default withNextIntl(nextConfig);

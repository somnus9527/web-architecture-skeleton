#!/usr/bin/env node
/**
 * 按项目的 release 配置生成部署冒烟用的 compose.yml。
 *
 * 独立项目读 config/deploy/release.json；monorepo 读 apps/<app>/config/deploy/release.json。
 * 服务数由应用数推导：edge + deployer 固定，每个 SSR 应用额外一个 app-<entry>。
 * 所有部署文件走 named volume，不 bind mount 宿主机目录。
 *
 * 用法：
 *   node scripts/render-compose.mjs [--root .] [--out output/deploy-smoke/compose.yml] [--port 18080]
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';

const DEFAULT_OUT = 'output/deploy-smoke/compose.yml';

/**
 * 读取命令行参数。
 *
 * @returns {Record<string, string>} 参数。
 */
function parseArguments() {
  const args = process.argv.slice(2);
  const options = {
    root: process.cwd(),
    out: DEFAULT_OUT,
    port: '18080',
    nginxImage: 'nginx:1.27-alpine',
    nodeImage: 'node:24-bookworm-slim',
  };

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (!['--root', '--out', '--port', '--nginx-image', '--node-image'].includes(argument)) {
      throw new Error(`未知参数: ${argument}`);
    }
    const value = args[index + 1];
    if (!value || value.startsWith('--')) {
      throw new Error(`${argument} 需要一个值。`);
    }
    const key = argument.slice(2).replace(/-([a-z])/gu, (_, letter) => letter.toUpperCase());
    options[key] = value;
    index += 1;
  }

  options.root = resolve(options.root);

  return options;
}

/**
 * 发现项目里的应用及其 release 配置。
 *
 * @param {string} root - 项目根目录。
 * @returns {Array<{ directory: string, config: any }>} 应用列表。
 */
function discoverApps(root) {
  const standalone = join(root, 'config', 'deploy', 'release.json');
  if (existsSync(standalone)) {
    return [{ directory: root, config: JSON.parse(readFileSync(standalone, 'utf8')) }];
  }

  const appsRoot = join(root, 'apps');
  if (!existsSync(appsRoot)) {
    throw new Error('既没有 config/deploy/release.json，也没有 apps/ 目录。');
  }

  const apps = [];
  for (const entry of readdirSync(appsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'example-app') {
      continue;
    }
    const configPath = join(appsRoot, entry.name, 'config', 'deploy', 'release.json');
    if (existsSync(configPath)) {
      apps.push({ directory: join(appsRoot, entry.name), config: JSON.parse(readFileSync(configPath, 'utf8')) });
    }
  }

  if (apps.length === 0) {
    throw new Error('apps/ 下没有任何 config/deploy/release.json。');
  }

  return apps;
}

/**
 * 校验多应用共享资源不冲突。
 *
 * @param {Array<{ directory: string, config: any }>} apps - 应用列表。
 * @returns {void}
 */
function validateApps(apps) {
  const entryNames = new Set();
  const basePaths = new Set();
  for (const { config } of apps) {
    if (!['spa', 'ssr'].includes(config.variant)) {
      throw new Error(`不支持的 variant: ${config.variant}`);
    }
    if (entryNames.has(config.entryName)) {
      throw new Error(`entryName 重复: ${config.entryName}`);
    }
    entryNames.add(config.entryName);
    if (config.variant === 'spa') {
      if (basePaths.has(config.basePath)) {
        throw new Error(`basePath 重复: ${config.basePath}`);
      }
      basePaths.add(config.basePath);
    }
  }
}

/**
 * 从 appUpstream 解析 SSR 进程端口；真实制品由 Next standalone 启动，默认 3000，必须与 Nginx 上游一致。
 *
 * @param {any} config - 应用 release 配置。
 * @returns {number} 端口。
 */
function ssrPort(config) {
  try {
    const port = Number(new URL(config.appUpstream ?? '').port);
    return Number.isInteger(port) && port > 0 ? port : 3001;
  } catch {
    return 3001;
  }
}

/**
 * 生成 SSR 服务的启动命令：先加载最新 runtime env，再从 current 启动。
 *
 * @param {string} entryName - 部署实例键。
 * @param {number} port - Nginx 上游端口。
 * @returns {string} shell 命令。
 */
function ssrCommand(entryName, port) {
  return [
    'set -a',
    `f=$$(ls -t /srv/${entryName}/shared/env/*.env 2>/dev/null | head -n 1)`,
    '[ -n "$$f" ] && . "$$f"',
    `cd /srv/${entryName}/current`,
    `export PORT=${port}`,
    'exec node server.js',
  ].join('\n');
}

/**
 * 生成 compose YAML。
 *
 * @param {Array<{ directory: string, config: any }>} apps - 应用列表。
 * @param {Record<string, string>} options - 参数。
 * @returns {string} YAML 内容。
 */
function renderCompose(apps, options) {
  const lines = ['services:', '  edge:'];
  lines.push(`    image: ${options.nginxImage}`);
  lines.push('    ports:');
  lines.push(`      - "127.0.0.1:${options.port}:80"`);
  lines.push('    volumes:');
  lines.push('      - web:/var/www:ro');
  lines.push('      - apps:/srv:ro');
  lines.push('    healthcheck:');
  lines.push('      test: ["CMD", "nginx", "-t"]');
  lines.push('      interval: 2s');
  lines.push('      timeout: 2s');
  lines.push('      retries: 15');
  lines.push('  deployer:');
  lines.push(`    image: ${options.nodeImage}`);
  lines.push('    command: ["sleep", "infinity"]');
  lines.push('    working_dir: /workspace');
  lines.push('    volumes:');
  lines.push('      - web:/var/www');
  lines.push('      - apps:/srv');
  lines.push('      - artifacts:/artifacts');

  for (const { config } of apps) {
    if (config.variant !== 'ssr') {
      continue;
    }
    lines.push(`  app-${config.entryName}:`);
    lines.push(`    image: ${options.nodeImage}`);
    lines.push(`    working_dir: /srv/${config.entryName}/current`);
    lines.push('    volumes:');
    lines.push('      - apps:/srv:ro');
    lines.push('    command:');
    lines.push('      - bash');
    lines.push('      - -lc');
    lines.push('      - |');
    for (const line of ssrCommand(config.entryName, ssrPort(config)).split('\n')) {
      lines.push(`          ${line}`);
    }
  }

  lines.push('volumes:');
  lines.push('  web:');
  lines.push('  apps:');
  lines.push('  artifacts:');
  lines.push('');

  return lines.join('\n');
}

const options = parseArguments();
const apps = discoverApps(options.root);
validateApps(apps);
const outputPath = resolve(options.root, options.out);
mkdirSync(dirname(outputPath), { recursive: true });
writeFileSync(outputPath, renderCompose(apps, options));
process.stdout.write(
  `已生成 compose：${outputPath}（${apps.map(({ config }) => `${config.variant}:${config.entryName}`).join('、')}）\n`,
);

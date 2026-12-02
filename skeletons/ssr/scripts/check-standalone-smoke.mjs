import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { findEscapedSymlinks, resolveStandaloneLayout } from './standalone-layout.mjs';

/** 启动探测的总超时：本地冷启动通常 1 秒内就绪，留足余量。 */
const STARTUP_TIMEOUT_MS = 20_000;

/** 轮询健康端点的间隔。 */
const POLL_INTERVAL_MS = 250;

/** 保留的进程输出上限，只用于失败时定位原因。 */
const MAX_LOG_LENGTH = 4_000;

/**
 * 申请一个空闲端口，避免与本地已占用的服务冲突。
 *
 * @returns 当前空闲的端口号。
 */
async function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => {
        if (typeof address === 'object' && address) {
          resolve(address.port);
          return;
        }
        reject(new Error('无法分配探测端口。'));
      });
    });
  });
}

/**
 * 轮询健康端点直到就绪或超时。
 *
 * @param port - 被测进程监听的端口。
 * @param deadline - 绝对超时时间戳。
 * @returns 健康响应体；超时返回 null。
 */
async function waitForHealth(port, deadline) {
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/ssr-api/health`, {
        signal: AbortSignal.timeout(2_000),
      });
      if (response.ok) {
        return await response.json();
      }
    } catch {
      // 进程还没起来，继续等。
    }
    await delay(POLL_INTERVAL_MS);
  }

  return null;
}

/**
 * 冒烟校验 standalone 产物：软链不越界、进程能起、健康端点与首页可响应。
 *
 * @returns 校验通过时正常返回，失败时抛错。
 */
async function checkStandaloneSmoke() {
  const layout = resolveStandaloneLayout(process.cwd());

  const escapedSymlinks = findEscapedSymlinks(layout.standaloneDir);
  if (escapedSymlinks.length > 0) {
    const detail = escapedSymlinks
      .map(({ link, target }) => `  - ${path.relative(process.cwd(), link)} -> ${target}`)
      .join('\n');
    throw new Error(
      `standalone 产物存在指向输出根之外的软链，部署到别的机器会断链：\n${detail}\n` +
        'monorepo 里请让 outputFileTracingRoot 指向 workspace 根。',
    );
  }

  const port = await findFreePort();
  const entryPath = path.join(layout.standaloneDir, layout.entryRelativePath);
  const child = spawn(process.execPath, [entryPath], {
    cwd: layout.appDirectory,
    env: { ...process.env, NODE_ENV: 'production', HOSTNAME: '127.0.0.1', PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let output = '';
  const collect = (chunk) => {
    output = `${output}${chunk}`.slice(-MAX_LOG_LENGTH);
  };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);

  const exited = new Promise((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });

  try {
    const health = await waitForHealth(port, Date.now() + STARTUP_TIMEOUT_MS);
    if (!health) {
      throw new Error(
        `standalone 进程未在 ${STARTUP_TIMEOUT_MS}ms 内就绪（入口 ${layout.entryRelativePath}）。\n${output}`,
      );
    }

    const page = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(5_000), redirect: 'manual' });
    if (page.status >= 400) {
      throw new Error(`首页返回 ${page.status}，standalone 产物不可用。\n${output}`);
    }

    process.stdout.write(
      `standalone 冒烟通过（入口 ${layout.entryRelativePath}，健康端点 ${JSON.stringify(health)}）\n`,
    );
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      await Promise.race([exited, delay(5_000)]);
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
      }
    }
  }
}

await checkStandaloneSmoke();

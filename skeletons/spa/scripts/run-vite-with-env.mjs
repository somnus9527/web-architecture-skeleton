import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import process from 'node:process';

const VITE_CONFIG = 'config/build/vite.config.ts';

function inferAppEnvFromFile(envFile) {
  return basename(envFile).match(/^\.env\.(mock|dev|test|prod)$/u)?.[1];
}

function loadEnvFileOrInjectedEnv(envFile) {
  try {
    process.loadEnvFile(envFile);
    return;
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      throw error;
    }
  }

  // CI 的干净 checkout 没有 .env.<env>：回退到同名 example，让构建在 CI 可验证。
  // 本地不静默回退，避免拿占位值构建出「看起来是 prod」的制品。
  const exampleFile = `${envFile}.example`;
  if (process.env.CI && existsSync(exampleFile)) {
    process.loadEnvFile(exampleFile);
    process.stdout.write(`[env] ${envFile} 不存在，CI 回退使用 ${exampleFile}\n`);
    return;
  }

  const expectedAppEnv = inferAppEnvFromFile(envFile);
  if (!expectedAppEnv || process.env.APP_ENV !== expectedAppEnv) {
    throw new Error(`Missing ${envFile}. Provide it locally or inject APP_ENV=${expectedAppEnv ?? '<expected-env>'}.`);
  }
}

function getGitCommitShortSha() {
  const result = spawnSync('git', ['rev-parse', '--short=12', 'HEAD'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });

  return result.status === 0 ? result.stdout.trim() || 'no-git' : 'no-git';
}

function createDeploymentVersion(appEnv) {
  const buildTime = new Date()
    .toISOString()
    .replaceAll(/[-:TZ.]/gu, '')
    .slice(0, 14);

  return `${appEnv ?? 'app'}-${getGitCommitShortSha()}-${buildTime}`;
}

async function runViteWithEnv(envFile, viteArgs) {
  loadEnvFileOrInjectedEnv(envFile);

  // 配置已下沉到 config/build/，漏传 --config 时 Vite 会静默用默认配置；这里兜底补齐。
  if (!viteArgs.includes('--config')) {
    viteArgs.push('--config', VITE_CONFIG);
  }

  const isBuild = viteArgs[0] === 'build';
  const deploymentVersion = isBuild
    ? process.env.VITE_DEPLOYMENT_VERSION?.trim() || createDeploymentVersion(process.env.APP_ENV)
    : undefined;
  const child = spawn(process.execPath, ['node_modules/vite/bin/vite.js', ...viteArgs], {
    env: deploymentVersion
      ? {
          ...process.env,
          VITE_DEPLOYMENT_VERSION: deploymentVersion,
        }
      : process.env,
    stdio: 'inherit',
  });

  if (deploymentVersion) {
    process.stdout.write(`Using deployment version: ${deploymentVersion}\n`);
  }

  return await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => resolve(code ?? 1));
  });
}

const [envFile, ...viteArgs] = process.argv.slice(2);

if (!envFile || viteArgs.length === 0) {
  throw new Error('Usage: node scripts/run-vite-with-env.mjs <env-file> <vite-args...>');
}

process.exitCode = await runViteWithEnv(envFile, viteArgs);

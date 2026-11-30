#!/usr/bin/env node
/**
 * 用 config/deploy/release.json 渲染 docs/deployment/nginx.example.conf。
 *
 * 模板只保留环境无关的结构与安全头；项目 ID、入口槽位、web root、API/应用 upstream
 * 和公开域名全部来自发布配置。渲染结果写入 dist/.deploy/nginx/<entry-name>.conf，
 * 作为交接物和本地部署冒烟的输入，不自动覆盖线上 nginx 配置。
 *
 * 用法：
 *   node scripts/render-nginx.mjs [--config config/deploy/release.json]
 *     [--template docs/deployment/nginx.example.conf] [--out dist/.deploy/nginx] [--check]
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import process from 'node:process';

const ROOT = process.cwd();
const DEFAULT_CONFIG = 'config/deploy/release.json';
const DEFAULT_TEMPLATE = 'docs/deployment/nginx.example.conf';
const DEFAULT_OUT = 'dist/.deploy/nginx';
const KEBAB_CASE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const PLACEHOLDER = /<([a-z][a-z0-9-]*)>/gu;

/**
 * 读取命令行参数；未知参数直接失败，避免静默使用默认值。
 *
 * @returns {{ config: string, template: string, out: string, check: boolean }} 渲染参数。
 */
function parseArguments() {
  const args = process.argv.slice(2);
  const options = { config: DEFAULT_CONFIG, template: DEFAULT_TEMPLATE, out: DEFAULT_OUT, check: false };

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--check') {
      options.check = true;
    } else if (argument === '--config' || argument === '--template' || argument === '--out') {
      const value = args[index + 1];
      if (!value || value.startsWith('--')) {
        throw new Error(`${argument} 需要一个值。`);
      }
      options[argument.slice(2)] = value;
      index += 1;
    } else {
      throw new Error(`未知参数: ${argument}`);
    }
  }

  return options;
}

/**
 * 报告配置错误并以非零码退出。
 *
 * @param {string[]} errors - 错误列表。
 * @returns {void}
 */
function fail(errors) {
  process.stderr.write(`发布配置不合法：\n${errors.map((error) => `  - ${error}\n`).join('')}`);
  process.exit(1);
}

/**
 * 校验发布配置；所有部署脚本共享这份判定，避免三处各写一套。
 *
 * @param {Record<string, unknown>} config - release.json 内容。
 * @returns {string[]} 错误列表，空数组表示通过。
 */
function validateReleaseConfig(config) {
  const errors = [];

  if (config.schemaVersion !== 1) {
    errors.push('schemaVersion 必须为 1。');
  }
  if (config.variant !== 'spa' && config.variant !== 'ssr') {
    errors.push('variant 必须为 spa 或 ssr。');
  }
  for (const key of ['projectId', 'entryName']) {
    if (typeof config[key] !== 'string' || !KEBAB_CASE.test(config[key])) {
      errors.push(`${key} 必须是小写 kebab-case。`);
    }
  }
  if (config.releaseModel !== 'symlink') {
    errors.push('releaseModel 目前只支持 symlink（flat 尚未实现）。');
  }
  if (typeof config.appRoot !== 'string' || !isAbsolute(config.appRoot)) {
    errors.push('appRoot 必须是绝对路径。');
  }

  if (config.variant === 'spa') {
    if (typeof config.basePath !== 'string' || !/^\/[a-z0-9]+(?:-[a-z0-9]+)*\/$/u.test(config.basePath)) {
      errors.push('basePath 必须是 /<entry-name>/ 形式。');
    } else if (config.basePath !== `/${config.entryName}/`) {
      errors.push('basePath 的首段必须与 entryName 一致。');
    }
    if (typeof config.webRoot !== 'string' || !isAbsolute(config.webRoot)) {
      errors.push('webRoot 必须是绝对路径。');
    }
    if (typeof config.appRoot === 'string' && typeof config.webRoot === 'string') {
      const appRoot = resolve(config.appRoot);
      const webRoot = resolve(config.webRoot);
      if (appRoot === webRoot || appRoot.startsWith(`${webRoot}/`)) {
        errors.push('appRoot 不能位于 webRoot 内：release 目录不能进公网静态根。');
      }
    }
    if (config.apiUpstream !== null && config.apiUpstream !== undefined && config.apiUpstream !== '') {
      if (typeof config.apiUpstream !== 'string' || !/^https?:\/\//u.test(config.apiUpstream)) {
        errors.push('apiUpstream 必须是 http(s) URL 或留空。');
      }
    }
  }

  if (config.variant === 'ssr') {
    if (typeof config.bffPrefix !== 'string' || !/^\/[a-z0-9]+(?:-[a-z0-9]+)*-api$/u.test(config.bffPrefix)) {
      errors.push('bffPrefix 必须是 /<entry-name>-api 形式。');
    } else if (config.bffPrefix !== `/${config.entryName}-api`) {
      errors.push('bffPrefix 必须与 entryName 一致：/<entry-name>-api。');
    }
    if (typeof config.appUpstream !== 'string' || !/^https?:\/\//u.test(config.appUpstream)) {
      errors.push('appUpstream 必须是 http(s) URL。');
    }
  }

  if (typeof config.publicHost !== 'string' || config.publicHost.length === 0) {
    errors.push('publicHost 不能为空；它只写入注释，不写 server_name。');
  }

  return errors;
}

/**
 * 渲染模板：先按需移除 API 反代块，再替换占位符，最后清理标记并检查残留。
 *
 * @param {string} template - 模板内容。
 * @param {Record<string, string>} values - 占位符取值。
 * @returns {string} 渲染结果。
 */
function renderTemplate(template, values) {
  let output = template;

  if (!values['api-upstream']) {
    output = output.replace(/[ \t]*# <api-proxy-start>[\s\S]*?# <api-proxy-end>[ \t]*\n?/u, '');
  }

  for (const [key, value] of Object.entries(values)) {
    if (value) {
      output = output.replaceAll(`<${key}>`, value);
    }
  }

  output = output.replace(/^[ \t]*# <api-proxy-(?:start|end)>[ \t]*\n/gmu, '');

  const leftovers = [...new Set([...output.matchAll(PLACEHOLDER)].map((match) => match[0]))];
  if (leftovers.length > 0) {
    throw new Error(`渲染后仍有未替换占位符: ${leftovers.join(', ')}`);
  }

  return output;
}

/**
 * 执行渲染或仅校验。
 *
 * @returns {void}
 */
function main() {
  const options = parseArguments();
  const configPath = resolve(ROOT, options.config);
  if (!existsSync(configPath)) {
    fail([`缺少发布配置: ${options.config}`]);
  }

  let config;
  try {
    config = JSON.parse(readFileSync(configPath, 'utf8'));
  } catch (error) {
    fail([`无法解析 ${options.config}: ${error.message}`]);
  }

  const errors = validateReleaseConfig(config);
  if (errors.length > 0) {
    fail(errors);
  }

  const templatePath = resolve(ROOT, options.template);
  if (!existsSync(templatePath)) {
    fail([`缺少 nginx 模板: ${options.template}`]);
  }

  const values = {
    'public-host': config.publicHost,
    'entry-name': config.entryName,
    'app-root': config.appRoot,
    'web-root': config.webRoot ?? '',
    'api-upstream': config.apiUpstream ?? '',
    'app-upstream': config.appUpstream ?? '',
    'bff-prefix': config.bffPrefix ?? '',
  };

  let rendered;
  try {
    rendered = renderTemplate(readFileSync(templatePath, 'utf8'), values);
  } catch (error) {
    fail([error.message]);
  }

  if (options.check) {
    process.stdout.write(`发布配置通过：${config.variant} ${config.projectId} -> ${config.entryName}\n`);
    return;
  }

  const outputPath = resolve(ROOT, options.out, `${config.entryName}.conf`);
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, rendered);
  process.stdout.write(`已渲染 nginx 配置：${outputPath.slice(ROOT.length + 1)}\n`);
}

main();
